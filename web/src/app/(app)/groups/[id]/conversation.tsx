'use client';

import { AlertCircle, Check, CheckCheck, Clock, Forward, Headset, Loader2, Lock, MessageCircle, MessageSquareReply, Reply, RotateCcw, UserCheck, UserMinus, UserPlus, UserRound } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { CopyButtons } from '@/components/copy-buttons';
import { markMediaSeen, markSenderAsTeam, resendGroupMessage } from '../../actions';
import { Badge, EmptyState } from '@/components/ui';
import { cn, formatDateTime, formatDuration, formatPhone, formatTime } from '@/lib/format';
import { createClient } from '@/lib/supabase/client';
import { ChatSearch, type SearchHit } from '@/components/chat-search';
import type { Message, OutgoingMessage } from '@/lib/types';
import { bucketEvents, describeGroupEvent, type GroupEvent } from '@/lib/group-events';
import { mergeQueue } from '@/lib/group-queue';
import { canResend } from '@/lib/can-resend';
import { keepNewerMessage } from '@/lib/keep-newer-message';
import { Composer, OutgoingBubble, type ReplyConfig } from './composer';
import Link from 'next/link';
import { ClipboardList, CornerUpRight } from 'lucide-react';
import { CHAT_SEARCH_EVENT } from '@/lib/header-button';
import { DemandForm } from '@/components/demands/demand-form';
import { MessageSenderPicker } from '../group-controls';
import { PAGE_SIZE } from './constants';
import { useRegisterGallery } from '@/lib/image-gallery';
import { MessageMedia } from './message-media';
import { MessageEditor, MessageMenu, type MessageMenuItem } from './message-menu';
import { startPrivateChat } from '../../private/actions';
import { SelectBar, SelectBox } from '@/components/message-select';
import { ShareDialog, type ShareMode, type ShareSource } from '@/components/share-dialog';
import { useRealtime } from '@/lib/use-realtime';
import { waFormat } from '@/components/wa-text';
import { ContactCards } from '@/components/contact-cards';


const TYPE_LABEL: Record<string, string> = {
  image: '📷 Imagem',
  video: '🎬 Vídeo',
  audio: '🎤 Áudio',
  document: '📄 Documento',
  sticker: '🙂 Figurinha',
  contact: '👤 Contato',
  location: '📍 Localização',
  poll: '📊 Enquete',
};

/** Esperas (ms) entre as consultas que confirmam o envio: rápidas no começo, mais espaçadas depois (cerca de 40 s no total). */
const CONFIRM_WAITS_MS = [350, 350, 450, 450, 600, 600, 800, 800, 1000, 1000, 1500, 1500, 2000, 2000, 3000, 3000, 4000, 4000, 4000, 4000];
const MEDIA_TYPES = new Set(['image', 'video', 'audio', 'document']);
/** pacotes técnicos do WhatsApp (ex.: "secretEncrypted"): nunca aparecem na conversa (o banco também barra, 0064) */
const TECHNICAL_TYPES = new Set([
  'secretEncrypted', 'encEventResponse', 'encComment', 'encReaction', 'pollResultSnapshot', 'placeholder',
  'statusMention', 'protocol', 'reaction', 'senderKeyDistribution', 'messageContextInfo', 'pollUpdate', 'keepInChat', 'pinInChat',
]);
const SEEN_VIA: Record<string, string> = { whatsapp: 'no WhatsApp', painel: 'baixa no painel', resposta: 'equipe respondeu' };

/** Situação de um arquivo do cliente: visto (no celular ou com baixa no painel) ou botão para dar baixa. */
function MediaSeen({ message, timeZone, viewed }: { message: Message; timeZone?: string; viewed?: boolean }) {
  const [state, setSeen] = useState(message.seen_at ? { at: message.seen_at, via: message.seen_via, by: message.seen_by } : null);
  const [busy, startTransition] = useTransition();
  const seen = state ?? (viewed ? { at: new Date().toISOString(), via: 'painel', by: null } : null);
  if (seen) {
    return (
      <span
        className="inline-flex items-center gap-1 text-good-ink"
        title={`Visto ${SEEN_VIA[seen.via ?? ''] ?? ''}${seen.by ? ` · ${seen.by}` : ''} · ${formatDateTime(seen.at, timeZone)}`}
      >
        <CheckCheck className="h-3 w-3" aria-hidden /> visto
      </span>
    );
  }
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() =>
        startTransition(async () => {
          const r = await markMediaSeen({ messageId: message.id });
          if (r.ok) setSeen({ at: new Date().toISOString(), via: 'painel', by: null });
        })
      }
      className="inline-flex items-center gap-1 rounded-full border border-warning/40 px-1.5 py-0.5 text-warning-ink hover:border-brand-line hover:text-brand-text disabled:opacity-50"
      title="Ninguém viu este arquivo: a conversa não foi lida no celular conectado"
    >
      <CheckCheck className="h-3 w-3" aria-hidden /> dar baixa
    </button>
  );
}

type Receipt = { message_id: string; user_jid: string; delivered_at: string | null; read_at: string | null };

/**
 * Tiques do WhatsApp numa mensagem do número conectado: ✓ enviada, ✓✓ entregue a todos,
 * ✓✓ azul lida por todos. Ao passar o mouse: quantos receberam e leram, e quem leu.
 */
