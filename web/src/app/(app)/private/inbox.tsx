'use client';

import { AlertCircle, ArrowLeft, Check, CheckCheck, Clock, Eye, Trash2, Forward, Loader2, LockOpen, MailOpen, MessageSquarePlus, Mic, Paperclip, RotateCcw, Search, Send, UserRound, X } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { CopyButtons } from '@/components/copy-buttons';
import { Button, Card, Field, Input, Textarea } from '@/components/ui';
import { useAutoGrow } from '@/lib/use-auto-grow';
import { CONTACT_INITIALS, cn, formatDateTime, formatPhone, formatTime, initials, timeAgo } from '@/lib/format';
import { createClient } from '@/lib/supabase/client';
import { ChatSearch, type SearchHit } from '@/components/chat-search';
import { snippet } from '@/lib/message-search';
import { CLOSED_DEFAULT_DAYS, CLOSED_MAX, CLOSED_PERIODS, closedSince } from '@/lib/private-closed';
import { useFileDrop } from '@/lib/use-file-drop';
import { useRealtime } from '@/lib/use-realtime';
import { VoiceRecorder, type VoiceClip } from '@/components/voice-recorder';
import { Avatar } from '@/components/avatar';
import { useRegisterGallery } from '@/lib/image-gallery';
import { PrivateFiles } from './private-files';
import { keepNewerMessage as keepNewer } from '@/lib/keep-newer-message';
import { isEarlyId, mergeRows } from '@/lib/early-message';
import { canResend } from '@/lib/can-resend';
import { matchesChat } from '@/lib/chat-search';
import { waFormat } from '@/components/wa-text';
import { ContactCards } from '@/components/contact-cards';
import { assignPrivateChat, deletePrivateChat, markPrivateChatRead, markPrivateChatUnread, preparePrivateUpload, resendPrivateMessage, sendPrivateContact, sendPrivateMessage, startPrivateChat, type PrivateMedia as PrivateMediaInput } from './actions';
import { eventFrom, eventText, type PrivateChatEvent } from '@/lib/private-chat-events';
import {
  PrivateEditor,
  PrivateMedia,
  PrivateMessageMenu,
  PrivateReactions,
  type PrivateMessageRow,
  type PrivateReaction,
} from './message-tools';
import { TagChips, TagEditor, type CustomerTag } from '@/components/customer-tags';
import { SelectBar, SelectBox } from '@/components/message-select';
import { ShareDialog, type ShareMode, type ShareSource } from '@/components/share-dialog';
import { OwnerControl, type ChatAgent } from './owner-control';
import { SaveContactButton } from './save-contact';
import { AttachMenu, type ContactToSend } from '@/components/attach-menu';
import { PrivateHistoryRecoveryButton } from './history-recovery';

export type PrivateChat = {
  id: string;
  jid: string;
  phone: string | null;
  name: string | null;
  last_message_at: string | null;
  last_message_preview: string | null;
  unread_count: number;
  /** etiquetas do cliente (0103) */
  tags?: string[];
  /** responsável (0114); null = sem responsável */
  assigned_to?: string | null;
  /** número de WhatsApp da conversa (o setor vem dele, 0121) */
  instance_id?: string;
  /** atendimento finalizado (0119) */
  closed_at?: string | null;
  /** quem perdeu a conversa no "Liberar" (0164): só responde depois de assumir de novo */
  released_from?: string | null;
  /** quando passou para o responsável atual (transferência conta como a última ação da conversa) */
  assigned_at?: string | null;
};
/** última ação da conversa: a mensagem mais recente ou a transferência, o que for mais novo */
const activityOf = (c: Pick<PrivateChat, 'last_message_at' | 'assigned_at' | 'assigned_to'>) =>
  c.assigned_to && c.assigned_at && c.assigned_at > (c.last_message_at ?? '') ? c.assigned_at : (c.last_message_at ?? '');
/** quem usa a tela: para as abas e o responsável (0114) */
/** seesAll: muda o responsável de qualquer conversa (administradores); seesTeam: vê as de todos (0129). */
type Viewer = { me: string; /** empresa do usuário: o canal de aviso rápido (0205) */ companyId?: string | null; seesAll: boolean; seesTeam: boolean; agents: ChatAgent[]; /** administrador geral da plataforma (0178): recuperar mensagens antigas */ platformAdmin?: boolean };
/** Aviso rápido do banco (0205): a linha alterada e o que aconteceu com ela. */
type BroadcastPayload = { table?: string; op?: string; row?: Record<string, unknown> };
type BroadcastBus = { current: Set<(p: BroadcastPayload | 'resync') => void> };
type Tab = 'queue' | 'mine' | 'closed' | 'team';
type PrivateMessage = PrivateMessageRow;
type Outgoing = { id: string; chat_id: string; body: string | null; media_name?: string | null; message_type?: string; status: string; error: string | null; created_at: string; wa_message_id: string | null };
/** contato da lista (0109): agenda do WhatsApp + conversas + equipe, uma linha por pessoa */
type Contact = { jid: string; phone: string | null; name: string | null; notify: string | null; saved?: boolean; chat?: boolean; team?: boolean; photo?: string | null };
const SHOW_STEP = 200;
/** pesquisa geral de mensagens: de quantas em quantas aparecem e o máximo */
const MSG_PAGE = 40;
const MSG_MAX = 500;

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

const chatTitle = (c: Pick<PrivateChat, 'name' | 'phone' | 'jid'>) =>
  c.name || formatPhone(c.phone) || (c.jid.endsWith('@lid') ? 'Contato (sem número)' : c.jid.split('@')[0]);