function Ticks({ status, receipts, recipients, nameOf, onResend }: { status: number | null | undefined; receipts: Receipt[]; recipients: number; nameOf: (jid: string) => string; onResend?: () => void }) {
  // 0 = o WhatsApp recusou a mensagem (e o reenvio automático não resolveu): o grupo não recebeu
  if (status === 0) {
    return (
      <span className="inline-flex items-center gap-1 text-[9px] font-semibold text-critical-ink" title="O WhatsApp recusou esta mensagem e ela não chegou ao grupo. Envie de novo.">
        <AlertCircle className="h-3.5 w-3.5" aria-hidden /> Não entregue
        {onResend && (
          <button type="button" onClick={onResend} className="inline-flex items-center gap-0.5 text-[10px] font-medium text-muted underline decoration-dotted underline-offset-2 hover:text-ink">
            <RotateCcw className="h-2.5 w-2.5" aria-hidden /> reenviar
          </button>
        )}
      </span>
    );
  }
  const read = receipts.filter((r) => r.read_at);
  const delivered = receipts.filter((r) => r.delivered_at || r.read_at);
  const total = Math.max(1, recipients);
  const allRead = read.length >= total || (status ?? 0) >= 4;
  const allDelivered = allRead || delivered.length >= total || (status ?? 0) >= 3;
  // a mensagem do número conectado só está aqui porque o WhatsApp a devolveu: no mínimo foi enviada (✓), mesmo que o aviso de
  // "enviada" não tenha chegado ao sistema
  const names = read.slice(0, 12).map((r) => nameOf(r.user_jid));
  const title = [
    allRead ? 'Lida por todos' : allDelivered ? 'Entregue a todos' : 'Enviada',
    receipts.length ? `entregue a ${Math.min(delivered.length, total)} de ${total} · lida por ${Math.min(read.length, total)} de ${total}` : null,
    names.length ? `Leram: ${names.join(', ')}${read.length > names.length ? ` e mais ${read.length - names.length}` : ''}` : null,
  ]
    .filter(Boolean)
    .join('\n');
  const Icon = allDelivered ? CheckCheck : Check;
  return (
    <span title={title} aria-label={title} className={cn('inline-flex items-center gap-0.5', allRead ? 'text-sky-500' : 'text-muted')}>
      <Icon className="h-3.5 w-3.5" />
      {!allRead && read.length > 0 && <span className="tabular text-[9px] text-sky-600">{read.length}</span>}
    </span>
  );
}

type Reaction = {
  id: string;
  message_id: string;
  reactor_jid: string;
  reactor_name: string | null;
  reactor_phone: string | null;
  from_team: boolean;
  emoji: string;
};

/**
 * Reações embaixo da mensagem, como no WhatsApp: um selo por emoji. Ao passar o mouse (ou focar) abre a lista de quem reagiu, com o
 * nome, o telefone e se é da equipe ou cliente (a reação da equipe conta como resposta).
 */
function Reactions({ list, alignEnd }: { list: Reaction[]; alignEnd: boolean }) {
  const byEmoji = new Map<string, Reaction[]>();
  for (const r of list) byEmoji.set(r.emoji, [...(byEmoji.get(r.emoji) ?? []), r]);
  const who = (r: Reaction) => r.reactor_name || formatPhone(r.reactor_phone) || (r.from_team ? 'Equipe' : 'Cliente');
  return (
    <div className={cn('-mt-1.5 flex flex-wrap gap-1 px-2', alignEnd ? 'justify-end' : 'justify-start')} aria-label="Reações">
      {[...byEmoji].map(([emoji, rs]) => (
        <span
          key={emoji}
          tabIndex={0}
          className="group relative inline-flex items-center gap-1 rounded-full border border-line bg-surface px-1.5 py-0.5 text-xs shadow-sm outline-none focus-visible:border-brand-line"
        >
          <span aria-hidden>{emoji}</span>
          {rs.length > 1 && <span className="tabular text-[9px] font-semibold text-ink-2">{rs.length}</span>}
          <span className="sr-only">{`${emoji} de ${rs.map(who).join(', ')}`}</span>
          {/* quem reagiu: abre na hora ao passar o mouse (a dica nativa do navegador demora) */}
          <span
            role="tooltip"
            className={cn(
              'pointer-events-none absolute bottom-full z-30 mb-1 hidden w-max max-w-[17rem] rounded-lg border border-line bg-surface px-2.5 py-1.5 text-left text-[11px] text-ink shadow-lg group-hover:block group-focus-visible:block',
              alignEnd ? 'right-0' : 'left-0',
            )}
          >
            <span className="mb-0.5 block text-[10px] font-semibold text-muted">
              {emoji} {rs.length === 1 ? 'reagiu' : `${rs.length} reações`}
            </span>
            {rs.map((r) => {
              const name = r.reactor_name || formatPhone(r.reactor_phone);
              return (
                <span key={r.id} className="flex items-center gap-1.5 whitespace-nowrap py-px">
                  <span className="font-medium">{name || (r.from_team ? 'Equipe' : 'Cliente')}</span>
                  {name && r.reactor_name && r.reactor_phone && <span className="text-muted">{formatPhone(r.reactor_phone)}</span>}
                  <span className={cn('rounded-full px-1.5 text-[9px] font-semibold', r.from_team ? 'bg-brand-soft text-brand-text' : 'bg-surface-2 text-ink-2')}>
                    {r.from_team ? 'Equipe' : 'Cliente'}
                  </span>
                </span>
              );
            })}
          </span>
        </span>
      ))}
    </div>
  );
}

/** Remove a assinatura "*Nome:*" das respostas do painel: o nome já aparece no balão. */
function withoutSignature(body: string | null, senderName: string | null) {
  if (!body || !senderName) return body;
  const prefix = `*${senderName}:*\n`;
  return body.startsWith(prefix) ? body.slice(prefix.length) : body;
}

/**
 * Menções (@pessoa): o WhatsApp manda o número ou o identificador interno (LID) de quem foi marcado,
 * ex.: "@121839833624806". Troca pelo nome do membro, como no celular; sem o nome, mostra o telefone.
 */
function withMentions(text: string, nameOf: (digits: string) => string | null) {
  const parts = text.split(/(@\d{8,20})\b/g);
  if (parts.length === 1) return waFormat(text);
  return parts.map((part, i) => {
    if (i % 2 === 0) return <Fragment key={i}>{waFormat(part)}</Fragment>;
    const digits = part.slice(1);
    const name = nameOf(digits);
    return (
      <span key={i} className="font-medium text-series-1" title={name ? `Menção a ${name}` : 'Menção a um membro do grupo'}>
        @{name ?? 'membro do grupo'}
      </span>
    );
  });
}

/** Mais recente primeiro; empate no horário resolvido pelo id (cursor estável). */
const newerFirst = (a: Message, b: Message) =>
  a.sent_at === b.sent_at ? (a.id < b.id ? 1 : -1) : a.sent_at < b.sent_at ? 1 : -1;

/**
 * Conversa do grupo com carregamento sob demanda: abre com as mensagens mais
 * recentes e busca as anteriores, de 50 em 50, ao rolar para o topo.
 */
export function Conversation({
  groupId,
  initial,
  events = [],
  timeZone,
  slaSeconds,
  pendingSince,
  demands,
  reply,
  outgoing,
  contacts,
  participantsCount = 0,
  canPrivate = false,
}: {
  /** "Chamar no privado" ao lado de quem enviou (conversas privadas liberadas) */
  canPrivate?: boolean;
  /** participantes do grupo (a conta dos tiques: entregue/lida por todos, menos o número conectado) */
  participantsCount?: number;
  /** participantes do grupo: completa nome e telefone de quem só veio com um dos dois (ou com LID) */
  contacts?: { jid: string; lid?: string | null; phone: string | null; name: string | null; is_me?: boolean }[];
  reply: ReplyConfig;
  /** respostas do painel ainda na fila, enviando, com falha ou recém-enviadas */
  outgoing: OutgoingMessage[];
  demands: { manualEnabled: boolean; groupName: string; members: { id: string; name: string }[]; types: string[] };
  groupId: string;
  /** entradas e saídas de participantes (mais recentes) */
  events?: GroupEvent[];
  /** mensagens mais recentes, da mais nova para a mais antiga */
  initial: Message[];
  timeZone?: string;
  slaSeconds: number;
  pendingSince: string | null;
}) {
  const [older, setOlder] = useState<Message[]>([]);
  // entradas/saídas de participantes: as da página e as que chegam em tempo real
  const [liveEvents, setLiveEvents] = useState<Map<string, GroupEvent>>(new Map());
  // atualizações das mensagens já na tela (ex.: o arquivo da imagem/áudio terminou de ser guardado)
  const [patches, setPatches] = useState<Map<string, Message>>(new Map());
  // mensagens novas chegando em tempo real: aparecem na hora, sem esperar a tela recarregar
  const [arrived, setArrived] = useState<Map<string, Message>>(new Map());
  // fila de envio desta tela: o que acabou de ser enviado aparece na hora e é acompanhado até sair (sem recarregar a página)
  const [localOut, setLocalOut] = useState<Map<string, OutgoingMessage>>(new Map());
  // envios já confirmados aqui: a linha antiga da fila (vinda da página) não volta
  const [doneOut, setDoneOut] = useState<Set<string>>(new Set());
  // arquivos abertos/tocados agora: contam como vistos
  const [viewed, setViewed] = useState<Set<string>>(new Set());
  const [demandFrom, setDemandFrom] = useState<Message | null>(null);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  // encaminhar / responder no privado (0105)
  const [share, setShare] = useState<{ source: ShareSource; sources?: ShareSource[]; mode: ShareMode } | null>(null);
  // modo "Selecionar": várias mensagens para encaminhar de uma vez (null = fora do modo)
  const [selected, setSelected] = useState<Map<string, ShareSource> | null>(null);
  const upsertOut = useCallback((row: OutgoingMessage) => setLocalOut((prev) => new Map(prev).set(row.id, row)), []);
  const dropOut = useCallback((id: string) => setLocalOut((prev) => (prev.has(id) ? new Map([...prev].filter(([k]) => k !== id)) : prev)), []);
  // acompanha o envio até sair: consulta a fila (leitura rápida) em vez de esperar o aviso em tempo real ou recarregar a página.
  // Quando sai, a mensagem real entra na conversa; se falhar, mostra o erro com as opções de tentar de novo ou descartar
  const watchOut = useCallback(
    async (outId: string) => {
      const supabase = createClient();
      let mediaWaits = 0;
      for (const wait of CONFIRM_WAITS_MS) {
        await new Promise((r) => setTimeout(r, wait));
        const { data: o } = await supabase.from('outgoing_messages').select('*').eq('id', outId).maybeSingle();
        if (!o) return void dropOut(outId); // descartada
        const row = o as OutgoingMessage;
        if (row.status === 'failed') return void upsertOut(row);
        upsertOut(row);
        if (row.status !== 'sent' || !row.wa_message_id) continue;
        const { data: m } = await supabase.from('messages').select('*').eq('group_id', groupId).eq('wa_message_id', row.wa_message_id).maybeSingle();
        if (!m) continue; // ainda gravando a mensagem
        // arquivo: o worker guarda o arquivo logo depois de gravar a mensagem; espera um pouco para ela já aparecer com ele
        if (row.message_type && row.message_type !== 'text' && !(m as Message).media_path && (mediaWaits += 1) <= 6) continue;
        setArrived((prev) => new Map(prev).set((m as Message).id, m as Message));
        setDoneOut((prev) => new Set(prev).add(outId));
        return void dropOut(outId);
      }
    },
    [groupId, upsertOut, dropOut],
  );
  const localOutRef = useRef(localOut);
  const doneOutRef = useRef(doneOut);
  useEffect(() => {
    localOutRef.current = localOut;
    doneOutRef.current = doneOut;
  });
  const outTrack = useMemo(() => ({ upsert: upsertOut, drop: dropOut, watch: watchOut }), [upsertOut, dropOut, watchOut]);
  const router = useRouter();
  const [, startAction] = useTransition();
  // "Conversar no privado" e "É da equipe" (menu ⋮ da mensagem)
  const openPrivate = (jid: string | null, phone: string | null, name: string | null) =>
    startAction(async () => {
      const res = await startPrivateChat(phone ? { phone, name: name ?? undefined } : { jid: jid!, name: name ?? undefined });
      if (!res.ok) return void toast.error(res.error);
      router.push(`/private?c=${res.data!.id}`);
    });
  const markTeam = (jid: string, name: string, phone: string | null) => {
    const finalName = window.prompt('Marcar este remetente como membro da equipe. Nome:', name);
    if (!finalName) return;
    startAction(async () => {
      const res = await markSenderAsTeam(jid, finalName, phone);
      if (res.ok) toast.success(`${finalName} agora conta como equipe`);
      else toast.error(res.error);
    });
  };
  const [editing, setEditing] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(initial.length >= PAGE_SIZE);
  const [loading, setLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  // pesquisa dentro da conversa (como no WhatsApp); a pesquisa geral abre já com ?busca= e ?msg=
  const params = useSearchParams();
  const seedTerm = params.get('busca');
  const seedMsg = params.get('msg');
  const [searching, setSearching] = useState(Boolean(seedTerm));
  // o botão Pesquisar fica no cabeçalho da conversa (page.tsx) e avisa por evento
  useEffect(() => {
    const open = () => setSearching(true);
    window.addEventListener(CHAT_SEARCH_EVENT, open);
    return () => window.removeEventListener(CHAT_SEARCH_EVENT, open);
  }, []);

  // junta as mensagens recentes (atualizadas em tempo real) com as antigas já carregadas
  const messages = useMemo(() => {
    const byId = new Map<string, Message>();
    for (const m of [...arrived.values(), ...initial, ...older]) byId.set(m.id, m);
    for (const [id, p] of patches) {
      const m = byId.get(id);
      if (m) byId.set(id, { ...m, ...p });
    }
    return [...byId.values()].filter((m) => !TECHNICAL_TYPES.has(m.message_type) && !m.hidden_at).sort(newerFirst);
  }, [initial, older, patches, arrived]);

  // reações (0062): carregadas para as mensagens na tela e atualizadas em tempo real
  const [reactions, setReactions] = useState<Map<string, Reaction>>(new Map());
  const [receipts, setReceipts] = useState<Map<string, Receipt>>(new Map());
  const receiptsOf = useMemo(() => {
    const map = new Map<string, Receipt[]>();
    for (const r of receipts.values()) map.set(r.message_id, [...(map.get(r.message_id) ?? []), r]);
    return map;
  }, [receipts]);
  const loadedFor = useRef<Set<string>>(new Set());
  useEffect(() => {
    const ids = messages.map((m) => m.id).filter((id) => !loadedFor.current.has(id));
    if (!ids.length) return;
    for (const id of ids) loadedFor.current.add(id);
    const supabase = createClient();
    const mine = messages.filter((m) => m.from_me && ids.includes(m.id)).map((m) => m.id);
    for (let i = 0; i < mine.length; i += 100) {
      void supabase
        .from('message_receipts')
        .select('message_id, user_jid, delivered_at, read_at')
        .in('message_id', mine.slice(i, i + 100))
        .then(({ data, error }) => {
          if (error || !data?.length) return;
          setReceipts((prev) => {
            const next = new Map(prev);
            for (const r of data as Receipt[]) next.set(`${r.message_id}|${r.user_jid}`, r);
            return next;
          });
        });
    }
    for (let i = 0; i < ids.length; i += 100) {
      void supabase
        .from('message_reactions')
        .select('id, message_id, reactor_jid, reactor_name, reactor_phone, from_team, emoji')
        .in('message_id', ids.slice(i, i + 100))
        .then(({ data, error }) => {
          if (error || !data?.length) return;
          setReactions((prev) => {
            const next = new Map(prev);
            for (const r of data as Reaction[]) next.set(r.id, r);
            return next;
          });
        });
    }
  }, [messages]);
  const reactionsOf = useMemo(() => {
    const map = new Map<string, Reaction[]>();
    for (const r of reactions.values()) map.set(r.message_id, [...(map.get(r.message_id) ?? []), r]);
    return map;
  }, [reactions]);

  // os mesmos tratamentos servem para o aviso por postgres_changes (lento com muita gente) e para o Broadcast (0211, rápido); um
  // aviso velho nunca desfaz o que já se sabe (tique mais avançado, apagada, editada)
  const applyArrived = (m: Message) => setArrived((prev) => new Map(prev).set(m.id, keepNewerMessage(prev.get(m.id), m)));
  const applyPatch = (m: Message) => {
    if (m?.id) setPatches((prev) => new Map(prev).set(m.id, keepNewerMessage(prev.get(m.id), m)));
  };
  // "Reenviar": a mensagem que o WhatsApp recusou, ou o envio que nunca voltou do WhatsApp (0211). O novo envio entra na fila e é
  // acompanhado; o antigo some (a mensagem fica escondida, o envio sai da fila)
  const followNewOut = async (id: string | undefined) => {
    if (!id) return;
    const { data } = await createClient().from('outgoing_messages').select('*').eq('id', id).maybeSingle();
    if (data) upsertOut(data as OutgoingMessage);
    void watchOut(id);
  };
  const resendMessage = (m: Message) =>
    startAction(async () => {
      const res = await resendGroupMessage({ messageId: m.id });
      if (!res.ok) return void toast.error(res.error);
      applyPatch({ ...m, hidden_at: new Date().toISOString() });
      toast.success('Mensagem reenviada');
      await followNewOut(res.id);
    });
  const resendOutgoing = (outId: string) =>
    startAction(async () => {
      const res = await resendGroupMessage({ outgoingId: outId });
      if (!res.ok) return void toast.error(res.error);
      dropOut(outId);
      setDoneOut((prev) => new Set(prev).add(outId));
      toast.success('Mensagem reenviada');
      await followNewOut(res.id);
    });
  // hora de referência (a cada minuto) para saber há quanto tempo um envio está sem confirmação
  const [nowTick, setNowTick] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  // aviso rápido (0211): o banco manda a linha alterada pelo Broadcast do grupo; o worker avisa o ✓ do envio antes de gravar
  useRealtime(
    `group:${groupId}`,
    (channel) =>
      channel.on('broadcast', { event: 'chg' }, ({ payload }) => {
        const p = payload as { table?: string; op?: string; row?: Record<string, unknown> };
        if (!p?.row || p.row.group_id !== groupId) return;
        if (p.table === 'messages') {
          if (p.op === 'INSERT') applyArrived(p.row as unknown as Message);
          else if (p.op === 'UPDATE') applyPatch(p.row as unknown as Message);
        } else if (p.table === 'outgoing_messages' && p.op !== 'DELETE') {
          const row = p.row as unknown as OutgoingMessage;
          if (doneOutRef.current.has(row.id)) return;
          // junta com o que a tela já sabe do envio; um aviso atrasado ("pendente") não desfaz o "enviada"
          const known = localOutRef.current.get(row.id);
          if (known?.status === 'sent' && row.status !== 'sent') return;
          if (known) upsertOut({ ...known, ...row });
        }
      }),
    { private: true, optional: true },
  );
  useRealtime(`conversation-${groupId}`, (channel) =>
    channel
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'messages', filter: `group_id=eq.${groupId}` },
        (payload) => {
          const m = payload.new as Message;
          if (m?.id) applyArrived(m);
        },
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'group_events', filter: `group_id=eq.${groupId}` },
        (payload) => {
          const e = payload.new as GroupEvent;
          if (e?.id) setLiveEvents((prev) => new Map(prev).set(e.id, e));
        },
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'messages', filter: `group_id=eq.${groupId}` },
        (payload) => {
          applyPatch(payload.new as Message);
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'message_receipts', filter: `group_id=eq.${groupId}` },
        (payload) => {
          const r = payload.new as Receipt;
          if (!r?.message_id) return;
          setReceipts((prev) => new Map(prev).set(`${r.message_id}|${r.user_jid}`, r));
        },
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'message_actions', filter: `group_id=eq.${groupId}` },
        (payload) => {
          const a = payload.new as { status: string; action: string; error: string | null };
          if (a.status === 'failed')
            toast.error(a.action === 'edit' ? 'Não foi possível editar no WhatsApp' : 'Não foi possível apagar no WhatsApp', {
              description: a.error ?? undefined,
            });
        },
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'message_reactions', filter: `group_id=eq.${groupId}` },
        (payload) => {
          setReactions((prev) => {
            const next = new Map(prev);
            if (payload.eventType === 'DELETE') next.delete((payload.old as { id: string }).id);
            else {
              const r = payload.new as Reaction;
              // trocou o emoji: a reação anterior da mesma pessoa sai
              for (const [id, x] of next) if (x.message_id === r.message_id && x.reactor_jid === r.reactor_jid && id !== r.id) next.delete(id);
              next.set(r.id, r);
            }
            return next;
          });
        },
      ),
    // reconectou, voltou à aba ou a internet voltou: busca de novo as mensagens do grupo
    { onResync: () => router.refresh() }
  );

  const markViewed = useCallback(
    (m: Message) => {
      if (m.from_team || m.seen_at || viewed.has(m.id)) return;
      setViewed((prev) => new Set(prev).add(m.id));
      void markMediaSeen({ messageId: m.id });
    },
    [viewed],
  );

  const loadOlder = useCallback(async () => {
    if (loading || !hasMore) return;
    const oldest = messages[messages.length - 1];
    if (!oldest) return;
    setLoading(true);
    const { data, error } = await createClient()
      .from('messages')
      .select('*')
      .eq('group_id', groupId)
      .or(`sent_at.lt.${oldest.sent_at},and(sent_at.eq.${oldest.sent_at},id.lt.${oldest.id})`)
      .order('sent_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(PAGE_SIZE);
    setLoading(false);
    if (error) return;
    const page = (data ?? []) as Message[];
    setOlder((prev) => [...prev, ...page]);
    if (page.length < PAGE_SIZE) setHasMore(false);
  }, [groupId, hasMore, loading, messages]);

  // pesquisa: traz as mensagens entre a ocorrência e o que já está na tela
  const ensureLoaded = useCallback(
    async (hit: SearchHit) => {
      const oldest = messages[messages.length - 1];
      if (!oldest || messages.some((m) => m.id === hit.id) || hit.sent_at > oldest.sent_at) return;
      const { data } = await createClient()
        .from('messages')
        .select('*')
        .eq('group_id', groupId)
        .gte('sent_at', hit.sent_at)
        .lte('sent_at', oldest.sent_at)
        .order('sent_at', { ascending: false })
        .limit(2000);
      setOlder((prev) => [...prev, ...((data ?? []) as Message[])]);
    },
    [groupId, messages],
  );

  // "Ver mensagem" da pendência (e outros atalhos): rola até a mensagem, carregando o histórico que falta
  useEffect(() => {
    const jump = (e: Event) => {
      const hit = (e as CustomEvent<{ id: string; sent_at: string }>).detail;
      if (!hit?.id) return;
      void (async () => {
        await ensureLoaded(hit);
        requestAnimationFrame(() => {
          const el = document.getElementById(`msg-${hit.id}`);
          if (!el) return void toast.info('Não foi possível localizar a mensagem na conversa.');
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.setAttribute('data-search-current', '');
          setTimeout(() => el.removeAttribute('data-search-current'), 3500);
        });
      })();
    };
    window.addEventListener('group:jump', jump);
    return () => window.removeEventListener('group:jump', jump);
  }, [ensureLoaded]);

  // carrega automaticamente quando o topo da conversa aparece na tela
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !hasMore) return;
    const observer = new IntersectionObserver((entries) => entries[0]?.isIntersecting && void loadOlder(), {
      root: scrollRef.current,
      rootMargin: '200px 0px 0px 0px',
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [hasMore, loadOlder]);

  const dayFormat = useMemo(() => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeZone }), [timeZone]);
  const chronological = useMemo(() => [...messages].reverse(), [messages]);
  const eventsAt = useMemo(() => {
    const all = new Map(events.map((e) => [e.id, e]));
    for (const [id, e] of liveEvents) all.set(id, e);
    return bucketEvents([...all.values()], chronological.map((m) => m.sent_at), !hasMore);
  }, [events, liveEvents, chronological, hasMore]);
  const eventLines = (at: number) =>
    (eventsAt.get(at) ?? []).map((e) => (
      <div key={`ev-${e.id}`} className="flex justify-center py-0.5">
        <span className={cn('inline-flex max-w-[90%] items-center gap-1.5 bg-surface-2 px-3 py-1 text-center text-[11px] text-ink-2', e.type === 'handoff' ? 'rounded-2xl' : 'rounded-full')}>
          {e.type === 'handoff' ? <CornerUpRight className="h-3 w-3 shrink-0" /> : e.type === 'removed' || e.type === 'left' ? <UserMinus className="h-3 w-3 shrink-0" /> : <UserPlus className="h-3 w-3 shrink-0" />}
          <span className="min-w-0 whitespace-pre-wrap break-words">{describeGroupEvent(e)}</span>
          <span className="text-muted">· {formatDateTime(e.created_at, timeZone)}</span>
        </span>
      </div>
    ));
  // imagens da conversa, na ordem da tela: as setas do teclado passam de uma para outra ao ampliar
  const galleryItems = useMemo(
    () => chronological.filter((m) => m.message_type === 'image' && m.media_path && !m.deleted_at).map((m) => ({ src: `/media/${m.id}`, alt: m.body || 'Imagem' })),
    [chronological],
  );
  useRegisterGallery(galleryItems);
  // a resposta enviada some da fila quando a mensagem dela chega pelo WhatsApp; as desta tela valem sobre as da página
  const queued = useMemo(
    () => mergeQueue(outgoing, localOut, doneOut, new Set(messages.map((m) => m.wa_message_id))),
    [messages, outgoing, localOut, doneOut],
  );
  const byId = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  // jid/LID/telefone -> participante
  const people = useMemo(() => {
    const map = new Map<string, { phone: string | null; name: string | null }>();
    for (const c of contacts ?? []) {
      const v = { phone: c.phone, name: c.name };
      map.set(c.jid, v);
      if (c.lid) map.set(c.lid, v);
      if (c.phone) map.set(`tel:${c.phone}`, v);
    }
    return map;
  }, [contacts]);
  // participantes que podem ser marcados com @ (sem o próprio número conectado)
  const mentionMembers = useMemo(() => (contacts ?? []).filter((c) => c.jid && !c.is_me), [contacts]);
  const byWaId = useMemo(() => new Map(messages.map((x) => [x.wa_message_id, x])), [messages]);
  const teamNames = useMemo(() => new Map(demands.members.map((t) => [t.id, t.name])), [demands.members]);
  // nome de quem leu (tiques): membros do grupo por jid ou LID
  const receiptName = useCallback(
    (jid: string) => {
      const p = people.get(jid);
      return p?.name || formatPhone(p?.phone ?? null) || formatPhone(jid.split('@')[0]) || 'membro';
    },
    [people],
  );
  // nome de quem foi mencionado: membros do grupo e remetentes desta conversa (por LID, jid ou telefone)
  const mentionName = useMemo(() => {
    const senders = new Map<string, string>();
    for (const m of messages) {
      if (!m.sender_name) continue;
      if (m.sender_jid) senders.set(m.sender_jid.split('@')[0].split(':')[0], m.sender_name);
      if (m.sender_phone) senders.set(m.sender_phone, m.sender_name);
    }
    return (digits: string) => {
      const p = people.get(`${digits}@lid`) ?? people.get(`${digits}@s.whatsapp.net`) ?? people.get(`tel:${digits}`);
      if (p?.name) return p.name;
      if (senders.get(digits)) return senders.get(digits)!;
      if (p?.phone) return formatPhone(p.phone);
      // número de telefone (55 + DDD): mostra formatado
      return /^55\d{10,11}$/.test(digits) ? formatPhone(digits) : null;
    };
  }, [messages, people]);

  return (
    <div className="lg:flex lg:min-h-0 lg:flex-1 lg:flex-col">
    {searching ? (
      <ChatSearch
        scope="group"
        chatId={groupId}
        containerRef={scrollRef}
        ensureLoaded={ensureLoaded}
        version={messages.length}
        initial={seedTerm ? { term: seedTerm, messageId: seedMsg } : undefined}
        onClose={() => setSearching(false)}
      />
    ) : (
      null
    )}
    {/* flex-col-reverse mantém a rolagem ancorada nas mensagens mais recentes. No lg a conversa ocupa a altura do card (a
        mesma da lista de membros) e rola por dentro; abaixo disso, a altura é limitada como antes. */}
    <div ref={scrollRef} className="chat-wallpaper flex max-h-[65vh] flex-col-reverse overflow-y-auto p-3 sm:max-h-[640px] sm:p-5 lg:min-h-0 lg:max-h-none lg:flex-1">
      <div className="space-y-2">
        <div ref={sentinelRef} className="flex justify-center py-1">
          {hasMore ? (
            <button
              onClick={() => void loadOlder()}
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-full bg-surface-2 px-3 py-1.5 text-xs text-ink-2 hover:text-ink"
            >
              {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {loading ? 'Carregando…' : 'Carregar mensagens anteriores'}
            </button>
          ) : (
            messages.length > 0 && <span className="text-[9px] text-muted">Início do histórico registrado</span>
          )}
        </div>

        {messages.length === 0 && (
          <EmptyState
            icon={<Clock />}
            title="Nenhuma mensagem registrada ainda"
            description="As mensagens novas aparecem aqui em tempo real."
          />
        )}

        {chronological.map((m, i) => {
          const day = dayFormat.format(new Date(m.sent_at));
          const showDay = i === 0 || day !== dayFormat.format(new Date(chronological[i - 1].sent_at));
          const who =
            (m.sender_jid ? people.get(m.sender_jid) : undefined) ?? (m.sender_phone ? people.get(`tel:${m.sender_phone}`) : undefined);
          const phone = m.sender_phone || who?.phone || null;
          // da equipe: o nome do cadastro de atendentes; senão o do WhatsApp ou da lista de membros
          const teamName = m.from_team && m.team_member_id ? teamNames.get(m.team_member_id) : undefined;
          const name = teamName || m.sender_name || who?.name || null;
          // o WhatsApp não informou o remetente (0078): dá para indicar à mão quem foi
          const removed = Boolean(m.anonymized_at);
          const unknownSender = !m.from_me && !m.sender_jid && !phone && !removed;
          const sender = removed
            ? m.from_team ? 'Equipe' : 'Cliente'
            : name || formatPhone(phone) || (m.from_me ? 'Número conectado' : unknownSender ? 'Remetente não identificado' : 'Cliente');
          // cliente: nome e telefone juntos (o telefone só some quando já é o próprio nome)
          const showPhone = !m.from_me && phone && name && name.replace(/\D/g, '') !== phone;
          const canForward = !m.deleted_at && !removed && (reply.enabled || canPrivate);
          const forwardSource: ShareSource = {
            kind: 'group',
            id: m.id,
            author: sender,
            preview: withoutSignature(m.body, m.from_me ? m.sender_name : null) || (TYPE_LABEL[m.message_type] ?? m.message_type),
          };
          const toggleSelected = () =>
            setSelected((prev) => {
              const next = new Map(prev ?? []);
              if (next.has(m.id)) next.delete(m.id);
              else next.set(m.id, forwardSource);
              return next;
            });
          return (
            <div key={m.id}>
              {eventLines(i)}
              {showDay && (
                <div className="my-3 flex justify-center">
                  <span className="rounded-full bg-surface-2 px-3 py-1 text-[9px] text-muted">{day}</span>
                </div>
              )}
              <div className={cn('flex', m.from_team ? 'justify-end' : 'justify-start')}>
                {selected && canForward && <SelectBox checked={selected.has(m.id)} onToggle={toggleSelected} label={`Selecionar mensagem de ${sender}`} />}
                <div
                  id={`msg-${m.id}`}
                  className={cn(
                    'max-w-[88%] rounded-2xl px-3.5 py-2 text-[12px] shadow-sm transition-shadow sm:max-w-[80%]',
                    m.from_team ? 'rounded-br-md bg-brand-soft' : 'rounded-bl-md border border-line bg-surface',
                    pendingSince && !m.from_team && m.sent_at >= pendingSince && 'ring-2 ring-warning/60',
                  )}
                >
                  <div className="mb-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 [&>*]:whitespace-nowrap">
                    <span className={cn('text-[9px] font-semibold', m.from_team ? 'text-brand-text' : 'text-series-1')}>
                      {sender}
                    </span>
                    {/* quem é equipe e quem é cliente, escrito: sem cadastro em Pessoas (ou "É da equipe" no menu ⋮), é cliente */}
                    {m.from_team ? (
                      <span
                        className="inline-flex items-center gap-0.5 rounded-full bg-brand-soft px-1.5 py-px text-[9px] font-semibold text-brand-text"
                        title={m.team_member_id ? 'Da equipe (cadastro em Pessoas)' : 'Da equipe (número conectado)'}
                      >
                        <Headset className="h-2.5 w-2.5" aria-hidden /> Equipe
                      </span>
                    ) : (
                      !removed && (
                        <span
                          className="inline-flex items-center gap-0.5 rounded-full bg-series-1/12 px-1.5 py-px text-[9px] font-medium text-series-1"
                          title="Cliente: este número não está cadastrado na equipe. Para marcar como equipe, use o menu ⋮ › É da equipe"
                        >
                          <UserRound className="h-2.5 w-2.5" aria-hidden /> Cliente
                        </span>
                      )
                    )}
                    {showPhone && (
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(formatPhone(phone)).then(() => toast.success('Telefone copiado'));
                        }}
                        className="tabular text-[9px] text-muted hover:text-ink"
                        title="Copiar telefone"
                      >
                        {formatPhone(phone)}
                      </button>
                    )}
                    {unknownSender && demands.members.length > 0 && (
                      <MessageSenderPicker messageId={m.id} members={demands.members} current={m.team_member_id ?? null} />
                    )}
                    {m.demand_id && (
                      <Link
                        href={`/demands?status=all&id=${m.demand_id}`}
                        className="inline-flex items-center gap-1 rounded-full bg-series-1/12 px-2 py-0.5 text-[9px] font-medium text-series-1 hover:underline"
                      >
                        <ClipboardList className="h-3 w-3" /> demanda
                      </Link>
                    )}
                    {(() => {
                      // opções da mensagem no "⋮" (como no privado)
                      const items: MessageMenuItem[] = [];
                      if (reply.enabled && !m.deleted_at)
                        items.push({ key: 'reply', label: 'Responder', icon: <Reply />, onClick: () => setReplyTo(m) });
                      if (canForward) {
                        items.push({
                          key: 'forward',
                          label: 'Encaminhar',
                          icon: <Forward />,
                          title: 'Encaminhar para um grupo ou conversa privada (dá para marcar várias mensagens)',
                          // já abre a seleção, com esta mensagem marcada
                          onClick: () => setSelected(new Map([[m.id, forwardSource]])),
                        });
                      }
                      if (canPrivate && !m.deleted_at && !m.from_me && m.sender_jid)
                        items.push({
                          key: 'reply-private',
                          label: 'Responder no privado',
                          icon: <MessageSquareReply />,
                          title: 'Responder no privado (citando esta mensagem)',
                          onClick: () =>
                            setShare({
                              mode: 'reply-private',
                              source: { kind: 'group', id: m.id, author: sender, preview: withoutSignature(m.body, null) || (TYPE_LABEL[m.message_type] ?? m.message_type) },
                            }),
                        });
                      if (canPrivate && !m.from_me && (m.sender_jid || phone))
                        items.push({ key: 'chat', label: 'Conversar no privado', icon: <MessageCircle />, onClick: () => openPrivate(m.sender_jid, phone, name) });
                      if (!m.demand_id && !m.from_team && demands.manualEnabled)
                        items.push({ key: 'demand', label: 'Criar demanda', icon: <ClipboardList />, onClick: () => setDemandFrom(m) });
                      if (!m.from_team && m.sender_jid)
                        items.push({ key: 'team', label: 'É da equipe', icon: <UserCheck />, title: 'Marcar este remetente como membro da equipe', onClick: () => markTeam(m.sender_jid!, name ?? '', phone) });
                      const own = reply.enabled && m.from_me && editing !== m.id;
                      return (
                        (items.length > 0 || own) && (
                          <span className="ml-auto">
                            <MessageMenu message={m} items={items} onEdit={own ? () => setEditing(m.id) : undefined} align={m.from_team ? 'right' : 'left'} />
                          </span>
                        )
                      );
                    })()}
                  </div>
                  {m.deleted_at ? (
                    <p className="italic text-ink-2">{m.from_me ? '🚫 Você apagou esta mensagem' : '🚫 Esta mensagem foi apagada'}</p>
                  ) : editing === m.id ? (
                    <MessageEditor
                      message={m}
                      initial={withoutSignature(m.body, m.sender_name) ?? ''}
                      onClose={() => setEditing(null)}
                    />
                  ) : (
                    <>
                      {removed && (
                        <p className="text-xs italic text-muted">🔒 Conteúdo apagado (prazo de guarda / LGPD)</p>
                      )}
                      {m.quoted_wa_id && (() => {
                        // citação como no WhatsApp: quem escreveu e o trecho; clicar leva à original
                        const orig = byWaId.get(m.quoted_wa_id);
                        const qWho = orig
                          ? orig.from_me
                            ? 'Você'
                            : (orig.from_team && orig.team_member_id ? teamNames.get(orig.team_member_id) : null) ||
                              orig.sender_name ||
                              formatPhone(orig.sender_phone) ||
                              'Cliente'
                          : (m.quoted_sender_jid && people.get(m.quoted_sender_jid)?.name) ||
                            formatPhone(m.quoted_sender_jid?.endsWith('@s.whatsapp.net') ? m.quoted_sender_jid.split('@')[0] : null) ||
                            'Mensagem';
                        const qText = orig
                          ? withoutSignature(orig.body, orig.from_me ? orig.sender_name : null) || TYPE_LABEL[orig.message_type] || orig.message_type
                          : m.quoted_body || (m.quoted_type ? (TYPE_LABEL[m.quoted_type] ?? m.quoted_type) : '');
                        const team = orig ? orig.from_team : false;
                        return (
                          <button
                            type="button"
                            onClick={() => {
                              if (!orig) return;
                              const el = document.getElementById(`msg-${orig.id}`);
                              el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                              el?.classList.add('ring-2', 'ring-brand');
                              setTimeout(() => el?.classList.remove('ring-2', 'ring-brand'), 1600);
                            }}
                            className={cn(
                              'mb-1.5 block w-full rounded-lg border-l-4 bg-black/[0.04] px-2.5 py-1 text-left text-xs dark:bg-white/[0.06]',
                              team ? 'border-brand' : 'border-series-1',
                              orig ? 'cursor-pointer hover:bg-black/[0.07]' : 'cursor-default',
                            )}
                            title={orig ? 'Ir para a mensagem respondida' : undefined}
                          >
                            <span className={cn('block font-semibold', team ? 'text-brand-text' : 'text-series-1')}>{qWho}</span>
                            <span className="line-clamp-2 text-ink-2">{orig?.deleted_at ? '🚫 Esta mensagem foi apagada' : qText}</span>
                          </button>
                        );
                      })()}
                      {m.forwarded && (
                        <p className="mb-0.5 inline-flex items-center gap-1 text-[9px] italic text-muted">
                          <Forward className="h-3 w-3" /> Encaminhada
                        </p>
                      )}
                      <MessageMedia message={m} onViewed={() => markViewed(m)} />
                      {m.message_type === 'contact' && !m.deleted_at && <ContactCards cards={m.contact_cards ?? []} canStart={canPrivate} />}
                      <p className="whitespace-pre-wrap break-words text-ink">
                        {m.message_type !== 'text' && !m.media_path && (
                          <span className="text-ink-2">{TYPE_LABEL[m.message_type] ?? m.message_type} </span>
                        )}
                        {withMentions(withoutSignature(m.body, m.from_me ? m.sender_name : null) ?? '', mentionName)}
                      </p>
                      {!m.deleted_at && <CopyButtons body={m.body} />}
                    </>
                  )}
                  <div className="mt-1 flex items-center justify-end gap-2 text-[9px] text-muted">
                    {m.closes_conversation && (
                      <Badge tone="good" className="py-0 text-[9px]">
                        <Lock className="h-3 w-3" /> encerrou a conversa
                      </Badge>
                    )}
                    {!m.from_team && MEDIA_TYPES.has(m.message_type) && <MediaSeen message={m} timeZone={timeZone} viewed={viewed.has(m.id)} />}
                    {m.response_time_seconds != null && (
                      <Badge tone={m.response_time_seconds <= slaSeconds ? 'good' : 'critical'} className="py-0 text-[9px]">
                        respondeu em {formatDuration(m.response_time_seconds)}
                      </Badge>
                    )}
                    {m.edited_at && !m.deleted_at && (
                      <span
                        className="italic"
                        title={m.original_body ? `Antes: ${withoutSignature(m.original_body, m.sender_name)}` : 'Mensagem editada'}
                      >
                        editada
                      </span>
                    )}
                    <span className="tabular">{formatTime(m.sent_at, timeZone)}</span>
                    {/* da equipe, mas enviada de outro número (celular pessoal): o WhatsApp só avisa entrega e leitura ao aparelho de
                        quem enviou, então o sistema não tem como mostrar o tique */}
                    {m.from_team && !m.from_me && !m.deleted_at && (
                      <span
                        className="inline-flex items-center text-muted/60"
                        title="Enviada de outro número (não o conectado ao sistema): o WhatsApp não informa se foi entregue ou lida"
                        aria-label="Enviada de outro número, sem confirmação de entrega"
                      >
                        <Check className="h-3.5 w-3.5 opacity-50" strokeDasharray="2 2" />
                      </span>
                    )}
                    {m.from_me && !m.deleted_at && (
                      <Ticks
                        status={m.wa_status}
                        receipts={receiptsOf.get(m.id) ?? []}
                        recipients={participantsCount - 1}
                        nameOf={receiptName}
                        onResend={canResend(m.sent_at, nowTick) ? () => resendMessage(m) : undefined}
                      />
                    )}
                  </div>
                </div>
              </div>
              {reactionsOf.get(m.id)?.length ? <Reactions list={reactionsOf.get(m.id)!} alignEnd={m.from_team} /> : null}
              {m.closes_conversation && (
                <div className="my-3 flex items-center gap-2 text-[9px] text-good-ink" role="separator">
                  <span className="h-px flex-1 bg-good/30" />
                  <Lock className="h-3 w-3" /> Conversa encerrada · a próxima mensagem do cliente inicia uma nova
                  <span className="h-px flex-1 bg-good/30" />
                </div>
              )}
            </div>
          );
        })}

        {eventLines(chronological.length)}
        {queued.map((o) => (
          <OutgoingBubble key={o.id} item={o} onRetried={(row) => { upsertOut({ ...row, status: 'pending', error: null }); void watchOut(row.id); }} onDiscarded={dropOut} onResend={resendOutgoing} now={nowTick} quoted={o.quoted_message_id ? byId.get(o.quoted_message_id) : undefined} renderText={(t) => withMentions(t, mentionName)} />
        ))}
      </div>
    </div>
      {selected ? (
        <SelectBar
          count={selected.size}
          onCancel={() => setSelected(null)}
          onForward={() => {
            const order = new Map(chronological.map((x, i) => [x.id, i]));
            const list = [...selected.values()].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
            setShare({ mode: 'forward', source: list[0], sources: list });
          }}
        />
      ) : (
      <div className="lg:shrink-0">
        <Composer groupId={groupId} config={reply} replyTo={replyTo} onClearReply={() => setReplyTo(null)} members={mentionMembers} track={outTrack} />
      </div>
      )}
      {share && (
        <ShareDialog
          source={share.source}
          sources={share.sources}
          mode={share.mode}
          canPrivate={canPrivate}
          canGroup={reply.enabled}
          onClose={() => setShare(null)}
          onDone={() => setSelected(null)}
        />
      )}
      {demandFrom && (
        <DemandForm
          groups={[]}
          members={demands.members}
          types={demands.types}
          initial={{
            groupId,
            messageId: demandFrom.id,
            description: demandFrom.body ?? '',
            groupName: demands.groupName,
          }}
          onClose={() => setDemandFrom(null)}
        />
      )}
    </div>
  );
}