/** Nova conversa: um contato do WhatsApp (busca) ou um número digitado. */
function NewChatDialog({ onClose, onOpen }: { onClose: () => void; onOpen: (id: string) => void }) {
  const [q, setQ] = useState('');
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [pending, start] = useTransition();
  const [shown, setShown] = useState(SHOW_STEP);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  // todos os contatos (agenda do WhatsApp conectado, conversas e equipe), sem repetir a pessoa;
  // a busca filtra por nome salvo, nome no WhatsApp ou número
  useEffect(() => {
    const term = q.trim();
    const timer = setTimeout(
      () => {
        void createClient()
          .rpc('contact_directory', { p_search: term || null, p_limit: 5000 })
          .then(({ data }) => {
            setContacts((data ?? []) as Contact[]);
            setShown(SHOW_STEP);
          });
      },
      term ? 250 : 0,
    );
    return () => clearTimeout(timer);
  }, [q]);

  const open = (input: { jid?: string; phone?: string; name?: string }) =>
    start(async () => {
      const res = await startPrivateChat(input);
      if (!res.ok) return void toast.error(res.error);
      onOpen(res.data!.id);
      onClose();
    });

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label="Nova conversa">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative flex max-h-[85vh] w-full max-w-md flex-col rounded-t-2xl bg-surface shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-line p-4">
          <div>
            <h2 className="text-base font-semibold">Nova conversa</h2>
            <p className="text-xs text-ink-2">
              Escolha um contato ou digite um número.
              {contacts && contacts.length > 0 && ` ${contacts.length} contato(s)${q.trim() ? ' encontrado(s)' : ''}.`}
            </p>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-muted hover:text-ink" aria-label="Fechar">
            <X className="h-5 w-5" />
          </button>
        </div>
        <form
          className="grid gap-2 border-b border-line p-4 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            open({ phone, name });
          }}
        >
          <Field label="Número (com DDD)">
            <Input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="51 99999-8888" required />
          </Field>
          <Field label="Nome (opcional)">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Como aparece aqui" />
          </Field>
          <Button disabled={pending || phone.replace(/\D/g, '').length < 10}>Abrir</Button>
        </form>
        <div className="p-4 pb-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar contato" className="pl-9" aria-label="Buscar contato" autoFocus />
          </div>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {contacts === null && (
            <li className="flex items-center gap-2 px-3 py-3 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin" /> Carregando contatos…
            </li>
          )}
          {contacts?.length === 0 && (
            <li className="px-3 py-3 text-sm text-muted">
              Nenhum contato encontrado. Use “Sincronizar contatos” em Contatos para trazer a agenda do WhatsApp conectado, ou digite o número acima.
            </li>
          )}
          {contacts?.slice(0, shown).map((c) => {
            const title = c.name || c.notify || formatPhone(c.phone) || 'Contato';
            return (
              <li key={c.jid}>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => open({ jid: c.jid, name: c.name ?? c.notify ?? undefined })}
                  className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-surface-2 disabled:opacity-60"
                >
                  <Avatar jid={c.photo} hasPhoto={Boolean(c.photo)} name={title} fallback={initials(title, CONTACT_INITIALS)} className="h-9 w-9 rounded-full bg-brand-soft text-xs text-brand-text" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{title}</span>
                    <span className="block truncate text-xs text-muted">
                      {c.phone ? formatPhone(c.phone) : 'sem número'}
                      {c.name && c.notify && c.notify !== c.name ? ` · ${c.notify}` : ''}
                    </span>
                  </span>
                  <span className="flex shrink-0 gap-1 text-[9px]">
                    {c.saved && <span className="rounded-full bg-surface-2 px-1.5 text-ink-2" title="Salvo na agenda do WhatsApp conectado">agenda</span>}
                    {c.chat && <span className="rounded-full bg-brand-soft px-1.5 text-brand-text" title="Já tem conversa no sistema">conversa</span>}
                    {c.team && <span className="rounded-full bg-good/15 px-1.5 text-good-ink" title="Pessoa da equipe">equipe</span>}
                  </span>
                </button>
              </li>
            );
          })}
          {contacts && contacts.length > shown && (
            <li className="px-3 py-2">
              <Button type="button" size="sm" variant="secondary" className="w-full" onClick={() => setShown(shown + SHOW_STEP)}>
                Mostrar mais ({contacts.length - shown})
              </Button>
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}

/** Mensagem citada dentro do balão (resposta). */
function Quoted({ target }: { target: PrivateMessage | undefined }) {
  // clicar leva à mensagem respondida (quando ela já está carregada na conversa) e a destaca por um instante
  const jump = () => {
    if (!target) return;
    const el = document.getElementById(`msg-${target.id}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('ring-2', 'ring-brand');
    setTimeout(() => el.classList.remove('ring-2', 'ring-brand'), 1600);
  };
  return (
    <button
      type="button"
      onClick={jump}
      disabled={!target}
      title={target ? 'Ir para a mensagem respondida' : undefined}
      className={cn(
        'mb-1.5 block w-full rounded-lg border-l-4 border-brand/70 bg-black/[0.04] px-2.5 py-1 text-left text-xs dark:bg-white/[0.06]',
        target ? 'cursor-pointer hover:bg-black/[0.07]' : 'cursor-default',
      )}
    >
      {target ? (
        <>
          <span className="block font-semibold text-brand-text">{target.from_me ? 'Você' : target.sender_name || 'Contato'}</span>
          <span className="line-clamp-2 text-ink-2">{target.deleted_at ? '🚫 Esta mensagem foi apagada' : target.body || TYPE_LABEL[target.message_type] || target.message_type}</span>
        </>
      ) : (
        <span className="block italic text-muted">Mensagem citada (mais antiga)</span>
      )}
    </button>
  );
}

/** Esperas (ms) entre as consultas que confirmam o envio: rápidas no começo, mais espaçadas depois (cerca de 40 s no total). */
const CONFIRM_WAITS_MS = [350, 350, 450, 450, 600, 600, 800, 800, 1000, 1000, 1500, 1500, 2000, 2000, 3000, 3000, 4000, 4000, 4000, 4000];

/** Janela em que a mesma mensagem de texto pede confirmação antes de ser enviada de novo (a trava do banco usa 8 s). */
const DUPLICATE_WINDOW_MS = 8_000;

/** Minutos sem nenhum tique para oferecer o reenvio manual. */
const UNCONFIRMED_MINUTES = 5;

function StatusTicks({ status, onResend, unconfirmed }: { status: number | null; onResend?: () => void; unconfirmed?: boolean }) {
  // 0 = o WhatsApp recusou a mensagem (e o reenvio automático não resolveu): o cliente não recebeu
  if (status === 0) {
    return (
      <span className="inline-flex items-center gap-1 text-[9px] font-semibold text-critical-ink" title="O WhatsApp recusou esta mensagem e ela não foi entregue. Envie de novo.">
        <AlertCircle className="h-3.5 w-3.5" aria-hidden /> Não entregue
        {onResend && <ResendButton onClick={onResend} />}
      </span>
    );
  }
  if (!status || status < 2) {
    if (!unconfirmed || !onResend) return null;
    return (
      <span className="inline-flex items-center gap-1 text-[9px] font-semibold text-muted" title="O WhatsApp ainda não confirmou o envio desta mensagem. Se o cliente não recebeu, envie de novo.">
        <Clock className="h-3.5 w-3.5" aria-hidden /> Sem confirmação
        <ResendButton onClick={onResend} />
      </span>
    );
  }
  const Icon = status >= 3 ? CheckCheck : Check;
  return <Icon className={cn('h-3.5 w-3.5', status >= 4 ? 'text-sky-500' : 'text-muted')} aria-label={status >= 4 ? 'lida' : status >= 3 ? 'entregue' : 'enviada'} />;
}

/** Discreto: só um link pequeno e apagado (aparece só para mensagens dos últimos 7 dias). */
function ResendButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="inline-flex items-center gap-0.5 text-[10px] font-medium text-muted underline decoration-dotted underline-offset-2 hover:text-ink">
      <RotateCcw className="h-2.5 w-2.5" aria-hidden /> reenviar
    </button>
  );
}

/** Conversa aberta: mensagens (tempo real), fila de envio e o campo para responder. */
function ChatView({
  chat,
  timeZone,
  onBack,
  tags,
  viewer,
  onOwner,
  onClosed,
  onUnread,
  silent,
  photo,
  seed,
  onDeleted,
  bus,
}: {
  chat: PrivateChat;
  /** avisos rápidos repassados pela lista (0205) */
  bus: BroadcastBus;
  /** a conversa foi excluída (administrador geral): sai da lista */
  onDeleted: () => void;
  /** vindo da pesquisa geral: abre a pesquisa da conversa já nesse texto e mensagem */
  seed?: { term: string; messageId: string } | null;
  /** foto do contato (jid com foto guardada) */
  photo?: string | null;
  timeZone: string;
  onBack: () => void;
  tags: CustomerTag[];
  viewer: Viewer;
  onOwner: (owner: string | null) => void;
  /** finalizado / reaberto (0119) */
  onClosed: (closed: boolean, owner: string | null) => void;
  /** "Marcar como não lida" (0118): volta para a lista */
  onUnread: () => void;
  /** modo supervisão (só administradores): abrir a conversa não a marca como lida para a equipe */
  silent?: boolean;
}) {
  const [messages, setMessages] = useState<PrivateMessage[] | null>(null);
  // pesquisa dentro da conversa (como no WhatsApp)
  const [searching, setSearching] = useState(Boolean(seed));
  const listRef = useRef<HTMLDivElement>(null);
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const [text, setText] = useState('');
  const textRef = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(textRef, text);
  const [pending, start] = useTransition();
  const loadedFor = useRef<string | null>(null);
  // medição do atraso (0203): do clique até a mensagem aparecer enviada; vai para o banco sem atrapalhar o envio
  const timings = useRef(new Map<string, { t0: number; actionMs: number; waId?: string }>());
  const seenAt = useRef(new Map<string, number>());
  const reportTiming = (outId: string, waId: string) => {
    const t = timings.current.get(outId);
    const seen = seenAt.current.get(waId);
    if (!t || seen === undefined) return;
    timings.current.delete(outId);
    void createClient().rpc('report_private_send_timing', { p_outgoing_id: outId, p_action_ms: Math.round(t.actionMs), p_seen_ms: Math.round(seen - t.t0) });
  };
  const lastSent = useRef<{ chatId: string; body: string; at: number } | null>(null);
  // relógio da tela (a cada minuto) para saber há quanto tempo a mensagem está sem tique
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const resend = (target: { outgoingId?: string; messageId?: string }) =>
    start(async () => {
      const r = await resendPrivateMessage(target);
      if (r.ok) toast.success('Mensagem reenviada');
      else toast.error(r.error);
    });
  const [reactions, setReactions] = useState<Map<string, PrivateReaction>>(new Map());
  const [editing, setEditing] = useState<string | null>(null);
  // histórico completo da conversa (inclui o que foi atendido por outras pessoas): carrega em lotes de 200
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // histórico do atendimento (0164): assumiu, transferiu, liberou, finalizou
  const [events, setEvents] = useState<PrivateChatEvent[]>([]);

  useEffect(() => {
    if (loadedFor.current === chat.id) return;
    loadedFor.current = chat.id;
    const supabase = createClient();
    void Promise.all([
      supabase.from('private_messages').select('*').eq('chat_id', chat.id).order('sent_at', { ascending: false }).limit(200),
      supabase
        .from('private_outgoing')
        .select('id, chat_id, body, media_name, message_type, status, error, created_at, wa_message_id')
        .eq('chat_id', chat.id)
        .in('status', ['pending', 'sending', 'failed'])
        .order('created_at'),
      supabase.from('private_reactions').select('id, message_id, reactor_jid, from_me, emoji').eq('chat_id', chat.id),
      // sem o script 0164 a tabela não existe: o histórico fica vazio
      supabase.from('private_chat_events').select('*').eq('chat_id', chat.id).order('created_at', { ascending: false }).limit(200),
    ]).then(([m, o, r, ev]) => {
      setEvents(((ev.data ?? []) as PrivateChatEvent[]).reverse());
      setMessages(((m.data ?? []) as PrivateMessage[]).reverse());
      setHasOlder((m.data ?? []).length >= 200);
      setOutgoing((o.data ?? []) as Outgoing[]);
      setReactions(new Map(((r.data ?? []) as PrivateReaction[]).map((x) => [x.id, x])));
    });
    if (!silent) void markPrivateChatRead(chat.id);
    // só ao abrir outra conversa
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.id]);

  // Confirmação do envio sem depender do tempo real: o aviso do Supabase Realtime chegou a levar mais de 10 s depois de a mensagem
  // já ter sido enviada. Depois de enviar, o painel consulta a fila (leitura rápida) até a mensagem sair e entra com ela na conversa.
  const mergeMessages = (rows: PrivateMessage[]) => setMessages((prev) => mergeRows(prev, rows, keepNewer));
  const mergeMessage = (m: PrivateMessage) => mergeMessages([m]);
  // busca de novo o que pode ter se perdido (tempo real caiu, aba dormiu, internet voltou) e confere de tempos em tempos:
  // as últimas mensagens (com tiques e apagadas) e a fila de envio
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  });
  const resyncChat = () => {
    const chatId = chat.id;
    if (loadedFor.current !== chatId || messagesRef.current === null) return;
    const supabase = createClient();
    void Promise.all([
      supabase.from('private_messages').select('*').eq('chat_id', chatId).order('sent_at', { ascending: false }).limit(60),
      supabase
        .from('private_outgoing')
        .select('id, chat_id, body, media_name, message_type, status, error, created_at, wa_message_id')
        .eq('chat_id', chatId)
        .in('status', ['pending', 'sending', 'failed'])
        .order('created_at'),
    ]).then(([m, o]) => {
      if (loadedFor.current !== chatId || m.error || o.error) return;
      const rows = (m.data ?? []) as PrivateMessage[];
      const known = new Set((messagesRef.current ?? []).map((x) => x.id));
      mergeMessages(rows);
      // o que chegou do cliente enquanto o aviso estava fora: marca como lida, como faria o aviso em tempo real
      if (!silent && rows.some((x) => !x.from_me && !known.has(x.id))) void markPrivateChatRead(chatId);
      // a fila da conversa como está no banco (mantém só o que ainda está sendo enviado deste navegador)
      setOutgoing((prev) => [...prev.filter((x) => x.id.startsWith('local-')), ...((o.data ?? []) as Outgoing[])]);
    });
  };
  // arquivo ou áudio enviado: entra na fila da tela na hora e a confirmação segue como a do texto
  const trackSent = (row: Outgoing | undefined) => {
    if (!row?.id) return;
    setOutgoing((prev) => (row.status === 'sent' || prev.some((x) => x.id === row.id) ? prev : [...prev, row]));
    void confirmSend(row.id);
  };
  const confirmSend = async (outId: string) => {
    const supabase = createClient();
    const chatId = chat.id;
    let mediaWaits = 0;
    for (const wait of CONFIRM_WAITS_MS) {
      await new Promise((r) => setTimeout(r, wait));
      if (loadedFor.current !== chatId) return; // abriu outra conversa
      const { data: o } = await supabase
        .from('private_outgoing')
        .select('id, chat_id, body, media_name, message_type, status, error, created_at, wa_message_id')
        .eq('id', outId)
        .maybeSingle();
      if (!o) return;
      if (o.status === 'failed') {
        setOutgoing((prev) => prev.map((x) => (x.id === o.id ? (o as Outgoing) : x)));
        return;
      }
      if (o.status !== 'sent' || !o.wa_message_id) continue;
      const { data: m } = await supabase.from('private_messages').select('*').eq('chat_id', chatId).eq('wa_message_id', o.wa_message_id).maybeSingle();
      if (!m) continue; // ainda gravando a mensagem
      // arquivo enviado: o worker guarda o arquivo logo depois de gravar a mensagem; espera um pouco para ela já aparecer com a imagem
      if (o.message_type && o.message_type !== 'text' && !m.media_path && (mediaWaits += 1) <= 6) continue;
      if (!seenAt.current.has(o.wa_message_id)) seenAt.current.set(o.wa_message_id, performance.now());
      const t = timings.current.get(outId);
      if (t) {
        t.waId = o.wa_message_id;
        reportTiming(outId, o.wa_message_id);
      }
      mergeMessage(m as PrivateMessage);
      setOutgoing((prev) => prev.filter((x) => x.id !== outId));
      return;
    }
  };

  // os mesmos tratamentos servem para o aviso por postgres_changes (lento com muita gente) e para o Broadcast (0205, rápido)
  const sentOut = useRef(new Set<string>());
  const applyMessage = (m: PrivateMessage | undefined) => {
    if (!m?.id) return;
    if (m.from_me && m.wa_message_id && !seenAt.current.has(m.wa_message_id)) {
      seenAt.current.set(m.wa_message_id, performance.now());
      if (seenAt.current.size > 50) seenAt.current.delete(seenAt.current.keys().next().value as string);
      for (const [outId, t] of timings.current) if (t.waId === m.wa_message_id) reportTiming(outId, m.wa_message_id);
    }
    const known = messagesRef.current?.some((x) => x.id === m.id);
    mergeMessage(m);
    if (!m.from_me && !silent && !known) void markPrivateChatRead(chat.id);
  };
  const applyOutgoing = (o: Outgoing | undefined) => {
    if (!o?.id) return;
    // uma mensagem que já saiu não volta para a fila por causa de um aviso atrasado
    if (o.status === 'sent') sentOut.current.add(o.id);
    else if (sentOut.current.has(o.id)) return;
    const timing = timings.current.get(o.id);
    if (timing && o.wa_message_id) {
      timing.waId = o.wa_message_id;
      reportTiming(o.id, o.wa_message_id);
    }
    setOutgoing((prev) => {
      const rest = prev.filter((x) => x.id !== o.id);
      return o.status === 'sent' ? rest : [...rest, o];
    });
    if (o.status === 'failed') toast.error('Mensagem não enviada', { description: o.error ?? undefined });
  };
  // aviso antecipado do worker: o texto foi aceito pelo WhatsApp (✓). Tira o "enviando…" e mostra a mensagem já com o tique; a linha
  // real, que chega logo depois, a substitui sem piscar
  const applyEarly = (row: Record<string, unknown>) => {
    const outId = typeof row.outgoing_id === 'string' ? row.outgoing_id : null;
    const waId = typeof row.wa_message_id === 'string' ? row.wa_message_id : null;
    if (outId) {
      sentOut.current.add(outId);
      setOutgoing((prev) => prev.filter((x) => x.id !== outId));
      const t = timings.current.get(outId);
      if (t && waId) t.waId = waId;
    }
    applyMessage(row as unknown as PrivateMessage);
  };
  const applyReaction = (op: string, r: PrivateReaction | undefined) => {
    if (!r?.id) return;
    setReactions((prev) => {
      const next = new Map(prev);
      if (op === 'DELETE') next.delete(r.id);
      else {
        for (const [id, x] of next) if (x.message_id === r.message_id && x.reactor_jid === r.reactor_jid && id !== r.id) next.delete(id);
        next.set(r.id, r);
      }
      return next;
    });
  };
  useRealtime(`private-chat-${chat.id}`, (channel) =>
    channel
      .on('postgres_changes', { event: '*', schema: 'public', table: 'private_messages', filter: `chat_id=eq.${chat.id}` }, (payload) => applyMessage(payload.new as PrivateMessage))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'private_outgoing', filter: `chat_id=eq.${chat.id}` }, (payload) => applyOutgoing(payload.new as Outgoing))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'private_reactions', filter: `chat_id=eq.${chat.id}` }, (payload) =>
        applyReaction(payload.eventType, (payload.eventType === 'DELETE' ? payload.old : payload.new) as PrivateReaction),
      )
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'private_chat_events', filter: `chat_id=eq.${chat.id}` }, (payload) => {
        const e = payload.new as PrivateChatEvent;
        if (e?.id) setEvents((prev) => (prev.some((x) => x.id === e.id) ? prev : [...prev, e]));
      })
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'private_actions', filter: `chat_id=eq.${chat.id}` }, (payload) => {
        const a = payload.new as { status: string; error: string | null };
        if (a.status === 'failed') toast.error('Não foi possível fazer no WhatsApp', { description: a.error ?? undefined });
      }),
    { onResync: resyncChat, pollMs: 15_000 },
  );
  // aviso rápido (0205): a lista (PrivateInbox) assina o canal uma vez e repassa; aqui vale só o que é desta conversa
  const onBroadcast = (p: BroadcastPayload | 'resync') => {
    if (p === 'resync') return resyncChat();
    if (!p.row || p.row.chat_id !== chat.id) return;
    if (p.table === 'private_messages' && p.op === 'EARLY') applyEarly(p.row);
    else if (p.table === 'private_messages' && p.op !== 'DELETE') applyMessage(p.row as unknown as PrivateMessage);
    else if (p.table === 'private_outgoing' && p.op !== 'DELETE') applyOutgoing(p.row as unknown as Outgoing);
    else if (p.table === 'private_reactions') applyReaction(p.op ?? '', p.row as unknown as PrivateReaction);
  };
  const onBroadcastRef = useRef(onBroadcast);
  useEffect(() => {
    onBroadcastRef.current = onBroadcast;
  });
  useEffect(() => {
    const handlers = bus.current;
    const handler = (p: BroadcastPayload | 'resync') => onBroadcastRef.current(p);
    handlers.add(handler);
    return () => void handlers.delete(handler);
  }, [bus]);
  const reactionsOf = useMemo(() => {
    const map = new Map<string, PrivateReaction[]>();
    for (const r of reactions.values()) map.set(r.message_id, [...(map.get(r.message_id) ?? []), r]);
    return map;
  }, [reactions]);

  // arquivos anexados, um ou vários: vão em sequência e o texto é a legenda do primeiro
  const [files, setFiles] = useState<File[]>([]);
  const [recording, setRecording] = useState(false);
  const [replyTo, setReplyTo] = useState<PrivateMessage | null>(null);
  // encaminhar / responder num grupo (0105)
  const [share, setShare] = useState<{ source: ShareSource; sources?: ShareSource[]; mode: ShareMode } | null>(null);
  // modo "Selecionar": várias mensagens para encaminhar de uma vez (null = fora do modo)
  const [selected, setSelected] = useState<Map<string, ShareSource> | null>(null);
  const addFiles = (list: ArrayLike<File> | null | undefined) => {
    const picked = Array.from(list ?? []);
    if (!picked.length) return;
    const fits = picked.filter((f) => f.size <= 50 * 1024 * 1024);
    if (fits.length < picked.length) toast.error('Arquivo acima de 50 MB não foi anexado.');
    setFiles((prev) => {
      const next = [...prev, ...fits];
      if (next.length > 10) toast.error('No máximo 10 arquivos por vez.');
      return next.slice(0, 10);
    });
  };
  // contato (cartão do WhatsApp) escolhido no menu de anexar: o worker envia e ele aparece na conversa
  const sendContact = (contact: ContactToSend) =>
    void sendPrivateContact(chat.id, contact).then((res) => {
      if (!res.ok) return void toast.error(res.error);
      toast.success('Contato enviado');
    });

  const send = () => {
    const body = text.trim();
    if (!body && !files.length) return;
    const queue = [...files];
    const quotedId = replyTo?.id ?? null;
    const t0 = performance.now();
    // a mesma mensagem de texto de novo em poucos segundos: costuma ser clique duplo ou "não vi que foi"
    let allowDuplicate = false;
    if (!queue.length) {
      const last = lastSent.current;
      if (last && last.chatId === chat.id && last.body === body && Date.now() - last.at < DUPLICATE_WINDOW_MS) {
        if (!window.confirm('Você acabou de enviar esta mesma mensagem. Enviar de novo?')) return;
        allowDuplicate = true;
      }
      lastSent.current = { chatId: chat.id, body, at: Date.now() };
    }
    setText('');
    setFiles([]);
    setReplyTo(null);
    start(async () => {
      if (!queue.length) {
        // a mensagem entra na conversa na hora (relógio "enviando…"), sem esperar o servidor
        const localId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const local: Outgoing = { id: localId, chat_id: chat.id, body, message_type: 'text', status: 'pending', error: null, created_at: new Date().toISOString(), wa_message_id: null };
        setOutgoing((prev) => [...prev, local]);
        let res = await sendPrivateMessage(chat.id, body, { quotedId, media: null, allowDuplicate });
        // outra aba ou outra pessoa acabou de mandar o mesmo texto (a trava do banco avisou): pergunta antes de repetir
        if (!res.ok && res.duplicate && window.confirm('Esta mesma mensagem acabou de ser enviada. Enviar de novo?')) {
          res = await sendPrivateMessage(chat.id, body, { quotedId, media: null, allowDuplicate: true });
        }
        if (res.ok && res.data) {
          timings.current.set(res.data.id, { t0, actionMs: performance.now() - t0 });
          if (timings.current.size > 50) timings.current.delete(timings.current.keys().next().value as string);
          void confirmSend(res.data.id);
        }
        setOutgoing((prev) => {
          const rest = prev.filter((x) => x.id !== localId);
          const row = res.ok ? res.data : null;
          // o aviso em tempo real pode ter chegado antes: sem repetir
          // se o aviso antecipado já mostrou a mensagem enviada, a linha da fila não volta
          return row && row.status !== 'sent' && !sentOut.current.has(row.id) && !rest.some((x) => x.id === row.id) ? [...rest, row as Outgoing] : rest;
        });
        if (!res.ok) {
          setText(body);
          if (!res.duplicate) toast.error(res.error);
        }
        return;
      }
      // cada arquivo vai direto para o Storage (link de upload da conversa) e o worker envia, na ordem;
      // o texto e a citação ficam no primeiro
      for (let i = 0; i < queue.length; i++) {
        const sending = queue[i];
        const fail = (message: string, description?: string) => {
          // o que não foi enviado volta para a caixa, para tentar de novo
          setFiles(queue.slice(i));
          if (i === 0) setText(body);
          toast.error(message, description ? { description } : undefined);
        };
        const mime = sending.type || 'application/octet-stream';
        const prep = await preparePrivateUpload(chat.id, { name: sending.name, mime, size: sending.size });
        if (!prep.ok) return void fail(prep.error);
        const up = await createClient().storage.from('media').uploadToSignedUrl(prep.data!.path, prep.data!.token, sending, { contentType: mime });
        if (up.error) return void fail('Não foi possível enviar o arquivo', up.error.message);
        const type = mime.startsWith('image/') && !mime.includes('svg') ? 'image' : mime.startsWith('video/') ? 'video' : mime.startsWith('audio/') ? 'audio' : 'document';
        const media: PrivateMediaInput = { path: prep.data!.path, type, mime, name: sending.name, size: sending.size };
        const res = await sendPrivateMessage(chat.id, i === 0 ? body : '', { quotedId: i === 0 ? quotedId : null, media });
        if (!res.ok) return void fail(res.error);
        trackSent(res.data);
      }
    });
  };

  // áudio gravado: sobe para o Storage e vai como mensagem de voz
  const sendVoice = async (clip: VoiceClip) => {
    const name = `audio.${clip.ext}`;
    const prep = await preparePrivateUpload(chat.id, { name, mime: clip.mime, size: clip.blob.size });
    if (!prep.ok) {
      toast.error(prep.error);
      return false;
    }
    const up = await createClient().storage.from('media').uploadToSignedUrl(prep.data!.path, prep.data!.token, clip.blob, { contentType: clip.mime });
    if (up.error) {
      toast.error('Não foi possível enviar o áudio', { description: up.error.message });
      return false;
    }
    const res = await sendPrivateMessage(chat.id, '', {
      quotedId: replyTo?.id ?? null,
      media: { path: prep.data!.path, type: 'audio', mime: clip.mime, name, size: clip.blob.size, voice: true },
    });
    if (!res.ok) {
      toast.error(res.error);
      return false;
    }
    trackSent(res.data);
    setReplyTo(null);
    return true;
  };

  const loadOlder = async () => {
    const first = messages?.[0];
    if (!first || loadingOlder) return;
    setLoadingOlder(true);
    const { data } = await createClient()
      .from('private_messages')
      .select('*')
      .eq('chat_id', chat.id)
      .lt('sent_at', first.sent_at)
      .order('sent_at', { ascending: false })
      .limit(200);
    const older = ((data ?? []) as PrivateMessage[]).reverse();
    setMessages((prev) => {
      const ids = new Set((prev ?? []).map((x) => x.id));
      return [...older.filter((x) => !ids.has(x.id)), ...(prev ?? [])];
    });
    setHasOlder((data ?? []).length >= 200);
    setLoadingOlder(false);
  };

  // pesquisa: traz as mensagens entre a ocorrência e o que já está na tela
  const ensureLoaded = async (hit: SearchHit) => {
    const first = messages?.[0];
    if (!first || messages?.some((m) => m.id === hit.id) || hit.sent_at >= first.sent_at) return;
    const { data } = await createClient()
      .from('private_messages')
      .select('*')
      .eq('chat_id', chat.id)
      .gte('sent_at', hit.sent_at)
      .lte('sent_at', first.sent_at)
      .order('sent_at', { ascending: false })
      .limit(2000);
    const older = ((data ?? []) as PrivateMessage[]).reverse();
    setMessages((prev) => {
      const ids = new Set((prev ?? []).map((x) => x.id));
      return [...older.filter((x) => !ids.has(x.id)), ...(prev ?? [])];
    });
  };

  const byId = useMemo(() => new Map((messages ?? []).map((m) => [m.id, m])), [messages]);
  const sentIds = useMemo(() => new Set((messages ?? []).map((m) => m.wa_message_id)), [messages]);
  // meu nome, como aparece nas mensagens enviadas (o balão provisório já sai igual ao definitivo)
  const myName = viewer.agents.find((a) => a.id === viewer.me)?.name ?? null;
  const queue = outgoing.filter((o) => !o.wa_message_id || !sentIds.has(o.wa_message_id));
  const dayFormat = useMemo(() => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeZone }), [timeZone]);
  const title = chatTitle(chat);
  // mensagens e eventos do atendimento na mesma linha do tempo; com mensagens antigas ainda não
  // carregadas, eventos anteriores à primeira mensagem esperam o "Carregar mensagens anteriores"
  const timeline = useMemo(() => {
    const shown = (messages ?? []).filter((m) => !m.hidden_at);
    const from = hasOlder ? shown[0]?.sent_at : undefined;
    return [
      ...shown.map((m) => ({ kind: 'msg' as const, at: m.sent_at, m })),
      ...events.filter((e) => !from || e.created_at >= from).map((e) => ({ kind: 'event' as const, at: e.created_at, e })),
    ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  }, [messages, events, hasOlder]);
  // imagens da conversa, na ordem da tela: as setas do teclado passam de uma para outra ao ampliar
  const galleryItems = useMemo(
    () =>
      timeline
        .flatMap((t) => (t.kind === 'msg' ? [t.m] : []))
        .filter((m) => m.message_type === 'image' && m.media_path && !m.deleted_at)
        .map((m) => ({ src: `/private-media/${m.id}`, alt: m.body || 'Imagem' })),
    [timeline],
  );
  useRegisterGallery(galleryItems);
  // quem perdeu a conversa no "Liberar" só responde depois de assumir de novo (0164)
  const releasedFromMe = !chat.assigned_to && !chat.closed_at && chat.released_from === viewer.me;
  // soltar arquivos em qualquer lugar da conversa; desligado quando não dá para responder (conversa liberada para outro atendimento)
  const dropZone = useRef<HTMLDivElement>(null);
  useFileDrop(() => dropZone.current, addFiles, !releasedFromMe);
  const [assuming, startAssume] = useTransition();

  return (
    <div ref={dropZone} data-drop-zone className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-3">
        <button type="button" onClick={onBack} className="rounded-lg p-1 text-ink-2 hover:bg-surface-2 md:hidden" aria-label="Voltar para a lista">
          <ArrowLeft className="h-5 w-5" />
        </button>
        <Avatar jid={photo} hasPhoto={Boolean(photo)} name={title} fallback={initials(title, CONTACT_INITIALS)} className="h-10 w-10 rounded-full bg-brand-soft text-sm text-brand-text" />
        <div className="min-w-0">
          <p className="truncate font-semibold">{title}</p>
          <p className="truncate text-xs text-muted">{chat.phone ? formatPhone(chat.phone) : 'número não informado pelo WhatsApp'}</p>
          <div className="mt-1">
            <span className="flex flex-wrap items-center gap-1">
              <TagEditor key={(chat.tags ?? []).join()} kind="private" targetId={chat.id} value={chat.tags ?? []} all={tags} canEdit />
              <SaveContactButton chat={chat} tags={tags} />
            </span>
          </div>
        </div>
        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
          {viewer.platformAdmin && <PrivateHistoryRecoveryButton chatId={chat.id} timeZone={timeZone} />}
          {viewer.platformAdmin && (
            <button
              type="button"
              onClick={() => {
                if (!window.confirm(`Excluir a conversa com ${title} do sistema?\n\nTodas as mensagens dela são apagadas e não dá para desfazer. Se o contato escrever de novo, uma conversa nova começa.`)) return;
                void deletePrivateChat(chat.id).then((res) => {
                  if (!res.ok) return void toast.error(res.error);
                  toast.success('Conversa excluída');
                  onDeleted();
                });
              }}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface px-2 text-xs text-critical-ink hover:bg-critical/10 sm:h-7"
              title="Excluir esta conversa do sistema (só administrador geral)"
              aria-label="Excluir conversa"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => setSearching((v) => !v)}
            aria-pressed={searching}
            className={cn(
              'inline-flex h-8 items-center gap-1 rounded-lg border border-line px-2 text-xs hover:bg-surface-2 hover:text-ink sm:h-7',
              searching ? 'bg-brand-soft text-brand-text' : 'bg-surface text-ink-2',
            )}
            title="Pesquisar nesta conversa"
            aria-label="Pesquisar nesta conversa"
          >
            <Search className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={onUnread}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-surface px-2 text-xs text-ink-2 hover:bg-surface-2 hover:text-ink sm:h-7"
            title="Marcar como não lida"
            aria-label="Marcar como não lida"
          >
            <MailOpen className="h-3.5 w-3.5" /> <span className="hidden lg:inline">Não lida</span>
          </button>
          <OwnerControl
            chatId={chat.id}
            owner={chat.assigned_to}
            closed={Boolean(chat.closed_at)}
            me={viewer.me}
            seesAll={viewer.seesAll}
            agents={viewer.agents}
            onChange={onOwner}
            onClosed={onClosed}
          />
        </div>
      </div>

      <PrivateFiles key={chat.id} chatId={chat.id} timeZone={timeZone} contactName={title} />
      {searching && (
        <ChatSearch
          scope="private"
          chatId={chat.id}
          containerRef={listRef}
          ensureLoaded={ensureLoaded}
          version={messages?.length ?? 0}
          initial={seed ? { term: seed.term, messageId: seed.messageId } : undefined}
          onClose={() => setSearching(false)}
        />
      )}
      <div ref={listRef} className="chat-wallpaper flex min-h-0 flex-1 flex-col-reverse overflow-y-auto p-3 sm:p-5">
        <div className="space-y-2">
          {hasOlder && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => void loadOlder()}
                disabled={loadingOlder}
                className="rounded-full border border-line bg-surface px-3 py-1 text-xs font-medium text-ink-2 hover:text-ink disabled:opacity-60"
              >
                {loadingOlder ? 'Carregando…' : 'Carregar mensagens anteriores'}
              </button>
            </div>
          )}
          {messages === null ? (
            <p className="flex items-center justify-center gap-2 py-6 text-sm text-muted">
              <Loader2 className="h-4 w-4 animate-spin" /> Carregando…
            </p>
          ) : messages.length === 0 && queue.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted">Nenhuma mensagem ainda. Escreva abaixo para iniciar a conversa.</p>
          ) : null}
          {timeline.map((item, i, all) => {
            const day = dayFormat.format(new Date(item.at));
            const showDay = i === 0 || day !== dayFormat.format(new Date(all[i - 1].at));
            const dayChip = showDay && (
              <div className="my-3 flex justify-center">
                <span className="rounded-full bg-surface px-3 py-1 text-[9px] text-muted shadow-sm">{day}</span>
              </div>
            );
            if (item.kind === 'event') {
              return (
                <div key={`e-${item.e.id}`}>
                  {dayChip}
                  <div className="my-2 flex justify-center">
                    <span className="max-w-[85%] rounded-lg bg-surface/90 px-3 py-1 text-center text-[9px] text-ink-2 shadow-sm">
                      {item.e.type === 'released' && <LockOpen className="mr-1 inline h-3 w-3 align-[-2px]" />}
                      {eventText(item.e, viewer.me)} · <span className="tabular">{formatTime(item.e.created_at, timeZone)}</span>
                    </span>
                  </div>
                </div>
              );
            }
            const m = item.m;
            const forwardSource: ShareSource = { kind: 'private', id: m.id, author: m.from_me ? 'Você' : title, preview: m.body || TYPE_LABEL[m.message_type] || m.message_type };
            const toggleSelected = () =>
              setSelected((prev) => {
                const next = new Map(prev ?? []);
                if (next.has(m.id)) next.delete(m.id);
                else next.set(m.id, forwardSource);
                return next;
              });
            return (
              <div key={m.id}>
                {dayChip}
                <div className={cn('flex', m.from_me ? 'justify-end' : 'justify-start')}>
                  {selected && !m.deleted_at && !isEarlyId(m.id) && (
                    <SelectBox checked={selected.has(m.id)} onToggle={toggleSelected} label="Selecionar mensagem" />
                  )}
                  <div
                    id={`msg-${m.id}`}
                    className={cn(
                      'relative max-w-[85%] rounded-2xl py-2 pl-3.5 pr-7 text-sm shadow-sm sm:max-w-[75%]',
                      m.from_me ? 'rounded-br-md bg-brand-soft' : 'rounded-bl-md border border-line bg-surface',
                    )}
                  >
                    {editing !== m.id && !isEarlyId(m.id) && (
                      <span className="absolute right-1.5 top-1.5">
                        <PrivateMessageMenu
                          message={m}
                          myReaction={(reactionsOf.get(m.id) ?? []).find((r) => r.from_me)?.emoji ?? null}
                          onEdit={() => setEditing(m.id)}
                          onReply={() => setReplyTo(m)}
                          // "Encaminhar" já abre a seleção, com esta mensagem marcada: dá para marcar outras
                          onForward={() => setSelected(new Map([[m.id, forwardSource]]))}
                          onReplyGroup={() =>
                            setShare({ mode: 'reply-group', source: { kind: 'private', id: m.id, author: m.from_me ? 'Você' : title, preview: m.body || TYPE_LABEL[m.message_type] || m.message_type } })
                          }
                        />
                      </span>
                    )}
                    {m.from_me && m.sender_name && <p className="mb-0.5 text-[9px] font-semibold text-brand-text">{m.sender_name}</p>}
                    {m.deleted_at ? (
                      <p className="italic text-ink-2">{m.from_me ? '🚫 Você apagou esta mensagem' : '🚫 Esta mensagem foi apagada'}</p>
                    ) : editing === m.id ? (
                      <PrivateEditor message={m} onClose={() => setEditing(null)} />
                    ) : (
                      <>
                        {m.anonymized_at && <p className="text-xs italic text-muted">🔒 Conteúdo apagado (prazo de guarda / LGPD)</p>}
                        {m.forwarded && (
                          <p className="mb-0.5 inline-flex items-center gap-1 text-[9px] italic text-muted">
                            <Forward className="h-3 w-3" /> Encaminhada
                          </p>
                        )}
                        {m.quoted_message_id && <Quoted target={byId.get(m.quoted_message_id)} />}
                        {!m.quoted_message_id && m.quoted_from && (
                          <div className="mb-1.5 rounded-lg border-l-4 border-series-1 bg-black/[0.04] px-2.5 py-1 text-xs dark:bg-white/[0.06]">
                            <p className="font-semibold text-series-1">{m.quoted_from}</p>
                            <p className="line-clamp-2 text-ink-2">{m.quoted_body || 'Mensagem do grupo'}</p>
                          </div>
                        )}
                        <PrivateMedia message={m} />
                        {m.message_type === 'contact' && !m.deleted_at && <ContactCards cards={m.contact_cards ?? []} />}
                        {/* documento guardado: o nome já aparece no cartão do arquivo */}
                        {!(m.message_type === 'document' && m.media_path) && (
                        <>
                        <p className="whitespace-pre-wrap break-words">
                          {m.message_type !== 'text' && !m.media_path && (
                            <span className="text-ink-2">{TYPE_LABEL[m.message_type] ?? m.message_type} </span>
                          )}
                          {waFormat(m.body)}
                        </p>
                        {!m.deleted_at && <CopyButtons body={m.body} />}
                        </>
                        )}
                      </>
                    )}
                    <p className="mt-1 flex items-center justify-end gap-1 text-[9px] text-muted">
                      {m.edited_at && !m.deleted_at && (
                        <span className="italic" title={m.original_body ? `Antes: ${m.original_body}` : 'Mensagem editada'}>
                          editada
                        </span>
                      )}
                      <span className="tabular">{formatTime(m.sent_at, timeZone)}</span>
                      {m.from_me && !m.deleted_at && <StatusTicks status={m.wa_status} unconfirmed={now - new Date(m.sent_at).getTime() > UNCONFIRMED_MINUTES * 60_000} onResend={canResend(m.sent_at, now) ? () => resend({ messageId: m.id }) : undefined} />}
                    </p>
                  </div>
                </div>
                <PrivateReactions list={reactionsOf.get(m.id) ?? []} alignEnd={m.from_me} />
              </div>
            );
          })}
          {queue.map((o) => (
            <div key={o.id} className="flex justify-end">
              {/* o mesmo balão da mensagem enviada (cor, margens, nome e hora): quando ela é confirmada, só o relógio vira tique, sem o balão mudar de tamanho */}
              <div className={cn('relative max-w-[85%] rounded-2xl rounded-br-md py-2 pl-3.5 pr-7 text-sm shadow-sm sm:max-w-[75%]', o.status === 'failed' ? 'bg-critical/10' : 'bg-brand-soft')}>
                {myName && <p className="mb-0.5 text-[9px] font-semibold text-brand-text">{myName}</p>}
                {o.message_type === 'audio' ? (
                  <p className="mb-1 flex items-center gap-1.5 text-xs text-ink-2">
                    <Mic className="h-3.5 w-3.5" /> Áudio
                  </p>
                ) : (
                  o.media_name && (
                    <p className="mb-1 flex items-center gap-1.5 text-xs text-ink-2">
                      <Paperclip className="h-3.5 w-3.5" /> {o.media_name}
                    </p>
                  )
                )}
                {o.body && <p className="whitespace-pre-wrap break-words">{o.body}</p>}
                <p className={cn('mt-1 flex items-center justify-end gap-1 text-[9px]', o.status === 'failed' ? 'text-critical-ink' : 'text-muted')}>
                  {o.status === 'failed' ? (
                    <>
                      <AlertCircle className="h-3.5 w-3.5" /> {o.error ?? 'não enviada'}
                      {canResend(o.created_at, now) && <ResendButton onClick={() => resend({ outgoingId: o.id })} />}
                    </>
                  ) : (
                    <>
                      <span className="tabular">{formatTime(o.created_at, timeZone)}</span>
                      <Clock className="h-3.5 w-3.5" aria-label="enviando" />
                    </>
                  )}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {(replyTo || files.length > 0) && (
        <div className="space-y-1.5 border-t border-line bg-surface-2/50 px-3 pt-2">
          {replyTo && (
            <div className="flex items-start gap-2 rounded-lg border-l-4 border-brand bg-surface px-2.5 py-1.5 text-xs">
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-brand-text">Respondendo {replyTo.from_me ? 'a você' : title}</p>
                <p className="truncate text-ink-2">{replyTo.body || TYPE_LABEL[replyTo.message_type] || replyTo.message_type}</p>
              </div>
              <button type="button" onClick={() => setReplyTo(null)} className="text-muted hover:text-ink" aria-label="Cancelar resposta">
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          {files.map((f, i) => (
            <div key={`${f.name}-${f.size}-${f.lastModified}-${i}`} className="flex items-center gap-2 rounded-lg bg-surface px-2.5 py-1.5 text-xs">
              <Paperclip className="h-4 w-4 shrink-0 text-muted" />
              <span className="min-w-0 flex-1 truncate">
                {f.name} <span className="text-muted">· {f.size >= 1048576 ? `${(f.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(f.size / 1024))} KB`}</span>
              </span>
              {i === 0 && <span className="text-muted">{text.trim() ? 'com legenda' : 'escreva uma legenda (opcional)'}</span>}
              <button type="button" onClick={() => setFiles((prev) => prev.filter((_, j) => j !== i))} className="text-muted hover:text-ink" aria-label={`Tirar ${f.name}`}>
                <X className="h-4 w-4" />
              </button>
            </div>
          ))}
          {files.length > 1 && <p className="px-1 pb-1 text-[9px] text-muted">Os {files.length} arquivos vão em mensagens separadas, na ordem; o texto é a legenda do primeiro.</p>}
        </div>
      )}
      {releasedFromMe ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-warning/10 p-3 text-xs text-warning-ink">
          <span className="flex items-center gap-1.5">
            <LockOpen className="h-4 w-4 shrink-0" /> Esta conversa foi liberada por um administrador. Para responder, assuma de novo.
          </span>
          <Button
            type="button"
            size="sm"
            disabled={assuming}
            onClick={() =>
              startAssume(async () => {
                const res = await assignPrivateChat(chat.id, viewer.me);
                if (!res.ok) return void toast.error(res.error);
                onOwner(viewer.me);
                toast.success('Atendimento assumido');
              })
            }
          >
            {assuming && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Assumir
          </Button>
        </div>
      ) : selected ? (
        <SelectBar
          count={selected.size}
          onCancel={() => setSelected(null)}
          onForward={() => {
            const order = new Map(timeline.flatMap((t, i) => (t.kind === 'event' ? [] : [[t.m.id, i] as const])));
            const list = [...selected.values()].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
            setShare({ mode: 'forward', source: list[0], sources: list });
          }}
        />
      ) : (
      <form
        className="flex items-end gap-2 border-t border-line p-3"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        {!recording && (
          <>
            <AttachMenu
              onFiles={addFiles}
              onContact={sendContact}
              iconClassName="h-4 w-4"
              className="inline-flex h-10 items-center justify-center rounded-xl px-3 text-ink-2 hover:bg-surface-2 hover:text-ink"
            />
            <Textarea
              ref={textRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
                if (e.key === 'Escape') setReplyTo(null);
              }}
              onPaste={(e) => {
                // colar uma imagem (print) anexa o arquivo
                const pasted = [...(e.clipboardData?.files ?? [])];
                if (pasted.length) {
                  e.preventDefault();
                  addFiles(pasted);
                }
              }}
              rows={1}
              maxLength={4000}
              placeholder={files.length ? 'Legenda (opcional)' : 'Mensagem'}
              aria-label="Mensagem"
              className="max-h-40 min-h-10 flex-1 resize-none"
            />
          </>
        )}
        {/* sem texto nem arquivo, o botão é o microfone (como no WhatsApp) */}
        {recording || (!text.trim() && !files.length) ? (
          <VoiceRecorder onSend={sendVoice} onActiveChange={setRecording} disabled={pending} />
        ) : (
          <Button type="submit" disabled={pending} aria-label="Enviar">
            <Send className="h-4 w-4" />
          </Button>
        )}
      </form>
      )}
      {share && (
        <ShareDialog
          source={share.source}
          sources={share.sources}
          mode={share.mode}
          canPrivate
          canGroup
          onClose={() => setShare(null)}
          onDone={() => setSelected(null)}
        />
      )}
    </div>
  );
}

/**
 * Caixa de entrada das conversas privadas: lista à esquerda (busca, não lidas, nova conversa) e a
 * conversa aberta à direita. No celular, uma coisa por vez.
 */
export function PrivateInbox({
  initialChats,
  selectedId,
  timeZone,
  tags = [],
  viewer,
  sectors,
  photos = {},
}: {
  initialChats: PrivateChat[];
  selectedId: string | null;
  timeZone: string;
  tags?: CustomerTag[];
  viewer: Viewer;
  /** setores dos números (0121): filtro e o setor de cada conversa; sem setor nos números, não aparece */
  sectors?: { options: { id: string; name: string }[]; byInstance: Record<string, string | null> };
  /** foto de cada conversa: id da conversa -> jid com foto guardada */
  photos?: Record<string, string>;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [chats, setChats] = useState(initialChats);
  const [selected, setSelected] = useState<string | null>(selectedId);
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const [tagFilter, setTagFilter] = useState('');
  // '' = todos os setores; 'none' = números sem setor
  const [sectorFilter, setSectorFilter] = useState('');
  // '' = todos os responsáveis; 'none' = sem responsável; senão, o id do usuário
  const [ownerFilter, setOwnerFilter] = useState('');
  const sectorOf = (c: PrivateChat) => (c.instance_id ? (sectors?.byInstance[c.instance_id] ?? null) : null);
  const sectorName = (id: string | null) => (id ? sectors?.options.find((s) => s.id === id)?.name : undefined);
  const [tab, setTab] = useState<Tab>('queue');
  // pesquisa geral nas mensagens (como no WhatsApp): aparece abaixo das conversas quando o texto tem 3 letras ou mais
  type MsgHit = { id: string; chat_id: string; chat_name: string | null; chat_phone: string | null; from_me: boolean; body: string; sent_at: string };
  const [msgHits, setMsgHits] = useState<MsgHit[]>([]);
  const [msgState, setMsgState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [pinned, setPinned] = useState<PrivateChat[]>([]);
  const [seed, setSeed] = useState<{ chatId: string; term: string; messageId: string; n: number } | null>(null);
  const [msgLimit, setMsgLimit] = useState(MSG_PAGE);
  const globalTerm = q.trim();
  const globalOn = globalTerm.length >= 3;
  useEffect(() => {
    if (!globalOn) return;
    let alive = true;
    const t = setTimeout(async () => {
      setMsgState('loading');
      const { data, error } = await createClient().rpc('search_private_messages', { p_term: globalTerm, p_chat: null, p_limit: msgLimit });
      if (!alive) return;
      if (error) return setMsgState('error');
      setMsgHits((data ?? []) as MsgHit[]);
      setMsgState('idle');
    }, 400);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [globalOn, globalTerm, msgLimit]);
  // pesquisa de conversas pelo nome ou telefone no banco (0213): acha também as finalizadas e as que a lista não carregou
  const [found, setFound] = useState<PrivateChat[]>([]);
  const nameSearchOn = globalTerm.length >= 2;
  useEffect(() => {
    if (!nameSearchOn) return;
    let alive = true;
    const t = setTimeout(async () => {
      const { data, error } = await createClient().rpc('search_private_chats', { p_term: globalTerm, p_limit: 100 });
      if (!alive || error) return; // sem o script 0213, vale só o que está carregado
      setFound((data ?? []) as PrivateChat[]);
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [nameSearchOn, globalTerm]);
  // finalizadas: período (por padrão os últimos 90 dias, que já vêm com a página); mais antigas são buscadas ao escolher
  const [period, setPeriod] = useState(() => ({ days: CLOSED_DEFAULT_DAYS, since: closedSince(CLOSED_DEFAULT_DAYS) }));
  const [older, setOlder] = useState<PrivateChat[]>([]);
  const [olderState, setOlderState] = useState<'idle' | 'loading' | 'error'>('idle');
  // as finalizadas (qualquer período) são buscadas pelo navegador ao abrir a aba: a página não as carrega mais
  const needsOlder = tab === 'closed';
  useEffect(() => {
    if (!needsOlder) return;
    let alive = true;
    const run = async () => {
      setOlderState('loading');
      let qy = createClient()
        .from('private_chats')
        .select('*')
        .not('closed_at', 'is', null)
        .order('closed_at', { ascending: false })
        .limit(CLOSED_MAX);
      if (period.days > 0) qy = qy.gte('closed_at', period.since);
      const { data, error } = await qy;
      if (!alive) return;
      if (error) return setOlderState('error');
      setOlder((data ?? []) as PrivateChat[]);
      setOlderState('idle');
    };
    void run();
    return () => {
      alive = false;
    };
  }, [needsOlder, period]);
  // modo supervisão (só administradores): ver as conversas sem marcá-las como lidas para a equipe
  const [supervise, setSupervise] = useState(false);
  useEffect(() => {
    const load = () => {
      try {
        if (viewer.seesAll && localStorage.getItem('private-supervise') === '1') setSupervise(true);
      } catch {
        /* sem armazenamento local */
      }
    };
    load();
  }, [viewer.seesAll]);
  const silent = viewer.seesAll && supervise;
  const toggleSupervise = () => {
    const next = !supervise;
    setSupervise(next);
    try {
      localStorage.setItem('private-supervise', next ? '1' : '0');
    } catch {
      /* sem armazenamento local */
    }
  };
  const [lastInitial, setLastInitial] = useState(initialChats);
  // abriu outra conversa pelo endereço (aviso na tela, notificação): passa para ela
  const [lastSelectedId, setLastSelectedId] = useState(selectedId);
  if (selectedId !== lastSelectedId) {
    setLastSelectedId(selectedId);
    if (selectedId) setSelected(selectedId);
  }
  if (initialChats !== lastInitial) {
    // a página recarregou (nova conversa criada): usa a lista nova
    setLastInitial(initialChats);
    setChats(initialChats);
  }

  // o que o aviso em tempo real precisa saber do momento (o callback abaixo nasce uma vez): conversas, aberta e como abrir
  const chatsRef = useRef(chats);
  const selectedRef = useRef(selected);
  const chooseRef = useRef<(id: string | null) => void>(() => {});
  // linha de conversa alterada ou apagada: vem do aviso em tempo real (lento) e do Broadcast (0205, rápido)
  const applyChatChange = (op: string, c: PrivateChat | undefined) => {
    // conversa apagada (ou unida a outra do mesmo contato, ao transferir para outro setor, 0186): sai da lista
    if (op === 'DELETE') {
      const gone = c?.id;
      if (!gone) return;
      setChats((prev) => prev.filter((x) => x.id !== gone));
      setPinned((prev) => prev.filter((x) => x.id !== gone));
      setOlder((prev) => prev.filter((x) => x.id !== gone));
      if (selectedRef.current === gone) chooseRef.current(null);
      return;
    }
    if (!c?.id) return;
    // conversa que outro usuário assumiu: sai da lista de quem não vê todas
    if (!viewer.seesTeam && c.assigned_to && c.assigned_to !== viewer.me) return setChats((prev) => prev.filter((x) => x.id !== c.id));
    setChats((prev) => [c, ...prev.filter((x) => x.id !== c.id)]);
  };
  // o Broadcast chega antes do aviso lento: depois dele, o aviso lento da mesma conversa (mais velho) é ignorado por um tempo
  const broadcastAt = useRef(new Map<string, number>());
  const bus = useRef<BroadcastBus['current']>(new Set());
  useRealtime('private-chats', (channel) =>
    channel.on('postgres_changes', { event: '*', schema: 'public', table: 'private_chats' }, (payload) => {
      const row = (payload.eventType === 'DELETE' ? payload.old : payload.new) as PrivateChat;
      const fast = row?.id ? broadcastAt.current.get(row.id) : undefined;
      if (payload.eventType !== 'DELETE' && fast !== undefined && Date.now() - fast < 20_000) return;
      applyChatChange(payload.eventType, row);
    })
    // "Liberar" (0164): quem atendia é avisado na hora
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'private_chat_events', filter: 'type=eq.released' }, (payload) => {
      const e = payload.new as PrivateChatEvent;
      if (!e?.id || eventFrom(e) !== viewer.me || e.user_id === viewer.me) return;
      const m = e.metadata ?? {};
      const customer = typeof m.customer === 'string' && m.customer ? m.customer : 'o cliente';
      const admin = typeof m.by_name === 'string' && m.by_name ? m.by_name : 'um administrador';
      toast.info(`A conversa com ${customer} foi liberada por ${admin}`, { description: e.note ? `Motivo: ${e.note}` : undefined });
      setChats((prev) => prev.map((x) => (x.id === e.chat_id ? { ...x, assigned_to: null, released_from: viewer.me } : x)));
    }),
    // quem assumiu outra conversa nem sempre chega pelo tempo real: ao reconectar, ao ver a aba de novo e a cada minuto
    // (só com a aba visível) a lista é buscada de novo
    { onResync: () => router.refresh(), pollMs: 60_000 },
  );
  // aviso rápido (0205) das conversas: a mesma linha, sem esperar a checagem de permissão de cada usuário
  useRealtime(
    `private:${viewer.companyId ?? 'sem-empresa'}`,
    (channel) =>
      channel.on('broadcast', { event: 'chg' }, ({ payload }) => {
        const p = payload as BroadcastPayload;
        if (!p?.row) return;
        for (const h of bus.current) h(p);
        if (p.table !== 'private_chats') return;
        const row = p.row as unknown as PrivateChat;
        broadcastAt.current.set(row.id, Date.now());
        applyChatChange(p.op ?? 'UPDATE', row);
      }),
    // voltou a conectar: a conversa aberta busca o que pode ter perdido
    { private: true, optional: true, enabled: Boolean(viewer.companyId), onResync: () => bus.current.forEach((h) => h('resync')) },
  );

  const choose = useCallback(
    (id: string | null) => {
      setSelected(id);
      if (id && !silent) setChats((prev) => prev.map((c) => (c.id === id ? { ...c, unread_count: 0 } : c)));
      router.replace(id ? `${pathname}?c=${id}` : pathname, { scroll: false });
    },
    [pathname, router, silent],
  );
  useEffect(() => {
    chatsRef.current = chats;
    selectedRef.current = selected;
    chooseRef.current = choose;
  });
  // abre a conversa do resultado (buscando-a se ela não está na lista carregada) com a pesquisa já posicionada
  const openHit = async (h: { id: string; chat_id: string }) => {
    if (!all.some((c) => c.id === h.chat_id)) {
      const { data } = await createClient().from('private_chats').select('*').eq('id', h.chat_id).maybeSingle();
      if (!data) return void toast.error('Não foi possível abrir essa conversa.');
      setPinned((prev) => [data as PrivateChat, ...prev]);
    }
    setSeed((prev) => ({ chatId: h.chat_id, term: globalTerm, messageId: h.id, n: (prev?.n ?? 0) + 1 }));
    choose(h.chat_id);
  };

  const inTab = (c: PrivateChat, t: Tab) =>
    t === 'closed'
      ? Boolean(c.closed_at)
      : !c.closed_at && (t === 'team' || (t === 'mine' ? c.assigned_to === viewer.me : !c.assigned_to));
  const term = q.trim().toLowerCase();
  // abertas + finalizadas carregadas (as mais antigas só depois de escolher um período maior)
  const base = needsOlder ? [...chats, ...older.filter((o) => !chats.some((c) => c.id === o.id))] : chats;
  // conversas abertas pela pesquisa que não estavam na lista carregada
  const withPinned = pinned.length ? [...base, ...pinned.filter((p) => !base.some((c) => c.id === p.id))] : base;
  // pesquisando: junta o que o banco achou (finalizadas e conversas que a lista não carregou)
  const searching = q.trim().length > 0;
  const all = searching && found.length ? [...withPinned, ...found.filter((f) => !withPinned.some((c) => c.id === f.id))] : withPinned;
  // filtro por responsável: para quem vê a equipe, nas abas que misturam responsáveis (Todos e Finalizadas)
  const showOwnerFilter = viewer.seesTeam && viewer.agents.length > 0 && (tab === 'team' || tab === 'closed');
  // pesquisando, vale todas as abas (abertas e finalizadas): o cliente aparece onde estiver, e a etiqueta de cada conversa diz a situação.
  // Quem não vê a equipe toda continua sem ver as conversas de colegas
  const visibleToMe = (c: PrivateChat) => viewer.seesTeam || !c.assigned_to || c.assigned_to === viewer.me;
  const list = [...all]
    .filter((c) => searching || tab !== 'closed' || period.days === 0 || (c.closed_at ?? '') >= period.since)
    .filter((c) => !searching || (matchesChat(c, q) && visibleToMe(c)))
    .filter((c) => !tagFilter || (c.tags ?? []).includes(tagFilter))
    .filter((c) => !sectorFilter || (sectorFilter === 'none' ? !sectorOf(c) : sectorOf(c) === sectorFilter))
    .filter((c) => !showOwnerFilter || !ownerFilter || (ownerFilter === 'none' ? !c.assigned_to : c.assigned_to === ownerFilter))
    .filter((c) => searching || inTab(c, tab))
    .sort((a, b) => (activityOf(b) > activityOf(a) ? 1 : -1));
  const current = all.find((c) => c.id === selected) ?? null;
  // conversa aberta que não está na lista carregada (recém-criada em "Nova conversa", link de aviso, conversa antiga):
  // busca direto no banco e a mantém na tela, para a conversa abrir sempre
  const [missingTried, setMissingTried] = useState<string | null>(null);
  useEffect(() => {
    if (!selected || current || missingTried === selected) return;
    let alive = true;
    const load = async () => {
      const { data } = await createClient().from('private_chats').select('*').eq('id', selected).maybeSingle();
      if (!alive) return;
      setMissingTried(selected);
      if (data) setPinned((prev) => (prev.some((p) => p.id === (data as PrivateChat).id) ? prev : [data as PrivateChat, ...prev]));
    };
    void load();
    return () => {
      alive = false;
    };
  }, [selected, current, missingTried]);
  const unreadOf = (f: (c: PrivateChat) => boolean) => chats.filter((c) => f(c) && c.unread_count > 0).length;
  // aguardando (sem responsável), meus atendimentos, finalizados e, para administradores, todos em
  // atendimento (0119)
  // rótulos curtos para caber numa linha; o nome completo fica na dica
  const TABS: { key: Tab; label: string; title: string; unread: number; count?: number }[] = [
    { key: 'queue', label: 'Aguardando', title: 'Aguardando atendimento (sem responsável)', unread: unreadOf((c) => inTab(c, 'queue')), count: chats.filter((c) => inTab(c, 'queue')).length },
    { key: 'mine', label: 'Meus atendimentos', title: 'Meus atendimentos', unread: unreadOf((c) => inTab(c, 'mine')), count: chats.filter((c) => inTab(c, 'mine')).length },
    { key: 'closed', label: 'Finalizado', title: 'Atendimentos finalizados', unread: 0 },
    ...(viewer.seesTeam ? [{ key: 'team' as const, label: 'Todos', title: 'Todos em atendimento na equipe', unread: unreadOf((c) => inTab(c, 'team')) }] : []),
  ];
  const ownerName = (id: string) => viewer.agents.find((a) => a.id === id)?.name ?? 'outro usuário';

  return (
    <Card className="grid h-[calc(100vh-14rem)] min-h-[32rem] overflow-hidden md:grid-cols-[30rem_minmax(0,1fr)]">
      <div className={cn('flex min-h-0 flex-col border-line md:border-r', current && 'hidden md:flex')}>
        <div className="flex items-center gap-2 border-b border-line p-3">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <Input value={q} onChange={(e) => { setQ(e.target.value); setMsgLimit(MSG_PAGE); }} placeholder="Buscar conversa" className="pl-9" aria-label="Buscar conversa" />
          </div>
          {viewer.seesAll && (
            <Button
              type="button"
              size="sm"
              variant={supervise ? 'primary' : 'secondary'}
              onClick={toggleSupervise}
              aria-pressed={supervise}
              aria-label="Modo supervisão"
              title={supervise ? 'Modo supervisão ligado: abrir a conversa não marca como lida para a equipe' : 'Modo supervisão: ver conversas sem marcar como lidas'}
            >
              <Eye className="h-4 w-4" />
            </Button>
          )}
          <Button type="button" size="sm" onClick={() => setCreating(true)} aria-label="Nova conversa" title="Nova conversa">
            <MessageSquarePlus className="h-4 w-4" />
          </Button>
        </div>
        <div className="flex gap-1 overflow-x-auto border-b border-line px-2 py-2 [scrollbar-width:none]" role="tablist" aria-label="Quais conversas">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              onClick={() => setTab(t.key)}
              title={t.title}
              className={cn(
                'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1.5 py-1 text-[9px] font-medium',
                tab === t.key ? 'btn-signal text-brand-ink' : 'bg-surface-2 text-ink-2 hover:text-ink',
              )}
            >
              {t.label}
              {t.unread > 0 ? (
                <span className="tabular rounded-full bg-good px-1.5 text-[9px] font-semibold text-white" title="Não lidas">
                  {t.unread}
                </span>
              ) : (
                (t.count ?? 0) > 0 && <span className="tabular text-[9px] opacity-70">{t.count}</span>
              )}
            </button>
          ))}
        </div>
        {(tags.length > 0 || (sectors && viewer.seesAll) || showOwnerFilter) && (
          <div className="flex gap-2 border-b border-line px-3 py-2">
            {/* setor do número da conversa (0121): filtro só para administradores; os demais já veem só o seu setor (0134) */}
            {sectors && viewer.seesAll && (
              <select
                value={sectorFilter}
                onChange={(e) => setSectorFilter(e.target.value)}
                aria-label="Filtrar por setor"
                className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-base text-ink outline-none focus:border-brand-line sm:text-xs"
              >
                <option value="">Todos os setores</option>
                {sectors.options.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
                <option value="none">Sem setor</option>
              </select>
            )}
            {showOwnerFilter && (
              <select
                value={ownerFilter}
                onChange={(e) => setOwnerFilter(e.target.value)}
                aria-label="Filtrar por responsável"
                className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-base text-ink outline-none focus:border-brand-line sm:text-xs"
              >
                <option value="">Todos os responsáveis</option>
                <option value="none">Sem responsável</option>
                {viewer.agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.id === viewer.me ? `${a.name} (você)` : a.name}
                  </option>
                ))}
              </select>
            )}
            {tags.length > 0 && (
              <select
                value={tagFilter}
                onChange={(e) => setTagFilter(e.target.value)}
                aria-label="Filtrar por etiqueta"
                className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-base text-ink outline-none focus:border-brand-line sm:text-xs"
              >
                <option value="">Todas as etiquetas</option>
                {tags.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
        {tab === 'closed' && (
          <div className="flex items-center gap-2 border-b border-line px-3 py-2 text-xs text-ink-2">
            <label htmlFor="closed-period" className="shrink-0">
              Finalizadas
            </label>
            <select
              id="closed-period"
              value={period.days}
              onChange={(e) => {
                const days = Number(e.target.value);
                setPeriod({ days, since: closedSince(days) });
              }}
              className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-base text-ink outline-none focus:border-brand-line sm:text-xs"
            >
              {CLOSED_PERIODS.map((p) => (
                <option key={p.days} value={p.days}>
                  {p.label}
                </option>
              ))}
            </select>
            {olderState === 'loading' && <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-label="Carregando" />}
          </div>
        )}
        {tab === 'closed' && olderState === 'error' && <p className="border-b border-line px-3 py-2 text-xs text-critical-ink">Não foi possível carregar as finalizadas mais antigas.</p>}
        {tab === 'closed' && needsOlder && olderState === 'idle' && older.length >= CLOSED_MAX && (
          <p className="border-b border-line px-3 py-2 text-xs text-ink-2">Mostrando as {CLOSED_MAX} mais recentes do período. Reduza o período para ver as demais.</p>
        )}
        <ul className="min-h-0 flex-1 overflow-y-auto">
          {list.length === 0 && (
            <li className="p-6 text-center text-sm text-muted">
              {term || tagFilter || sectorFilter || (showOwnerFilter && ownerFilter) ? 'Nenhuma conversa encontrada.' : tab === 'queue' ? 'Nenhum atendimento aguardando.' : tab === 'mine' ? 'Você não está com nenhum atendimento em andamento.' : tab === 'closed' ? (period.days === 0 ? 'Nenhum atendimento finalizado.' : `Nenhum atendimento finalizado nos últimos ${period.days} dias.`) : 'Nenhuma conversa ainda. As mensagens no privado aparecem aqui; use o botão + para iniciar uma.'}
            </li>
          )}
          {searching && list.length > 0 && (
            <li className="border-b border-line bg-surface-2/60 px-3 py-1 text-[9px] text-muted">Pesquisando em todas as abas (abertas e finalizadas)</li>
          )}
          {list.map((c) => {
            const title = chatTitle(c);
            return (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => choose(c.id)}
                  className={cn('flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-surface-2', c.id === selected && 'bg-brand-soft/60')}
                >
                  <Avatar
                    jid={photos[c.id]}
                    hasPhoto={Boolean(photos[c.id])}
                    name={title}
                    fallback={initials(title, CONTACT_INITIALS)}
                    className="h-10 w-10 rounded-full bg-brand-soft text-xs text-brand-text"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className={cn('min-w-0 flex-1 truncate text-sm', c.unread_count ? 'font-semibold' : 'font-medium')}>{title}</span>
                      {activityOf(c) && (
                        <span className="shrink-0 text-[9px] text-muted" suppressHydrationWarning>
                          {timeAgo(activityOf(c))}
                        </span>
                      )}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-xs text-ink-2">{c.last_message_preview ?? 'sem mensagens'}</span>
                      {c.unread_count > 0 && (
                        <span className="tabular shrink-0 rounded-full bg-good px-1.5 text-[9px] font-semibold text-white">{c.unread_count}</span>
                      )}
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-1">
                      {/* aguardando → quem está atendendo (ao responder ou assumir) → finalizado, sem o nome */}
                      {c.closed_at ? (
                        <span className="rounded-full bg-surface-2 px-1.5 text-[9px] font-medium leading-4 text-ink-2">finalizado</span>
                      ) : !c.assigned_to ? (
                        <span className="rounded-full bg-warning/15 px-1.5 text-[9px] font-medium leading-4 text-warning-ink">aguardando</span>
                      ) : (
                        <span className="rounded-full bg-good/15 px-1.5 text-[9px] font-medium leading-4 text-good-ink" title="Quem está atendendo">
                          {ownerName(c.assigned_to)}
                        </span>
                      )}
                      {sectorOf(c) && !sectorFilter && (
                        <span className="rounded-full bg-series-1/10 px-1.5 text-[9px] font-medium leading-4 text-series-1">{sectorName(sectorOf(c))}</span>
                      )}
                      <TagChips ids={c.tags} all={tags} size="xs" />
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
          {globalOn && (
            <li className="border-t border-line">
              <p className="flex items-center gap-2 bg-surface-2 px-3 py-1.5 text-[9px] font-semibold uppercase tracking-wide text-muted">
                Mensagens
                {msgHits.length > 0 && (
                  <span className="tabular rounded-full bg-surface px-1.5 normal-case" title="Mensagens que contêm o texto (a mais recente primeiro)">
                    {msgHits.length}
                    {msgHits.length >= msgLimit ? '+' : ''} encontrada{msgHits.length > 1 ? 's' : ''}
                  </span>
                )}
                {msgState === 'loading' && <Loader2 className="h-3 w-3 animate-spin" aria-label="Pesquisando" />}
              </p>
              {msgState === 'error' && <p className="px-3 py-3 text-xs text-critical-ink">Pesquisa de mensagens indisponível (falta aplicar o script do banco, item 0177).</p>}
              {msgState === 'idle' && msgHits.length === 0 && <p className="px-3 py-3 text-xs text-muted">Nenhuma mensagem com “{globalTerm}”.</p>}
              <ul>
                {msgHits.map((h) => {
                  const sn = snippet(h.body, globalTerm);
                  const who = h.chat_name || (h.chat_phone ? formatPhone(h.chat_phone) : 'Conversa');
                  return (
                    <li key={h.id}>
                      <button type="button" onClick={() => openHit(h)} className="flex w-full flex-col gap-0.5 px-3 py-2 text-left hover:bg-surface-2">
                        <span className="flex items-baseline justify-between gap-2">
                          <span className="min-w-0 truncate text-sm font-medium">{who}</span>
                          <span className="tabular shrink-0 text-[9px] text-muted">{formatDateTime(h.sent_at, timeZone)}</span>
                        </span>
                        <span className="line-clamp-2 break-words text-xs text-ink-2">
                          {h.from_me && <span className="text-muted">Você: </span>}
                          {sn.before}
                          <mark className="rounded bg-warning/40 px-0.5 text-inherit">{sn.match}</mark>
                          {sn.after}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {msgHits.length >= msgLimit && msgLimit < MSG_MAX && (
                <button type="button" onClick={() => setMsgLimit((n) => Math.min(n + MSG_PAGE, MSG_MAX))} className="w-full border-t border-line px-3 py-2 text-xs font-medium text-brand-text hover:bg-surface-2">
                  Ver mais resultados
                </button>
              )}
            </li>
          )}
        </ul>
      </div>
      <div className={cn('min-h-0', !current && 'hidden md:block')}>
        {current ? (
          <ChatView
            bus={bus}
            key={seed && seed.chatId === current.id ? `${current.id}-${seed.n}` : current.id}
            seed={seed && seed.chatId === current.id ? seed : null}
            onDeleted={() => {
              const id = current.id;
              setChats((prev) => prev.filter((c) => c.id !== id));
              setPinned((prev) => prev.filter((c) => c.id !== id));
              setOlder((prev) => prev.filter((c) => c.id !== id));
              choose(null);
              router.refresh();
            }}
            chat={current}
            photo={photos[current.id]}
            timeZone={timeZone}
            onBack={() => choose(null)}
            silent={silent}
            onUnread={() => {
              const id = current.id;
              void markPrivateChatUnread(id).then((res) => {
                if (!res.ok) return void toast.error(res.error);
                setChats((prev) => prev.map((c) => (c.id === id ? { ...c, unread_count: Math.max(c.unread_count, 1) } : c)));
                toast.success('Conversa marcada como não lida');
              });
              // fecha a conversa (aberta, ela seria marcada como lida de novo)
              choose(null);
            }}
            tags={tags}
            viewer={viewer}
            onClosed={(closed, owner) =>
              setChats((prev) => {
                const patch = { closed_at: closed ? new Date().toISOString() : null, assigned_to: owner, unread_count: closed ? 0 : current.unread_count };
                // conversa finalizada antiga (carregada à parte) que foi reaberta: passa para a lista principal
                return prev.some((c) => c.id === current.id) ? prev.map((c) => (c.id === current.id ? { ...c, ...patch } : c)) : [{ ...current, ...patch }, ...prev];
              })
            }
            onOwner={(owner) => {
              // passou para outra pessoa (sem ver todas): a conversa sai da lista
              if (owner && owner !== viewer.me && !viewer.seesTeam) {
                setChats((prev) => prev.filter((c) => c.id !== current.id));
                choose(null);
              } else setChats((prev) => prev.map((c) => (c.id === current.id ? { ...c, assigned_to: owner } : c)));
            }}
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-sm text-muted">
            <UserRound className="h-10 w-10" />
            Escolha uma conversa ou inicie uma nova.
            <Button type="button" size="sm" variant="secondary" onClick={() => setCreating(true)}>
              <MessageSquarePlus className="h-4 w-4" /> Nova conversa
            </Button>
          </div>
        )}
      </div>
      {creating && (
        <NewChatDialog
          onClose={() => setCreating(false)}
          onOpen={(id) => {
            router.refresh();
            choose(id);
          }}
        />
      )}
    </Card>
  );
}
