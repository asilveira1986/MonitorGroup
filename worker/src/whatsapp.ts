import { Boom } from '@hapi/boom';
import makeWASocket, {
  ALL_WA_PATCH_NAMES,
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  generateMessageIDV2,
  isJidGroup,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  proto,
  type AnyMessageContent,
  type BinaryNode,
  type GroupMetadata,
  type GroupParticipant,
  type WAMessage,
  type WASocket,
} from 'baileys';
import { onClientMessage, resolveDisconnectAlerts } from './alerts.js';
import { clearAuthState, hasAuthState, usePostgresAuthState } from './auth-state.js';
import { closingTemplate, findCompanyNumber, findSignedMember, findTeamMember, getSettings, isCompanyActive } from './cache.js';
import { isClosingMessage } from './closing.js';
import { check, db, type GroupRow, type InstanceRow } from './db.js';
import { logger } from './logger.js';
import { AvatarQueue } from './avatars.js';
import { storeMessageMedia, storePrivateMedia } from './media.js';
import { messagePreview, type AutomationService } from './automation/service.js';
import type { SockLike } from './automation/types.js';
import { decodeVote, parsePollMessage } from './closing-flow/poll.js';
import type { ClosingService } from './closing-flow/service.js';
import type { ChatbotService } from './chatbot/service.js';
import { loadChatbotPollMessage } from './chatbot/store.js';
import { loadPollMessage } from './closing-flow/store.js';
import { contactCardsOf, extractContent, forwardedAsVoice, withMentions as withMentionList, isAcknowledgement, isForwarded, isStickerOrEmoji, isThanksAfterTeam, changeFromUpdate, messageChangeOf, phoneFromJid, quoteOf, quotedAuthor, quotedMessageId, reactionOf } from './text.js';
import { processDemandSignals } from './demands.js';
import { contactName, isPrivateJid, privateEnabled, saveContacts } from './private.js';
import { selfReadIds } from './receipts.js';
import { ackErrorCode, ERROR_STATUS, groupFailureAlert, privateFailureAlert, retryDelayMs, shouldRetrySend } from './delivery.js';
import { JidCache, needsRedelivery, REDELIVER_DAYS, resolveDestination } from './jid-resolve.js';
import { ALL_STAGES, DelayStats, realtimeRetryMs, SerialRunner, STAGE_OF_TABLE, STALE_PENDING_MS, WantedStages, wakeFromBroadcast, type OutboxStage } from './outbox-fast.js';
import { audioContent } from './audio.js';
import { chooseProfile, isPaired, type MonitorCreds } from './connection-profile.js';
import { templateRaw, UNREAD_TEMPLATE_LABELS } from './template.js';
import { runHistoryRecovery, type Cursor, type Page, type RecoveryResult } from './history-recovery.js';
import { buildParticipantEvent, type KnownMember } from './group-events.js';
import { isInformational } from './informational.js';
import { opensPendingPrivate } from './private-pending.js';
import { groupEarlyPayload, sendBroadcast, sendEarly } from './early-broadcast.js';
import { env } from './env.js';
import { FOLLOWUP_RULES } from './followup-rules.js';
import { addressedName, buildNameResolver, buildResolver, classifyFollowup, markAddressedElsewhere, mentionKeys, personKey, type FollowupMessage } from './followup.js';
import { aiFollowup } from './conversation-ai.js';
import { DEFAULT_COMMITMENT_VERBS } from './commitment.js';

const MAX_QR_ATTEMPTS = 6; // ~2 minutos esperando a leitura do QR code
/** respostas do painel que não saíram neste prazo (WhatsApp desconectado) falham em vez de sair atrasadas */
const OUTBOX_EXPIRE_MS = 10 * 60_000;
/** de quanto em quanto tempo o worker confere o que o painel pediu (conectar, enviar, editar...): é o atraso máximo até a mensagem sair */
const POLL_MS = 1_000;
/** ciclo de atendimento do painel acima disto (ms) é registrado no log como lento */
const OUTBOX_SLOW_CYCLE_MS = 2_000;
const HEARTBEAT_MS = 60_000;
const RECOVERY_POLL_MS = 30_000;
/** sincronização das cópias do mesmo grupo em números diferentes (0166) */
const COPY_SYNC_MS = 60_000;
/** pendência da conversa por regras (0167) */
const FOLLOWUP_SWEEP_MS = 2 * 60_000;
const FOLLOWUP_DEBOUNCE_MS = 5_000;
const FOLLOWUP_MESSAGES = 60;
/** depois de um celular mudo, os demais pedidos dessa conexão são encerrados por este tempo */
const RECOVERY_MUTE_MS = 10 * 60_000;
const RECOVERY_BETWEEN_GROUPS_MS = 3_000;
/** nota do pedido de recuperação privada parado por falta de conexão (aparece no painel) */
const PRIVATE_RECOVERY_WAITING_NOTE = 'Aguardando: o número conectado não está conectado agora. Reconecte em Configurações › WhatsApp; o pedido segue sozinho.';
/** espera pela resposta do celular a cada pedido de histórico (0161) */
const RECOVERY_REPLY_MS = 45_000;
/** depois da primeira parte da resposta, espera um instante por partes seguintes */
const RECOVERY_QUIET_MS = 2_000;
/** mensagem nova depois de tanto tempo sem nada guardado no grupo: pede o intervalo ao celular sozinho (0165) */
const GAP_FILL_MIN_MS = 24 * 3600_000;
/** no máximo um pedido automático por grupo nesse intervalo, e tantos por número por dia */
const GAP_FILL_GROUP_EVERY_MS = 12 * 3600_000;
const GAP_FILL_PER_DAY = 40;
// mensagens sem remetente: pede ao celular o reenvio (sob demanda) de tempos em tempos
const RECOVER_SENDERS_MS = 6 * 60 * 60_000;

type Session = {
  /**
   * avisos e demandas das mensagens (regras de alerta, notificações, classificação por IA): em
   * fila própria, na ordem, sem segurar a gravação da próxima mensagem
   */
  sideQueue?: Promise<void>;
  /** revisão cliente × equipe agendada depois de completar remetentes (0081) */
  recalcTimer?: ReturnType<typeof setTimeout> | null;
  instanceId: string;
  /** empresa dona desta conexão (multiempresa) */
  companyId: string;
  sock: WASocket;
  qrAttempts: number;
  stopped: boolean;
  queue: Promise<void>;
  groupCache: Map<string, GroupRow>;
  /** resolvida quando a lista de grupos foi sincronizada (o histórico espera por ela) */
  groupsReady: Promise<void>;
  markGroupsReady: () => void;
  history: HistoryImport | null;
  /** respostas enviadas pelo painel: id da mensagem no WhatsApp -> nome de quem respondeu */
  outbox: Map<string, string>;
  /** respostas do painel que usaram a mensagem de fechamento (\fechamento) */
  closingOutbox: Set<string>;
  /** LID -> telefone (jid) e nome já descobertos, para não consultar de novo */
  lidPhones: Map<string, string | null>;
  /** LIDs sem número conhecido: não procura de novo no banco antes de alguns minutos */
  lidMisses?: Map<string, number>;
  lidNames: Map<string, string>;
  /** fotos de perfil dos participantes e do grupo (uma de cada vez) */
  avatars: AvatarQueue;
  /** recuperação de mensagens antigas em andamento (0161): recebe as respostas do histórico sob demanda */
  recovery?: { groupJid: string; /** conversa privada: o mesmo jid na outra forma (LID/telefone) */ altJid?: string | null; deliver: (messages: WAMessage[]) => void } | null;
  /** mensagens de grupo que chegaram sem poder ser abertas (id -> jid do grupo), à espera do reenvio do WhatsApp (0165) */
  undecrypted?: Map<string, string>;
  /** buraco preenchido sozinho (0165): último pedido automático por grupo e quantos hoje */
  gapFill?: { last: Map<string, number>; day: string; count: number };
};

type HistoryImport = {
  queue: Promise<void>;
  imported: number;
  touchedGroups: Set<string>;
  /** mensagens antigas que ganharam o remetente nesta importação (0078) */
  sendersFilled?: number;
  liveSince: string;
  finishTimer: ReturnType<typeof setTimeout> | null;
};

/** messageTimestamp pode vir como number ou Long */
const toSeconds = (ts: unknown): number => {
  if (typeof ts === 'number') return ts;
  if (ts && typeof (ts as { toNumber?: () => number }).toNumber === 'function') return (ts as { toNumber: () => number }).toNumber();
  const n = Number(ts);
  return Number.isFinite(n) && n > 0 ? n : Math.floor(Date.now() / 1000);
};

const HISTORY_BATCH = 500;
const HISTORY_IDLE_MS = 30_000; // sem novos lotes por 30s = importação concluída

type OutboxTiming = { instancia: string; ms: number; grupos: number; acoes: number; privadas: number; acoesPrivadas: number };

type OutgoingRow = {
  id: string;
  group_id: string;
  text_to_send: string;
  quoted_message_id: string | null;
  sender_name: string;
  closes_conversation?: boolean;
  // áudio gravado no painel (0074)
  message_type?: string;
  media_path?: string | null;
  media_mime?: string | null;
  voice?: boolean;
  // pessoas marcadas com @ (0147)
  mentions?: string[] | null;
  // encaminhar e responder citando o privado (0105)
  media_name?: string | null;
  forwarded?: boolean;
  quoted_private_message_id?: string | null;
};

/** "Encaminhada" no WhatsApp (0105) */
const FORWARDED = { isForwarded: true, forwardingScore: 1 };

/** Conteúdo de um arquivo guardado no Storage, pronto para o WhatsApp (imagem, vídeo, áudio, documento). */
export async function mediaContent(type: string, buffer: Buffer, mimetype: string, opts: { caption?: string; fileName?: string | null; voice?: boolean }) {
  if (type === 'image') return { image: buffer, caption: opts.caption, mimetype };
  if (type === 'video') return { video: buffer, caption: opts.caption, mimetype };
  if (type === 'audio') return audioContent(buffer, mimetype, Boolean(opts.voice));
  // figurinha (0160): arquivo .webp enviado como figurinha, sem legenda
  if (type === 'sticker') return { sticker: buffer, mimetype: 'image/webp' };
  return { document: buffer, mimetype, fileName: opts.fileName ?? 'arquivo', caption: opts.caption };
}

/**
 * Revisão cliente × equipe só dos grupos que mudaram (0084); sem o script, a completa (0076).
 * Uma por empresa de cada vez: pedidos seguidos (várias conexões, contatos, remetentes) se juntam.
 */
const recalcRunning = new Map<string, Promise<{ data: unknown; error: { message: string } | null }>>();
function recalcSenders(companyId: string) {
  const running = recalcRunning.get(companyId);
  if (running) return running;
  const run = (async () => {
    const r = await db.rpc('recalc_company_senders', { p_company_id: companyId });
    if (r.error && /recalc_company_senders/.test(r.error.message)) {
      return await db.rpc('recalc_company_groups', { p_company_id: companyId });
    }
    return r;
  })().finally(() => recalcRunning.delete(companyId));
  recalcRunning.set(companyId, run);
  return run;
}

const baileysLogger = logger.child({ module: 'baileys' });
baileysLogger.level = process.env.BAILEYS_LOG_LEVEL ?? 'warn';

/**
 * Mensagem interativa (Pix, botões, lista, template): guarda o conteúdo bruto (0232) e, se a mensagem já estava gravada
 * sem texto (formato que antes não era lido), preenche o texto agora, sem mexer no que já tinha texto.
 */
async function syncTemplateMessage(
  table: 'messages' | 'private_messages',
  match: Record<string, string>,
  message: proto.IMessage | null | undefined,
  content: { type: string; body: string | null },
  inserted: boolean,
): Promise<boolean> {
  const content0 = normalizeMessageContent(message);
  const raw = templateRaw(content0);
  if (!raw) return false;
  let filled = false;
  if (!inserted && content.body) {
    const { data } = await db
      .from(table)
      .update({ body: content.body, message_type: content.type })
      .match(match)
      .is('body', null)
      .in('message_type', UNREAD_TEMPLATE_LABELS)
      .select('id');
    filled = Boolean(data?.length);
  }
  // a coluna só existe depois do script 0232: sem ela, o erro é ignorado
  await db.from(table).update({ raw_content: raw }).match(match).then(() => {}, () => {});
  return filled;
}

export class WhatsAppManager {
  private sessions = new Map<string, Session>();
  /** mensagens privadas enviadas pelo painel que dá para reenviar se o WhatsApp recusar (id da mensagem -> como reenviar) */
  private resendable = new Map<string, { resend: () => Promise<unknown>; attempts: number }>();
  /** mensagens privadas que já geraram o alerta de não entregue (um só por mensagem) */
  private failureAlerted = new Set<string>();
  private senderNames = new Map<string, { name: string; at: number }>();
  /** endereço certo de cada número brasileiro (com ou sem o 9), achado no WhatsApp: ver jid-resolve.ts */
  /** a coluna picked_at (0203) existe? Vira false na primeira vez que o banco disser que não. */
  private pickedAtColumn = true;
  private jidCache = new JidCache();
  /** último resumo do reenvio por número, para o log não repetir a mesma linha a cada ciclo */
  private redeliverSummary = new Map<string, string>();
  /** envio imediato (outbox-fast.ts): um atendimento por vez para cada número, com as etapas pedidas */
  private outboxRunner = new SerialRunner<unknown>();
  private wantedStages = new WantedStages();
  /** quanto as mensagens do painel esperaram na fila até o worker pegar (resumo no log a cada 5 minutos) */
  private delayStats = new DelayStats();
  /** ids das mensagens privadas avisadas pelo banco (por número): o envio pega direto, sem consultar a fila antes */
  private privateHints = new Map<string, string[]>();
  /** canal de Broadcast `private:<empresa>` de cada empresa: o aviso mais rápido de mensagem nova na fila privada */
  private privateWake = new Map<string, ReturnType<typeof db.channel>>();
  private privateWakeFails = new Map<string, number>();
  private outboxChannel: ReturnType<typeof db.channel> | null = null;
  private outboxRealtimeAttempts = 0;
  private outboxRealtimeOk = false;
  private reconnectAttempts = new Map<string, number>();
  private version: [number, number, number] | undefined;

  /** de onde veio a versão anunciada (exibido no painel) */
  private versionSource = 'padrão da biblioteca';

  whatsappVersion() {
    return this.version ? `${this.version.join('.')} (${this.versionSource})` : 'padrão da biblioteca';
  }

  private versionFetchedAt = 0;

  /**
   * Versão do WhatsApp Web anunciada na conexão. Uma versão antiga faz o WhatsApp
   * fechar a conexão antes do QR code (428). Ordem: versão atual publicada em
   * web.whatsapp.com -> versão do repositório da biblioteca -> versão embutida.
   */
  private async refreshVersion(force = false) {
    if (!force && this.version && Date.now() - this.versionFetchedAt < 6 * 3600_000) return;
    const sources = [
      { name: 'web.whatsapp.com', fetch: () => fetchLatestWaWebVersion() },
      { name: 'repositório da biblioteca', fetch: () => fetchLatestBaileysVersion() },
    ];
    for (const source of sources) {
      try {
        const result = await source.fetch();
        if (result.error || !result.isLatest) continue;
        this.version = result.version;
        this.versionSource = source.name;
        this.versionFetchedAt = Date.now();
        logger.info({ version: this.version, source: source.name }, 'versão do WhatsApp Web');
        return;
      } catch {
        /* tenta a próxima fonte */
      }
    }
    logger.warn({ version: this.version }, 'não foi possível obter a versão mais recente do WhatsApp Web');
  }

  /** Fecha as conexões sem deslogar (a sessão continua salva no banco). */
  async shutdown() {
    for (const id of [...this.sessions.keys()]) await this.stop(id);
  }

  async init() {
    await this.refreshVersion(true);

    // Reconecta automaticamente as instâncias que já tinham sessão salva
    const instances = (check(await db.from('whatsapp_instances').select('*'), 'load instances') ?? []) as InstanceRow[];
    for (const inst of instances) {
      if (inst.requested_action) continue; // tratado pelo poll
      // empresa suspensa: a sessão fica salva, mas não conecta
      if (!(await isCompanyActive(inst.company_id))) {
        if (inst.status !== 'disconnected') {
          await this.updateInstance(inst.id, { status: 'disconnected', qr_code: null, last_error: 'Empresa suspensa' });
        }
        continue;
      }
      if (await hasAuthState(inst.id)) {
        await this.start(inst.id);
      } else if (inst.status !== 'disconnected') {
        await this.updateInstance(inst.id, { status: 'disconnected', qr_code: null });
      }
    }

    // envio interrompido por um reinício: não reenvia (poderia duplicar), avisa no painel
    await db
      .from('outgoing_messages')
      .update({ status: 'failed', error: 'Envio interrompido por um reinício do serviço. Confira no WhatsApp e tente de novo se preciso.' })
      .eq('status', 'sending');

    setInterval(() => void this.poll(), POLL_MS);
    // envio sem espera: o banco avisa na hora em que uma mensagem entra na fila do painel; o ciclo acima fica como rede de segurança
    this.startOutboxRealtime();
    setInterval(() => void this.outboxWatchdog(), 10_000);
    // mensagens que foram para o endereço errado (número brasileiro com ou sem o 9): reenvia ao endereço certo, uma vez cada
    setTimeout(() => void this.redeliverMisaddressed().catch((err) => logger.warn({ err }, 'falha ao reenviar as mensagens do endereço errado')), 90_000);
    setInterval(() => void this.redeliverMisaddressed().catch((err) => logger.warn({ err }, 'falha ao reenviar as mensagens do endereço errado')), 10 * 60_000);
    setInterval(() => this.logDelayStats(), 5 * 60_000);
    setInterval(() => void this.heartbeat(), HEARTBEAT_MS);
    setInterval(() => {
      for (const s of this.sessions.values()) void this.recoverUnknownSenders(s);
    }, RECOVER_SENDERS_MS);
    // recuperação de mensagens antigas pedida no painel (0161, experimental)
    // e nas conversas privadas (0178, só pedida pelo administrador geral): uma fila só, os grupos primeiro
    setInterval(() => void this.processRecoveryQueues(), RECOVERY_POLL_MS);
    // cópias do mesmo grupo em números diferentes ficam com a mesma conversa (0166): ao iniciar, os últimos 30 dias;
    // depois, de minuto em minuto, as últimas 6 horas
    setTimeout(() => void this.syncGroupCopies(24 * 30), 60_000);
    setInterval(() => void this.syncGroupCopies(6), COPY_SYNC_MS);
    // pendência da conversa por regras (0167): grupos com mensagem nova desde o último cálculo
    // ao iniciar, reavalia as pendências abertas (as regras podem ter mudado desde o último cálculo)
    setTimeout(async () => {
      await db.from('groups').update({ followup_updated_at: null }).in('followup_status', ['company', 'client']).then(() => {}, () => {});
      await this.reviewInformationalPendings().catch((err) => logger.warn({ err }, 'falha ao revisar as pendências que eram só informe'));
      await this.reclassifySignedMessages().catch((err) => logger.warn({ err }, 'falha ao revisar as mensagens assinadas pela equipe'));
      await this.reviewPrivateOpensPending().catch((err) => logger.warn({ err }, 'falha ao revisar as pendências das conversas privadas'));
      void this.sweepFollowups();
    }, 45_000);
    setInterval(() => void this.sweepFollowups(), FOLLOWUP_SWEEP_MS);
  }

  /**
   * Ao iniciar: grupos "aguardando resposta" cuja mensagem é só um informe do cliente ("sem movimentação, escritório
   * acompanhando") deixam de pedir resposta, como as novas mensagens já fazem (informational.ts). Recalcula o grupo depois.
   */
  private async reviewInformationalPendings() {
    const { data } = await db.from('groups').select('id, company_id, pending_since').not('pending_since', 'is', null).is('removed_at', null).limit(2000);
    let fixed = 0;
    for (const g of data ?? []) {
      const settings = await getSettings(g.company_id as string);
      if (settings.ignore_acknowledgements === false) continue;
      const { data: msgs } = await db
        .from('messages')
        .select('id, message_type, body')
        .eq('group_id', g.id as string)
        .eq('from_team', false)
        .eq('opens_pending', true)
        .gte('sent_at', g.pending_since as string)
        .limit(200);
      const ids = (msgs ?? []).filter((m) => isInformational(m.message_type as string, m.body as string | null)).map((m) => m.id as string);
      if (!ids.length) continue;
      const { error: upError } = await db.from('messages').update({ opens_pending: false }).in('id', ids);
      if (upError) continue;
      // sem data de corte: não descarta as pendências antigas que continuam valendo
      const { error } = await db.rpc('rebuild_group_state', { p_group_id: g.id as string, p_live_since: '1970-01-01T00:00:00Z' });
      if (error) logger.warn({ err: error.message, groupId: g.id }, 'falha ao recalcular o grupo');
      else fixed++;
    }
    if (fixed) logger.info({ groups: fixed }, 'grupos que aguardavam resposta por mensagem só de informe foram atualizados');
  }

  /**
   * Ao iniciar: mensagens dos últimos 45 dias assinadas com o nome de alguém da equipe ("*Nome:*") que ficaram como de
   * cliente (vieram de um número não cadastrado) passam a ser da equipe, como as novas já fazem. Recalcula os grupos
   * afetados (sem descartar pendências antigas) e marca a pendência da conversa para ser refeita.
   */
  private async reclassifySignedMessages() {
    const since = new Date(Date.now() - 45 * 86_400_000).toISOString();
    const { data, error } = await db
      .from('messages')
      .select('id, group_id, body, groups!messages_group_id_fkey!inner(company_id)')
      .eq('from_team', false)
      .eq('from_me', false)
      .like('body', '*%:*%')
      .gte('sent_at', since)
      .limit(5000);
    if (error || !data?.length) return;
    const byMember = new Map<string, { ids: string[] }>();
    const groups = new Set<string>();
    for (const m of data as unknown as { id: string; group_id: string; body: string | null; groups: { company_id: string } }[]) {
      const member = await findSignedMember(m.groups.company_id, m.body);
      if (!member) continue;
      if (!byMember.has(member.id)) byMember.set(member.id, { ids: [] });
      byMember.get(member.id)!.ids.push(m.id);
      groups.add(m.group_id);
    }
    if (!groups.size) return;
    for (const [memberId, { ids }] of byMember) {
      for (let i = 0; i < ids.length; i += 200) {
        await db.from('messages').update({ from_team: true, team_member_id: memberId }).in('id', ids.slice(i, i + 200));
      }
    }
    for (const groupId of groups) {
      // sem data de corte: não descarta as pendências antigas que continuam valendo
      const { error: e } = await db.rpc('rebuild_group_state', { p_group_id: groupId, p_live_since: '1970-01-01T00:00:00Z' });
      if (e) logger.warn({ err: e.message, groupId }, 'falha ao recalcular o grupo');
    }
    await db.from('groups').update({ followup_updated_at: null }).in('id', [...groups]).then(() => {}, () => {});
    logger.info({ messages: [...byMember.values()].reduce((n, x) => n + x.ids.length, 0), groups: groups.size }, 'mensagens assinadas pela equipe reclassificadas');
  }

  /**
   * Ao iniciar: mensagens de clientes nas conversas privadas dos últimos 2 dias que não pedem resposta ("bom dia", "ok",
   * "vou verificar", 👍) deixam de contar como pendentes no Painel de privadas (0185), como as novas já fazem.
   */
  private async reviewPrivateOpensPending() {
    const since = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const { data, error } = await db
      .from('private_messages')
      .select('id, company_id, message_type, body')
      .eq('from_me', false)
      .eq('opens_pending', true)
      .gte('sent_at', since)
      .limit(5000);
    if (error || !data?.length) return; // sem o script 0185
    const ids: string[] = [];
    for (const m of data as { id: string; company_id: string; message_type: string; body: string | null }[]) {
      const st = await getSettings(m.company_id).catch(() => null);
      if (st && !opensPendingPrivate(m.message_type, m.body, st)) ids.push(m.id);
    }
    for (let i = 0; i < ids.length; i += 200) await db.from('private_messages').update({ opens_pending: false }).in('id', ids.slice(i, i + 200));
    if (ids.length) logger.info({ messages: ids.length }, 'mensagens privadas que não pedem resposta revisadas');
  }

  private followupTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private followupSweepBusy = false;
  /** as colunas da versão das regras e do motivo (0206) existem? Vira false na primeira vez que o banco disser que não. */
  private followupColumns = true;
  /** a tabela da revisão (0206) existe? */
  private followupFeedbackTable = true;
  /** situação da última reavaliação das pendências, informada ao painel no sinal de vida */
  private followupSweep = { lastAt: null as string | null, lastDurationMs: 0, evaluated: 0, remaining: 0, groups: 0, failures: 0 };

  /** Recalcula a pendência do grupo alguns segundos depois da última mensagem (várias seguidas = um cálculo só). */
  private scheduleFollowup(companyId: string, groupId: string) {
    const old = this.followupTimers.get(groupId);
    if (old) clearTimeout(old);
    this.followupTimers.set(
      groupId,
      setTimeout(() => {
        this.followupTimers.delete(groupId);
        void this.refreshFollowup(companyId, groupId).catch((err) => logger.warn({ err, groupId }, 'falha ao calcular a pendência da conversa'));
      }, FOLLOWUP_DEBOUNCE_MS),
    );
  }

  /** Grupos com mensagem mais nova que o último cálculo (cópias sincronizadas, histórico, worker reiniciado). */
  private async sweepFollowups() {
    if (this.followupSweepBusy) return;
    this.followupSweepBusy = true;
    const started = Date.now();
    try {
      const listGroups = () =>
        db
          .from('groups')
          .select(this.followupColumns ? 'id, company_id, last_message_at, followup_updated_at, followup_rules_version' : 'id, company_id, last_message_at, followup_updated_at')
          .is('removed_at', null)
          .not('last_message_at', 'is', null)
          .order('last_message_at', { ascending: false })
          .limit(5000);
      let { data, error } = await listGroups();
      if (error && this.followupColumns && /followup_rules_version/.test(error.message)) {
        this.followupColumns = false; // sem o script 0206: segue como antes, sem a versão das regras
        ({ data, error } = await listGroups());
      }
      if (error) {
        if (!/followup_updated_at/.test(error.message)) logger.warn({ err: error }, 'falha ao listar grupos para a pendência');
        return; // sem o script 0167
      }
      const rows = (data ?? []) as unknown as { id: string; company_id: string; last_message_at: string; followup_updated_at: string | null; followup_rules_version?: number | null }[];
      // pendente de recálculo: nova mensagem depois do último cálculo, ou calculada com uma versão antiga das regras
      const staleAll = rows.filter(
        (g) => !g.followup_updated_at || g.last_message_at > g.followup_updated_at || (this.followupColumns && g.followup_rules_version !== FOLLOWUP_RULES.version),
      );
      const stale = staleAll.slice(0, 300);
      let failures = 0;
      for (const g of stale) {
        await this.refreshFollowup(g.company_id, g.id).catch((err) => {
          failures += 1;
          logger.warn({ err, groupId: g.id }, 'falha ao calcular a pendência da conversa');
        });
      }
      this.followupSweep = {
        lastAt: new Date().toISOString(),
        lastDurationMs: Date.now() - started,
        evaluated: stale.length,
        remaining: Math.max(0, staleAll.length - stale.length),
        groups: rows.length,
        failures,
      };
      if (stale.length) logger.info({ groups: stale.length, restantes: this.followupSweep.remaining, regras: FOLLOWUP_RULES.version }, 'pendência das conversas recalculada');
    } finally {
      this.followupSweepBusy = false;
    }
  }

  /** Para o sinal de vida do worker: versão das regras de pendência e como anda a reavaliação (aparece em Configurações › WhatsApp). */
  followupStatus() {
    return { rules: FOLLOWUP_RULES.version, columns: this.followupColumns, ...this.followupSweep };
  }

  /** Lê as últimas mensagens do grupo (depois do "Não está pendente", se houver) e grava com quem ficou a pendência. */
  private async refreshFollowup(companyId: string, groupId: string) {
    const settings = await getSettings(companyId);
    if (settings.followup_enabled === false) return;
    const { data: group } = await db.from('groups').select('followup_dismissed_at').eq('id', groupId).maybeSingle();
    if (!group) return;
    let query = db
      .from('messages')
      .select('id, from_team, message_type, body, sent_at, sender_name, sender_jid, sender_phone, closes_conversation, ignored_as_last, deleted_at, hidden_at')
      .eq('group_id', groupId)
      // o WhatsApp registra a hora em segundos: mensagens seguidas ("Seguimos então", "Obrigado") empatam. Desempata pela hora em que
      // entraram no banco, que é a ordem em que chegaram (como as funções do banco fazem)
      .order('sent_at', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(FOLLOWUP_MESSAGES);
    if (group.followup_dismissed_at) query = query.gt('sent_at', group.followup_dismissed_at as string);
    // mensagens anteriores à data de corte (Configurações › Pendências da conversa) não entram na conta (0187)
    if (settings.pending_ignore_before) query = query.gte('sent_at', settings.pending_ignore_before);
    const { data: rows, error } = await query;
    if (error) throw error;
    const now = new Date().toISOString();
    // da mais antiga para a mais nova (a consulta traz a mais nova primeiro, para o limite pegar as últimas): quem classifica ordena só pela
    // hora, e no empate de segundo vale a ordem em que chegaram
    const messages = [...(rows ?? [])]
      .reverse()
      .filter((m) => !m.deleted_at && !m.hidden_at && !m.ignored_as_last)
      .map((m) => ({
        id: m.id as string,
        fromTeam: Boolean(m.from_team),
        type: m.message_type as string,
        body: (m.body as string | null) ?? null,
        at: new Date(m.sent_at as string).getTime(),
        sender: (m.sender_name as string | null) ?? null,
        senderKeys: [personKey(m.sender_jid as string | null), personKey(m.sender_phone as string | null)].filter(Boolean),
        // confirmação/agradecimento do cliente não pede resposta (a mesma regra da pendência)
        opensPending:
          Boolean(m.from_team) ||
          !settings.ignore_acknowledgements ||
          !(isAcknowledgement(m.message_type as string, m.body as string | null, settings.ignore_phrases) || isInformational(m.message_type as string, m.body as string | null)),
        closes: Boolean(m.closes_conversation),
      }));
    // conversa entre clientes ("@fulano preciso do extrato" e a resposta do fulano, ou "Boa tarde, Cleber!"): a equipe não foi chamada.
    // Só consulta os participantes quando há marcação (@) ou um nome chamado no começo da mensagem de um cliente
    let considered: FollowupMessage[] = messages;
    if (messages.some((m) => !m.fromTeam && (mentionKeys(m.body).length || addressedName(m.body)))) {
      const [{ data: people }, { data: team }] = await Promise.all([
        db.from('group_participants').select('jid, lid, phone, name').eq('group_id', groupId).is('left_at', null).limit(1000),
        db.from('team_members').select('jid, phone, name').eq('company_id', companyId),
      ]);
      // equipe: o cadastro de atendentes e quem já respondeu como equipe neste grupo
      const teamKeys = [
        ...((team ?? []) as { jid: string | null; phone: string | null }[]).flatMap((t) => [t.jid, t.phone]),
        ...messages.filter((m) => m.fromTeam).flatMap((m) => m.senderKeys ?? []),
      ].filter((k): k is string => Boolean(k));
      if (people?.length) {
        const participants = people as { jid: string | null; lid: string | null; phone: string | null; name: string | null }[];
        const resolve = buildResolver(participants, teamKeys);
        // chamar pelo nome, sem "@": o nome precisa ser de uma única pessoa do grupo que não é da equipe
        const resolveName = buildNameResolver(participants, messages, resolve, ((team ?? []) as { name: string | null }[]).map((t) => t.name));
        considered = markAddressedElsewhere(messages, resolve, { resolveName });
      }
      // o "aguardando resposta" (SLA) segue o mesmo critério: conversa entre clientes não pede resposta da equipe
      const sideTalk = considered.filter((m) => m.elsewhere).map((m) => m.id);
      if (sideTalk.length) {
        const { data: changed } = await db.from('messages').update({ opens_pending: false }).in('id', sideTalk).eq('opens_pending', true).select('id');
        // sem data de corte: não descarta as pendências antigas que continuam valendo
        if (changed?.length) await db.rpc('rebuild_group_state', { p_group_id: groupId, p_live_since: '1970-01-01T00:00:00Z' });
      }
    }
    // marcado à mão e nada novo depois: mantém a marcação
    if (!messages.length && group.followup_dismissed_at) {
      await db.from('groups').update({ followup_updated_at: now }).eq('id', groupId);
      return;
    }
    // reação da equipe (👍) a uma mensagem do cliente conta como resposta quando a empresa deixa ligado (0111)
    let teamReactions: { messageId: string; at: number }[] = [];
    if ((settings as { reaction_answers?: boolean }).reaction_answers !== false && messages.length) {
      const { data: reacts } = await db
        .from('message_reactions')
        .select('message_id, reacted_at, emoji')
        .eq('group_id', groupId)
        .eq('from_team', true)
        .in('message_id', messages.map((m) => m.id));
      teamReactions = ((reacts ?? []) as { message_id: string; reacted_at: string; emoji: string | null }[])
        .filter((r) => r.emoji)
        .map((r) => ({ messageId: r.message_id, at: new Date(r.reacted_at).getTime() }));
    }
    const r = classifyFollowup(considered, {
      teamReactions,
      commitmentVerbs: settings.demand_commitment_verbs ?? DEFAULT_COMMITMENT_VERBS,
      commitmentPhrases: settings.demand_commitment_keywords ?? [],
      requestPhrases: settings.followup_request_phrases,
      deliveryPhrases: settings.followup_delivery_phrases,
      notCourtesy: (settings as { followup_not_courtesy?: string[] | null }).followup_not_courtesy ?? null,
      timeZone: settings.timezone,
      businessEnd: settings.business_end.slice(0, 5),
    });
    // o "aguardando resposta" (SLA) segue o mesmo critério: o cliente que só responde a um pedido da equipe com uma desculpa
    // ou aviso (a bola está com ele) não pede resposta da empresa
    if (r.heldIds?.length) {
      const { data: changed } = await db.from('messages').update({ opens_pending: false }).in('id', r.heldIds).eq('opens_pending', true).select('id');
      // sem data de corte: não descarta as pendências antigas que continuam valendo
      if (changed?.length) await db.rpc('rebuild_group_state', { p_group_id: groupId, p_live_since: '1970-01-01T00:00:00Z' });
    }
    // análise por IA (0210, desligada por padrão): com ela ligada, decide a pendência no lugar das regras; sem certeza, erro, limite
    // do mês ou desligada, vale o resultado das regras acima
    const ai = await aiFollowup({ companyId, groupId, settings, messages: considered, teamReactions, rulesStatus: r.status }).catch((err) => {
      logger.warn({ err, groupId }, 'falha na análise da conversa por IA; vale a pendência por regras');
      return null;
    });
    const f = ai ?? r;
    const base = {
      followup_status: f.status,
      followup_kind: f.kind,
      followup_reason: f.reason,
      followup_excerpt: f.excerpt,
      followup_trigger: f.trigger,
      followup_message_id: f.messageId,
      followup_since: f.since ? new Date(f.since).toISOString() : null,
      followup_due_at: f.dueAt ? new Date(f.dueAt).toISOString() : null,
      followup_actor: f.actor,
      followup_updated_at: now,
    };
    let { error: saveError } = await db
      .from('groups')
      .update(this.followupColumns ? { ...base, followup_why: f.why ?? null, followup_rules_version: FOLLOWUP_RULES.version } : base)
      .eq('id', groupId);
    if (saveError && this.followupColumns && /followup_why|followup_rules_version/.test(saveError.message)) {
      this.followupColumns = false; // sem o script 0206
      ({ error: saveError } = await db.from('groups').update(base).eq('id', groupId));
    }
    if (saveError) throw saveError;
    // mensagens que a regra de resposta curta tratou como cortesia: ficam registradas para a revisão (Configurações › Atendimento)
    if (r.softIds?.length && this.followupFeedbackTable) await this.recordSoftCourtesy(companyId, groupId, r.softIds, considered);
  }

  private async recordSoftCourtesy(companyId: string, groupId: string, ids: string[], messages: FollowupMessage[]) {
    const { data: known, error } = await db.from('followup_feedback').select('message_id').eq('kind', 'soft_courtesy').in('message_id', ids);
    if (error) {
      if (/followup_feedback/.test(error.message)) this.followupFeedbackTable = false; // sem o script 0206
      return;
    }
    const have = new Set((known ?? []).map((k) => k.message_id as string));
    const norm = (t: string) =>
      t
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    const rows = ids
      .filter((id) => !have.has(id))
      .map((id) => messages.find((m) => m.id === id))
      .filter((m): m is FollowupMessage => Boolean(m?.body?.trim()))
      .map((m) => ({ company_id: companyId, group_id: groupId, message_id: m.id, kind: 'soft_courtesy', body: m.body!.trim().slice(0, 200), norm: norm(m.body!) }));
    if (rows.length) await db.from('followup_feedback').insert(rows);
  }

  private copySyncBusy = false;
  /** Copia entre as cópias de um grupo as mensagens que só uma delas recebeu (0166; sem o script, não faz nada). */
  private async syncGroupCopies(hours: number) {
    if (this.copySyncBusy) return;
    this.copySyncBusy = true;
    try {
      const { data, error } = await db.rpc('sync_all_group_copies', { p_hours: hours });
      if (error) {
        if (!/sync_all_group_copies/.test(error.message)) logger.warn({ err: error }, 'falha ao sincronizar as cópias dos grupos');
        return;
      }
      const r = data as { added?: number; groups?: number } | null;
      if (r?.added) logger.info({ added: r.added, groups: r.groups, hours }, 'mensagens copiadas entre cópias do mesmo grupo');
    } finally {
      this.copySyncBusy = false;
    }
  }

  status() {
    return [...this.sessions.values()].map((s) => ({ instanceId: s.instanceId, user: s.sock.user?.id ?? null }));
  }

  /** Envia uma mensagem de texto (notificações de alerta) pelo WhatsApp conectado da própria empresa. */
  async sendText(companyId: string, phone: string, text: string, instanceId?: string | null) {
    // com um número escolhido (resumo diário de pendências, 0221) só ele serve: não troca de número sozinho
    const session = instanceId
      ? [...this.sessions.values()].find((s) => s.instanceId === instanceId && s.companyId === companyId && s.sock.user && !s.stopped)
      : [...this.sessions.values()].find((s) => s.companyId === companyId && s.sock.user && !s.stopped);
    if (!session) {
      throw new Error(instanceId ? 'O número escolhido para o aviso não está conectado.' : 'nenhum WhatsApp da empresa conectado para enviar a notificação');
    }
    // o número como o WhatsApp conhece (ex.: celular sem o 9 em contas antigas)
    let to = `${phone}@s.whatsapp.net`;
    const [found] = (await session.sock.onWhatsApp(phone).catch(() => [])) ?? [];
    if (found && !found.exists) throw new Error('Este número não tem WhatsApp.');
    if (found?.jid) to = jidNormalizedUser(found.jid);
    await session.sock.sendMessage(to, { text });
  }

  /** Automação de atendimento (0144): ligada pelo index.ts; acuse, alerta, aviso, demanda e cobrança. */
  private automation: AutomationService | null = null;

  setAutomation(automation: AutomationService) {
    this.automation = automation;
  }

  /** Disparos em massa (0150): o eco das mensagens enviadas por eles não conta como resposta da equipe. */
  private broadcast: {
    isBotMessage(id: string | null | undefined): boolean;
    handleIncoming(info: { instanceId: string; jid: string; alt: string | null; name: string | null; text: string | null }): Promise<void>;
    handleStatus(waMessageId: string, status: number): Promise<void>;
  } | null = null;

  setBroadcast(broadcast: NonNullable<WhatsAppManager['broadcast']>) {
    this.broadcast = broadcast;
  }

  /** Pesquisa de encerramento (0149): enquete ao cliente depois do fechamento e ações conforme a resposta. */
  private closing: ClosingService | null = null;

  setClosing(closing: ClosingService) {
    this.closing = closing;
  }

  /** Chatbot de atendimento (0240): desligado por padrão; só age quando a empresa liga em Configurações. */
  private chatbot: ChatbotService | null = null;

  setChatbot(chatbot: ChatbotService) {
    this.chatbot = chatbot;
  }

  /** Voto numa enquete da pesquisa de encerramento: decifra e entrega ao serviço. */
  private async handlePollVote(session: Session, msg: WAMessage) {
    const update = msg.message?.pollUpdateMessage;
    const pollId = update?.pollCreationMessageKey?.id;
    if (!this.closing || !update?.vote || !pollId || msg.key.fromMe) return;
    const raw = await loadPollMessage(pollId);
    if (!raw) return;
    const user = session.sock.user as { id?: string; lid?: string } | undefined;
    const key = msg.key as typeof msg.key & { participantAlt?: string };
    const index = decodeVote({
      pollMessage: parsePollMessage(raw),
      pollWaId: pollId,
      vote: update.vote,
      creatorJids: [user?.id, user?.lid],
      voterJids: [msg.key.participant, key.participantAlt, msg.key.remoteJid],
    });
    if (index === null) return;
    await this.closing.handleVote({ pollWaId: pollId, optionIndex: index, voterName: msg.pushName ?? null });
  }

  /** Voto numa enquete do chatbot (0241) numa conversa privada: decifra e entrega ao serviço. */
  private async handlePrivatePollVote(session: Session, msg: WAMessage, jid: string) {
    const update = msg.message?.pollUpdateMessage;
    const pollId = update?.pollCreationMessageKey?.id;
    if (!this.chatbot || !update?.vote || !pollId || msg.key.fromMe) return;
    const raw = await loadChatbotPollMessage(pollId);
    if (!raw) return;
    const user = session.sock.user as { id?: string; lid?: string } | undefined;
    const key = msg.key as typeof msg.key & { remoteJidAlt?: string };
    const index = decodeVote({
      pollMessage: parsePollMessage(raw),
      pollWaId: pollId,
      vote: update.vote,
      creatorJids: [user?.id, user?.lid],
      voterJids: [jid, key.remoteJidAlt, msg.key.participant],
    });
    if (index === null) return;
    await this.chatbot
      .handleVote({ pollWaId: pollId, optionIndex: index, voterName: msg.pushName ?? null })
      .catch((err) => logger.warn({ err }, 'falha ao tratar o voto da enquete do chatbot'));
  }

  /** Conexão ativa de uma instância (a automação não guarda o socket: ele muda a cada reconexão). */
  getSock(instanceId: string): SockLike | undefined {
    const session = this.sessions.get(instanceId);
    return session && !session.stopped ? (session.sock as unknown as SockLike) : undefined;
  }

  /** Envia um texto para um grupo (grupo de alertas fora do expediente, 0139), pelo número que participa dele. */
  async sendToGroup(companyId: string, groupId: string, text: string) {
    const { data: group } = await db
      .from('groups')
      .select('jid, instance_id, removed_at')
      .eq('id', groupId)
      .eq('company_id', companyId)
      .maybeSingle();
    if (!group || group.removed_at) throw new Error('O grupo de alertas não existe mais ou o número saiu dele.');
    const session = this.sessions.get(group.instance_id as string);
    if (!session || !session.sock.user || session.stopped) throw new Error('O WhatsApp do grupo de alertas não está conectado.');
    await session.sock.sendMessage(group.jid as string, { text });
  }

  /** Atende os comandos enviados pelo painel (conectar / desconectar). */
  private polling = false;

  private async poll() {
    // com o ciclo de 1 s, um ciclo lento (envio, banco) não pode se sobrepor ao seguinte
    if (this.polling) return;
    this.polling = true;
    try {
      const rows = (check(
        await db.from('whatsapp_instances').select('id, requested_action, company_id, status'),
        'poll instances',
      ) ?? []) as Pick<InstanceRow, 'id' | 'requested_action' | 'company_id' | 'status'>[];
      const ids = new Set(rows.map((r) => r.id));

      for (const row of rows) {
        // empresa suspensa: encerra a conexão (sem apagar a sessão) e ignora pedidos até ser reativada
        if (!(await isCompanyActive(row.company_id))) {
          if (this.sessions.has(row.id)) await this.stop(row.id);
          if (row.requested_action || row.status !== 'disconnected') {
            await this.updateInstance(row.id, {
              requested_action: null,
              status: 'disconnected',
              qr_code: null,
              last_error: 'Empresa suspensa',
            });
          }
          continue;
        }
        if (row.requested_action === 'connect') {
          await this.updateInstance(row.id, { requested_action: null });
          await this.stop(row.id);
          this.reconnectAttempts.delete(row.id);
          await this.start(row.id);
        } else if (row.requested_action === 'logout') {
          await this.updateInstance(row.id, { requested_action: null });
          await this.logout(row.id);
        } else if (row.requested_action === 'sync_contacts') {
          await this.updateInstance(row.id, { requested_action: null });
          const session = this.sessions.get(row.id);
          if (session?.sock.user) void this.syncContacts(session);
          else await this.updateInstance(row.id, { contacts_sync_status: 'failed' });
        } else if (row.requested_action === 'reimport') {
          // o WhatsApp só envia o histórico no pareamento: desconecta e gera novo QR code
          await this.updateInstance(row.id, {
            requested_action: null,
            history_status: 'idle',
            history_imported: 0,
            history_started_at: null,
            history_finished_at: null,
          });
          await this.logout(row.id);
          this.reconnectAttempts.delete(row.id);
          await this.start(row.id);
        }
      }

      // instância removida no painel
      for (const id of this.sessions.keys()) {
        if (!ids.has(id)) await this.stop(id);
      }

      await this.processOutbox();
    } catch (err) {
      logger.error({ err }, 'erro ao verificar comandos do painel');
    } finally {
      this.polling = false;
    }
  }

  /**
   * Envia as respostas escritas no painel. A mensagem sai pela própria conexão
   * do número (aparelho conectado), por isso aparece também no celular.
   */
  private async processOutbox() {
    await db
      .from('outgoing_messages')
      .update({ status: 'failed', error: 'Não enviada: o WhatsApp ficou desconectado por mais de 10 minutos.' })
      .eq('status', 'pending')
      .lt('created_at', new Date(Date.now() - OUTBOX_EXPIRE_MS).toISOString());

    // um número não espera o outro: cada conexão tem o seu socket e as suas filas, e as reservas das mensagens são atômicas.
    // Antes era um número por vez (cada um com 5 consultas ao banco e os envios), então com vários números a mensagem de um
    // esperava o ciclo dos outros terminar.
    const startedAt = Date.now();
    const ready = [...this.sessions.values()].filter((s) => s.sock.user?.id && !s.stopped);
    const timings = (await Promise.all(ready.map((session) => this.runOutbox(session, ALL_STAGES)))) as OutboxTiming[];
    // ciclo lento: o log mostra qual número e qual etapa demoraram, para achar a causa do atraso no envio
    const total = Date.now() - startedAt;
    if (total > OUTBOX_SLOW_CYCLE_MS) logger.warn({ ms: total, numeros: timings }, 'ciclo de envio do painel lento');
  }

  /** Pede o atendimento das filas de um número (só as etapas pedidas) e espera terminar; um atendimento por vez para cada número. */
  private runOutbox(session: Session, stages: Iterable<OutboxStage>): Promise<unknown> {
    this.wantedStages.add(session.instanceId, stages);
    return this.outboxRunner.run(session.instanceId, async () => {
      const wanted = this.wantedStages.take(session.instanceId);
      const me = session.sock.user?.id;
      if (!wanted.length || !me || session.stopped) return null;
      return this.processSessionOutbox(session, me, wanted);
    });
  }

  /**
   * Aviso imediato: uma mensagem entrou na fila do painel. Atende só a fila que recebeu (sem esperar o ciclo de 1 s). Sem o
   * número da conexão no aviso, atende todos os números.
   */
  private kickOutbox(table: string, instanceId: string | null | undefined, id?: string | null) {
    const stage = STAGE_OF_TABLE[table];
    if (!stage) return;
    if (table === 'private_outgoing' && id && instanceId) {
      const hints = this.privateHints.get(instanceId) ?? [];
      if (!hints.includes(id)) hints.push(id);
      this.privateHints.set(instanceId, hints);
    }
    const targets = instanceId ? [this.sessions.get(instanceId)] : [...this.sessions.values()];
    for (const session of targets) {
      if (!session?.sock.user?.id || session.stopped) continue;
      void this.runOutbox(session, [stage]).catch((err) => logger.warn({ err, instanceId: session.instanceId }, 'falha ao atender a fila do painel'));
    }
  }

  /** Canal do Realtime que acorda o envio na hora; se cair, reabre sozinho (e o ciclo de 1 s cobre o intervalo). */
  private startOutboxRealtime() {
    if (this.outboxChannel) void db.removeChannel(this.outboxChannel);
    const channel = db.channel(`outbox-wake-${Date.now()}`);
    for (const table of Object.keys(STAGE_OF_TABLE)) {
      channel.on('postgres_changes', { event: 'INSERT', schema: 'public', table }, (payload) => {
        const row = payload.new as { id?: string | null; instance_id?: string | null; status?: string | null };
        if (row.status && row.status !== 'pending') return;
        this.kickOutbox(table, row.instance_id, row.id);
      });
    }
    this.outboxChannel = channel;
    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        if (!this.outboxRealtimeOk) logger.info('envio imediato do painel ligado (Realtime)');
        this.outboxRealtimeOk = true;
        this.outboxRealtimeAttempts = 0;
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        if (this.outboxChannel !== channel) return; // já trocado
        this.outboxRealtimeOk = false;
        this.outboxRealtimeAttempts += 1;
        const wait = realtimeRetryMs(this.outboxRealtimeAttempts);
        logger.warn({ status, tentativa: this.outboxRealtimeAttempts, novaTentativaEmMs: wait }, 'envio imediato do painel caiu; o ciclo de 1 s cobre até reabrir');
        this.outboxChannel = null;
        void db.removeChannel(channel);
        setTimeout(() => this.startOutboxRealtime(), wait);
      }
    });
  }

  /**
   * Aviso mais rápido da fila privada: o gatilho do banco (0205) manda cada mensagem nova da fila de envio por Broadcast no
   * canal `private:<empresa>`, sem a checagem de permissão por usuário que deixa o postgres_changes lento. Convive com o
   * postgres_changes (o que chegar primeiro acorda o envio; o segundo não encontra nada). Se o canal não abrir (sem o script
   * 0205 ou sem permissão), tenta de novo devagar e o resto segue como antes.
   */
  private listenPrivateWake(companyId: string) {
    if (this.privateWake.has(companyId)) return;
    const channel = db.channel(`private:${companyId}`, { config: { private: true } });
    this.privateWake.set(companyId, channel);
    channel.on('broadcast', { event: 'chg' }, ({ payload }) => {
      const wake = wakeFromBroadcast(payload);
      if (wake) this.kickOutbox(wake.table, wake.instanceId, wake.id);
    });
    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') {
        if (this.privateWakeFails.get(companyId)) logger.info({ empresa: companyId }, 'aviso rápido da fila privada (Broadcast) ligado');
        this.privateWakeFails.delete(companyId);
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        if (this.privateWake.get(companyId) !== channel) return; // já trocado
        const attempts = (this.privateWakeFails.get(companyId) ?? 0) + 1;
        this.privateWakeFails.set(companyId, attempts);
        const wait = realtimeRetryMs(attempts + 2); // sem o script 0205 a tentativa falha sempre: espera mais
        if (attempts <= 3) logger.warn({ status, empresa: companyId, novaTentativaEmMs: wait }, 'aviso rápido da fila privada (Broadcast) indisponível; segue pelo postgres_changes e pelo ciclo de 1 s');
        this.privateWake.delete(companyId);
        void db.removeChannel(channel);
        setTimeout(() => this.listenPrivateWake(companyId), wait);
      }
    });
  }

  /**
   * Vigia: mensagem do painel parada na fila há mais de 3 s (o aviso imediato falhou, o Realtime está fora ou o número demorou)
   * é atendida na hora, e o atraso vai para o log com a idade da mensagem mais antiga.
   */
  private async outboxWatchdog() {
    const cutoff = new Date(Date.now() - STALE_PENDING_MS).toISOString();
    const tables = Object.keys(STAGE_OF_TABLE);
    const results = await Promise.all(
      tables.map((table) => db.from(table).select('instance_id, created_at').eq('status', 'pending').lt('created_at', cutoff).order('created_at').limit(5)),
    );
    let oldest = 0;
    let stale = 0;
    results.forEach((r, i) => {
      const rows = (r.data ?? []) as { instance_id: string | null; created_at: string }[];
      for (const row of rows) {
        stale += 1;
        oldest = Math.max(oldest, Date.now() - new Date(row.created_at).getTime());
        this.kickOutbox(tables[i], row.instance_id);
      }
    });
    if (stale) logger.warn({ paradas: stale, maisAntigaMs: oldest, realtime: this.outboxRealtimeOk }, 'mensagens do painel esperando na fila: atendidas pela vigia');
  }

  /** Resumo do tempo de espera na fila (do painel até o worker pegar) a cada 5 minutos. */
  private logDelayStats() {
    const r = this.delayStats.flush();
    if (r) logger.info({ ...r, realtime: this.outboxRealtimeOk }, 'espera das mensagens do painel na fila (últimos 5 min)');
  }

  /** As filas de um número (grupos, edições, privadas), as etapas pedidas ao mesmo tempo; devolve o tempo de cada uma (ms). */
  private async processSessionOutbox(session: Session, me: string, stages: OutboxStage[] = ALL_STAGES): Promise<OutboxTiming> {
    const t0 = Date.now();
    const timed = async (stage: OutboxStage, fn: () => Promise<unknown>) => {
      if (!stages.includes(stage)) return 0;
      const started = Date.now();
      try {
        await fn();
      } catch (err) {
        logger.warn({ err, instanceId: session.instanceId, fila: stage }, 'falha ao atender a fila de envio do número');
      }
      return Date.now() - started;
    };
    // as filas são independentes (tabelas e tipos de envio diferentes): atendidas juntas, em vez de uma depois da outra
    const [grupos, acoes, privadas, acoesPrivadas] = await Promise.all([
      timed('groups', async () => {
        const { data } = await db
          .from('outgoing_messages')
          .select('id')
          .eq('instance_id', session.instanceId)
          .eq('status', 'pending')
          .order('created_at')
          .limit(10);
        for (const { id } of (data ?? []) as { id: string }[]) {
          // reserva a mensagem (evita envio duplicado se houver mais de um worker)
          const { data: claimed } = await db
            .from('outgoing_messages')
            .update({ status: 'sending' })
            .eq('id', id)
            .eq('status', 'pending')
            // "*": sem o script 0074 as colunas do áudio não existem
            .select('*')
            .maybeSingle();
          if (claimed) {
            const created = (claimed as { created_at?: string }).created_at;
            if (created) this.delayStats.record(Date.now() - new Date(created).getTime());
            await this.sendOutgoing(session, me, claimed as OutgoingRow);
          }
        }
      }),
      timed('actions', () => this.processMessageActions(session)),
      timed('private', () => this.processPrivateOutbox(session, me)),
      timed('privateActions', () => this.processPrivateActions(session)),
    ]);
    return { instancia: session.instanceId, ms: Date.now() - t0, grupos, acoes, privadas, acoesPrivadas };
  }

  /** Editar / apagar (para todos ou só para o número conectado), pedidos no painel. */
  private async processMessageActions(session: Session) {
    const { data, error } = await db
      .from('message_actions')
      .select('id')
      .eq('instance_id', session.instanceId)
      .eq('status', 'pending')
      .order('created_at')
      .limit(10);
    if (error) return; // sem o script 0066
    for (const { id } of (data ?? []) as { id: string }[]) {
      const { data: row } = await db
        .from('message_actions')
        .update({ status: 'sending' })
        .eq('id', id)
        .eq('status', 'pending')
        .select('id, action, new_body, message_id')
        .maybeSingle();
      if (!row) continue;
      const fail = (msg: string) =>
        db.from('message_actions').update({ status: 'failed', error: msg, done_at: new Date().toISOString() }).eq('id', id);
      try {
        const { data: m } = await db
          .from('messages')
          .select('id, wa_message_id, body, original_body, from_me, sent_at, groups!messages_group_id_fkey!inner(jid)')
          .eq('id', row.message_id)
          .maybeSingle();
        const jid = (m as { groups?: { jid: string } } | null)?.groups?.jid;
        if (!m || !jid || !m.from_me) {
          await fail('Mensagem não encontrada ou não enviada pelo número conectado.');
          continue;
        }
        const key = { remoteJid: jid, id: m.wa_message_id as string, fromMe: true };
        const now = new Date().toISOString();
        if (row.action === 'edit') {
          await session.sock.sendMessage(jid, { text: row.new_body as string, edit: key });
          await db
            .from('messages')
            .update({ body: row.new_body, edited_at: now, original_body: m.original_body ?? m.body })
            .eq('id', m.id);
        } else if (row.action === 'delete_me') {
          // apaga só no número conectado (celular e aparelhos dele); o grupo continua vendo
          await session.sock.chatModify(
            { deleteForMe: { deleteMedia: false, key, timestamp: Math.floor(new Date(m.sent_at as string).getTime() / 1000) } },
            jid,
          );
          await db.from('messages').update({ hidden_at: now }).eq('id', m.id);
        } else {
          await session.sock.sendMessage(jid, { delete: key });
          await db.from('messages').update({ deleted_at: now }).eq('id', m.id);
        }
        await db.from('message_actions').update({ status: 'done', error: null, done_at: now }).eq('id', id);
      } catch (err) {
        logger.warn({ err, id }, 'falha ao editar/apagar mensagem no WhatsApp');
        await fail(err instanceof Error ? err.message : String(err));
      }
    }
  }

  private async sendOutgoing(session: Session, me: string, row: OutgoingRow) {
    const waId = generateMessageIDV2(me);
    try {
      const { data: group } = await db.from('groups').select('jid').eq('id', row.group_id).single();
      if (!group) throw new Error('grupo não encontrado');

      let quoted: WAMessage | undefined;
      if (row.quoted_message_id) {
        const { data: q } = await db
          .from('messages')
          .select('wa_message_id, sender_jid, from_me, body')
          .eq('id', row.quoted_message_id)
          .maybeSingle();
        if (q) {
          quoted = {
            key: { remoteJid: group.jid, id: q.wa_message_id, fromMe: q.from_me, participant: q.sender_jid ?? undefined },
            message: { conversation: q.body ?? '' },
          };
        }
      } else if (row.quoted_private_message_id) {
        // "Responder no grupo" (0105): cita a mensagem da conversa privada
        const { data: q } = await db
          .from('private_messages')
          .select('wa_message_id, from_me, body, private_chats!inner(jid)')
          .eq('id', row.quoted_private_message_id)
          .maybeSingle();
        const chatJid = (q as { private_chats?: { jid: string } } | null)?.private_chats?.jid;
        if (q && chatJid) {
          quoted = {
            key: { remoteJid: chatJid, id: q.wa_message_id as string, fromMe: Boolean(q.from_me), participant: q.from_me ? undefined : chatJid },
            message: { conversation: (q.body as string) ?? '' },
          };
        }
      }
      const contextInfo = row.forwarded ? FORWARDED : undefined;

      // registrado antes do envio: a mensagem volta pelo messages.upsert com o nome de quem respondeu
      session.outbox.set(waId, row.sender_name);
      if (row.closes_conversation) session.closingOutbox.add(waId);
      // o envio como função: se o WhatsApp recusar a mensagem depois (aviso de erro), o worker reenvia com o mesmo id (guarda por 10 minutos)
      const resend = async () => {
        if (row.message_type === 'contact') {
          // contato enviado pelo painel (0182): o cartão (vCard) vem pronto em text_to_send
          const name = (row.media_name || row.text_to_send.match(/^FN:(.*)$/m)?.[1] || 'Contato').trim();
          await session.sock.sendMessage(
            group.jid,
            { contacts: { displayName: name, contacts: [{ displayName: name, vcard: row.text_to_send }] } } as AnyMessageContent,
            { messageId: waId, quoted },
          );
        } else if (row.media_path) {
          // áudio gravado no painel (0074) ou arquivo encaminhado (0105): está no Storage
          const file = await db.storage.from('media').download(row.media_path);
          if (file.error || !file.data) throw new Error('Arquivo não encontrado no Storage.');
          const content = await mediaContent(row.message_type ?? 'audio', Buffer.from(await file.data.arrayBuffer()), row.media_mime ?? 'audio/ogg', {
            caption: row.text_to_send || undefined,
            fileName: row.media_name,
            voice: row.voice || forwardedAsVoice(row.forwarded, row.media_mime),
          });
          await session.sock.sendMessage(group.jid, withMentionList({ ...content, ...(contextInfo ? { contextInfo } : {}) }, row.mentions) as AnyMessageContent, { messageId: waId, quoted });
        } else {
          await session.sock.sendMessage(group.jid, withMentionList({ text: row.text_to_send, ...(contextInfo ? { contextInfo } : {}) }, row.mentions), { messageId: waId, quoted });
        }
      };
      await resend();
      this.resendable.set(waId, { resend, attempts: 0 });
      setTimeout(() => this.resendable.delete(waId), 10 * 60_000);
      const sentNow = new Date().toISOString();
      // avisa a tela já (✓ na hora), sem esperar gravar no banco (canal privado do grupo, 0211): a fila da conversa mostra "Enviada"
      void sendBroadcast({ supabaseUrl: env.supabaseUrl, serviceKey: env.supabaseServiceRoleKey }, `group:${row.group_id}`, groupEarlyPayload({ outgoingId: row.id, groupId: row.group_id, waMessageId: waId, sentAt: sentNow }));
      await db
        .from('outgoing_messages')
        .update({ status: 'sent', wa_message_id: waId, sent_at: sentNow, error: null })
        .eq('id', row.id);
      setTimeout(() => {
        session.outbox.delete(waId);
        session.closingOutbox.delete(waId);
      }, 10 * 60_000);
    } catch (err) {
      session.outbox.delete(waId);
      session.closingOutbox.delete(waId);
      logger.warn({ err, id: row.id }, 'falha ao enviar resposta do painel');
      await db
        .from('outgoing_messages')
        .update({ status: 'failed', error: err instanceof Error ? err.message : String(err) })
        .eq('id', row.id);
    }
  }

  private async heartbeat() {
    for (const s of this.sessions.values()) {
      // recarrega alterações feitas no painel (ex.: monitorar/ignorar grupo) de uma vez, sem esvaziar o cache: a primeira
      // mensagem de cada minuto não precisa ir ao banco buscar o grupo
      const { data: rows } = await db.from('groups').select('*').eq('instance_id', s.instanceId);
      if (rows) {
        s.groupCache.clear();
        for (const g of rows as GroupRow[]) s.groupCache.set(g.jid, g);
      } else s.groupCache.clear();
      if (s.sock.user) {
        await this.updateInstance(s.instanceId, { last_seen_at: new Date().toISOString() }).catch(() => {});
      }
    }
  }

  private async updateInstance(id: string, values: Record<string, unknown>) {
    check(await db.from('whatsapp_instances').update(values).eq('id', id), 'update instance');
  }

  async start(instanceId: string) {
    if (this.sessions.has(instanceId)) return;
    const log = logger.child({ instanceId });
    log.info('iniciando conexão com o WhatsApp');

    const { data: inst } = await db.from('whatsapp_instances').select('company_id').eq('id', instanceId).maybeSingle();
    const companyId = (inst?.company_id as string | undefined) ?? null;
    if (!companyId || !(await isCompanyActive(companyId))) {
      log.warn('empresa suspensa ou conexão sem empresa: não conecta');
      return;
    }
    await this.updateInstance(instanceId, { status: 'connecting', last_error: null });
    const { state, saveCreds } = await usePostgresAuthState(instanceId);
    const creds = state.creds as MonitorCreds;
    const paired = isPaired(creds);
    const failedAttempts = this.reconnectAttempts.get(instanceId) ?? 0;
    // pareamento novo: garante a versão atual do WhatsApp Web (versão velha = conexão recusada)
    await this.refreshVersion(!paired && failedAttempts > 0);
    if (this.sessions.has(instanceId)) return;
    const wantsHistory = (await getSettings(companyId)).history_import_days > 0;
    const profile = chooseProfile({ paired, savedProfile: creds.monitorProfile, wantsHistory, failedAttempts });
    // guardado na sessão: depois do QR, as reconexões usam o mesmo perfil
    if (!paired) creds.monitorProfile = profile;
    const importHistory = wantsHistory && profile === 'desktop';
    const startedAt = Date.now();
    log.info({ version: this.version, profile, paired, failedAttempts }, 'abrindo conexão');

    const sock = makeWASocket({
      version: this.version,
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, baileysLogger) },
      logger: baileysLogger,
      // o histórico completo só é enviado para clientes "Desktop"
      browser: profile === 'desktop' ? Browsers.macOS('Desktop') : Browsers.ubuntu('Chrome'),
      markOnlineOnConnect: false, // mantém as notificações no celular
      syncFullHistory: importHistory,
      // com a importação ligada, aceita também o lote "FULL" (o padrão da biblioteca o ignora)
      ...(importHistory ? { shouldSyncHistoryMessage: () => true } : {}),
      generateHighQualityLinkPreview: false,
      // abrir os votos das enquetes da pesquisa de encerramento (0149) exige a mensagem original
      getMessage: async (key) => {
        if (!key.id) return undefined;
        const raw = await loadPollMessage(key.id).catch(() => null);
        return raw ? ((parsePollMessage(raw) as WAMessage['message']) ?? undefined) : undefined;
      },
    });

    const session: Session = {
      instanceId,
      companyId,
      sock,
      qrAttempts: 0,
      stopped: false,
      queue: Promise.resolve(),
      groupCache: new Map(),
      groupsReady: Promise.resolve(),
      markGroupsReady: () => {},
      history: null,
      outbox: new Map(),
      closingOutbox: new Set(),
      lidPhones: new Map(),
      lidNames: new Map(),
      avatars: null as unknown as AvatarQueue,
    };
    session.avatars = new AvatarQueue(companyId, () => (session.stopped ? null : session.sock));
    session.groupsReady = new Promise((resolve) => (session.markGroupsReady = resolve));
    this.sessions.set(instanceId, session);
    this.listenPrivateWake(companyId);

    sock.ev.on('creds.update', () => {
      saveCreds().catch((err) => log.error({ err }, 'falha ao salvar credenciais'));
    });

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;
      try {
        if (qr) {
          session.qrAttempts += 1;
          if (session.qrAttempts > MAX_QR_ATTEMPTS) {
            log.info('QR code expirou sem leitura');
            await this.stop(instanceId);
            await this.updateInstance(instanceId, {
              status: 'disconnected',
              qr_code: null,
              last_error: 'QR code expirou. Clique em "Conectar" para gerar um novo.',
            });
            return;
          }
          await this.updateInstance(instanceId, { status: 'qr', qr_code: qr, qr_updated_at: new Date().toISOString() });
        }

        if (connection === 'open') {
          this.reconnectAttempts.delete(instanceId);
          const me = sock.user;
          log.info({ user: me?.id }, 'WhatsApp conectado');
          await this.updateInstance(instanceId, {
            status: 'connected',
            qr_code: null,
            phone: phoneFromJid(jidNormalizedUser(me?.id)),
            push_name: me?.name ?? null,
            connected_at: new Date().toISOString(),
            last_seen_at: new Date().toISOString(),
            last_error: null,
          });
          await resolveDisconnectAlerts(instanceId);
          await this.syncGroups(session);
          session.markGroupsReady();
          // fotos dos contatos e das conversas privadas (depois das dos grupos, na mesma fila)
          void this.queueContactPhotos(session).catch((err) => log.warn({ err }, 'fotos dos contatos'));
        }

        if (connection === 'close') {
          if (session.stopped) return;
          this.sessions.delete(instanceId);
          const code = (lastDisconnect?.error as Boom | undefined)?.output?.statusCode;
          const reason = lastDisconnect?.error?.message ?? 'desconhecido';
          log.warn({ code, reason }, 'conexão encerrada');

          if (code === DisconnectReason.loggedOut || code === DisconnectReason.forbidden) {
            await clearAuthState(instanceId);
            await this.updateInstance(instanceId, {
              status: 'disconnected',
              qr_code: null,
              last_error: 'Sessão encerrada no celular. Conecte novamente lendo o QR code.',
            });
            return;
          }
          if (code === DisconnectReason.connectionReplaced) {
            await this.updateInstance(instanceId, {
              status: 'disconnected',
              last_error: 'Sessão aberta em outro local. Clique em "Conectar" para retomar.',
            });
            return;
          }

          const openSeconds = Math.round((Date.now() - startedAt) / 1000);
          const diagnostic = `versão ${this.whatsappVersion()}, perfil ${profile === 'desktop' ? 'Desktop' : 'Chrome'}, fechou após ${openSeconds}s${session.qrAttempts ? `, ${session.qrAttempts} QR gerado(s)` : ', sem QR'}`;
          log.warn({ code, reason, diagnostic }, 'detalhes da conexão encerrada');

          // QR lido: o WhatsApp pede para reiniciar a conexão com a sessão nova. Não é falha.
          if (code === DisconnectReason.restartRequired) {
            this.reconnectAttempts.delete(instanceId);
            log.info('pareamento concluído; reiniciando a conexão');
            setTimeout(() => void this.start(instanceId).catch((err) => log.error({ err }, 'falha ao reconectar')), 0);
            return;
          }

          // reconexão com backoff exponencial
          const attempt = (this.reconnectAttempts.get(instanceId) ?? 0) + 1;
          this.reconnectAttempts.set(instanceId, attempt);

          // só descarta a sessão se ela ainda não foi pareada (nunca apaga uma sessão já lida no QR)
          if (!isPaired(state.creds)) {
            // ainda não pareado: recomeça com credenciais novas (um pareamento pela metade é recusado de novo)
            await clearAuthState(instanceId);
            // o WhatsApp recusa repetidamente: para e explica
            if (attempt >= 5) {
              this.reconnectAttempts.delete(instanceId);
              await this.updateInstance(instanceId, {
                status: 'disconnected',
                qr_code: null,
                last_error:
                  `O WhatsApp encerrou a conexão ${attempt} vezes antes do QR code (código ${code ?? '?'}: ${reason}). ` +
                  'Causas comuns: outra cópia do worker usando a mesma conexão (mais de 1 réplica no Railway ou o worker ' +
                  'rodando também no seu computador) ou bloqueio temporário após muitas tentativas. Deixe só um worker ' +
                  'ligado, aguarde 10 a 15 minutos e clique em "Conectar". ' +
                  `Diagnóstico da última tentativa: ${diagnostic}.`,
              });
              return;
            }
          }
          const delay = Math.min(60_000, 2_000 * 2 ** (attempt - 1));
          await this.updateInstance(instanceId, {
            status: 'connecting',
            last_error: `Reconectando, tentativa ${attempt} (código ${code ?? '?'}: ${reason})`,
          });
          setTimeout(() => void this.start(instanceId).catch((err) => log.error({ err }, 'falha ao reconectar')), delay);
        }
      } catch (err) {
        log.error({ err }, 'erro ao tratar atualização de conexão');
      }
    });

    sock.ev.on('messages.upsert', ({ messages, type }) => {
      const receivedAt = Date.now();
      // "notify" = mensagens novas; "append" = enviadas por outro aparelho / sincronização recente
      if (type !== 'notify' && type !== 'append') return;
      for (const msg of messages) {
        // mensagem de grupo que o aparelho não conseguiu abrir (chave do grupo / sessão): a biblioteca pede o
        // reenvio sozinha; aqui só registra, para o diagnóstico mostrar e o log explicar (0165)
        if (!msg.message && msg.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT && msg.key.remoteJid && isJidGroup(msg.key.remoteJid)) {
          const groupJid = msg.key.remoteJid;
          session.queue = session.queue
            .then(() => this.noteUndecrypted(session, groupJid, msg.key.id ?? null, 1, msg.messageStubParameters?.[0] ?? null))
            .catch((err) => log.warn({ err, id: msg.key.id }, 'falha ao registrar mensagem não decifrada'));
          continue;
        }
        session.queue = session.queue
          .then(() => this.handleMessage(session, msg, type, receivedAt))
          .catch((err) => log.error({ err, id: msg.key.id }, 'falha ao processar mensagem'));
      }
    });

    // histórico enviado pelo WhatsApp após o pareamento
    sock.ev.on('messaging-history.set', ({ messages, contacts, syncType }) => {
      if (contacts?.length) void saveContacts(instanceId, session.companyId, contacts).catch((err) => log.warn({ err }, 'contatos'));
      // resposta ao pedido da recuperação de mensagens antigas (0161): vazia também conta (o celular não tem mais nada)
      if (syncType === proto.HistorySync.HistorySyncType.ON_DEMAND) session.recovery?.deliver(messages);
      if (!messages.length) return;
      // resposta ao pedido de mensagens sem remetente (0081): só completa quem enviou
      if (syncType === proto.HistorySync.HistorySyncType.ON_DEMAND) {
        void this.fillSendersFromHistory(session, messages).catch((err) => log.warn({ err }, 'falha ao completar remetentes'));
        return;
      }
      this.enqueueHistory(session, messages);
    });

    sock.ev.on('groups.upsert', (groups) => {
      for (const g of groups) void this.upsertGroup(session, g).catch((err) => log.error({ err }, 'groups.upsert'));
    });

    sock.ev.on('groups.update', (updates) => {
      for (const u of updates) {
        if (!u.id) continue;
        const values: Record<string, unknown> = {};
        if (u.subject) values.name = u.subject;
        if (u.desc !== undefined) values.description = u.desc;
        if (Object.keys(values).length === 0) continue;
        void db
          .from('groups')
          .update(values)
          .eq('instance_id', instanceId)
          .eq('jid', u.id)
          .then(() => session.groupCache.delete(u.id!));
      }
    });

    sock.ev.on('group-participants.update', (update) => {
      const { id, participants, action, author } = update;
      void this.recordParticipantEvent(session, id, update).catch((err) => log.warn({ err }, 'group event'));
      const includesMe = participants.some((p) => this.isMe(session, p));
      if (action === 'remove' && includesMe) {
        // o número conectado saiu ou foi removido do grupo
        const reason = this.isMe(session, author) ? 'left' : 'removed';
        void this.markRemoved(session, id, reason).catch((err) => log.error({ err }, 'group removed'));
        return;
      }
      void sock
        .groupMetadata(id)
        .then((meta) => this.upsertGroup(session, meta))
        .catch(() => {});
    });

    // o celular conectado leu a conversa do grupo ("read-self"): o que chegou até ali foi visto,
    // inclusive imagens e arquivos (painel: "Imagens e arquivos sem visualização")
    sock.ws.on('CB:receipt', (node: BinaryNode) => {
      const ids = selfReadIds(node);
      if (!ids) return;
      const at = Number(node.attrs.t) > 0 ? new Date(Number(node.attrs.t) * 1000).toISOString() : new Date().toISOString();
      void db
        .rpc('mark_group_seen', { p_instance_id: instanceId, p_group_jid: node.attrs.from, p_wa_ids: ids, p_at: at })
        .then(({ error }) => error && log.warn({ err: error.message }, 'falha ao marcar leitura'));
    });

    // tiques das mensagens do número conectado: status geral (✓ / ✓✓ / lida) ...
    sock.ev.on('messages.update', (updates) => {
      for (const { key, update } of updates) {
        // mensagem editada ou apagada para todos, por qualquer pessoa (cliente, equipe ou o próprio número): atualiza o texto
        const change = changeFromUpdate(key, update);
        if (change && key.remoteJid) {
          const chatJid = key.remoteJid;
          session.queue = session.queue
            .then(() =>
              isJidGroup(chatJid)
                ? this.applyMessageChange(session, chatJid, change)
                : isPrivateJid(chatJid)
                  ? this.applyPrivateChange(session, jidNormalizedUser(chatJid), change)
                  : undefined,
            )
            .catch((err) => log.error({ err, id: key.id }, 'falha ao aplicar a edição/exclusão da mensagem'));
          continue;
        }
        if (!key.fromMe || !key.id || !key.remoteJid || typeof update.status !== 'number') continue;
        // entregue / lida: o relatório dos disparos (só mexe em mensagens que um disparo enviou)
        if (this.broadcast && update.status >= 3) void this.broadcast.handleStatus(key.id, update.status);
        if (isPrivateJid(key.remoteJid)) {
          // recusa do WhatsApp (status 0): reenvia ou marca como não entregue; os demais avisos viram tique
          const handled =
            update.status === ERROR_STATUS
              ? this.handlePrivateSendError(session, key.id, ackErrorCode(update))
              : this.savePrivateStatus(session, key.id, update.status);
          void handled.catch((err) => log.warn({ err }, 'status da mensagem privada'));
          continue;
        }
        if (!isJidGroup(key.remoteJid)) continue;
        // recusa do WhatsApp (status 0): reenvia ou marca como não entregue e avisa quem escreveu; os demais avisos viram tique
        const handledGroup =
          update.status === ERROR_STATUS
            ? this.handleGroupSendError(session, key.remoteJid, key.id, ackErrorCode(update))
            : this.saveWaStatus(session, key.remoteJid, key.id, update.status);
        void handledGroup.catch((err) => log.warn({ err }, 'falha ao gravar o status da mensagem'));
      }
    });
    // ... e quem recebeu / leu, pessoa a pessoa
    sock.ev.on('message-receipt.update', (list) => {
      for (const { key, receipt } of list) {
        if (!key.fromMe || !key.id || !key.remoteJid || !isJidGroup(key.remoteJid) || !receipt.userJid) continue;
        void this.saveReceipt(session, key.remoteJid, key.id, receipt).catch((err) =>
          log.warn({ err }, 'falha ao gravar a confirmação de leitura'),
        );
      }
    });

    // conversa do grupo apagada no celular
    // foto de perfil (contato ou grupo) mudou: busca de novo
    // contatos do celular (conversas privadas, 0069)
    sock.ev.on('contacts.upsert', (contacts) => {
      void saveContacts(instanceId, session.companyId, contacts).catch((err) => log.warn({ err }, 'contatos'));
    });
    sock.ev.on('contacts.update', (updates) => {
      void saveContacts(instanceId, session.companyId, updates).catch((err) => log.warn({ err }, 'contatos'));
    });
    sock.ev.on('contacts.update', (updates) => {
      const changed = updates.filter((u) => u.id && 'imgUrl' in u).map((u) => u.id!);
      if (changed.length) session.avatars.add(changed, true);
    });

    sock.ev.on('chats.delete', (ids) => {
      for (const jid of ids) {
        if (!isJidGroup(jid)) continue;
        void this.markRemoved(session, jid, 'chat_deleted').catch((err) => log.error({ err }, 'chat deleted'));
      }
    });
  }

  async stop(instanceId: string) {
    const session = this.sessions.get(instanceId);
    if (!session) return;
    session.stopped = true;
    session.avatars.stop();
    this.sessions.delete(instanceId);
    try {
      session.sock.end(undefined);
    } catch {
      /* ignore */
    }
  }

  async logout(instanceId: string) {
    const session = this.sessions.get(instanceId);
    if (session) {
      session.stopped = true;
      session.avatars.stop();
      try {
        await session.sock.logout();
      } catch {
        /* ignore */
      }
      this.sessions.delete(instanceId);
    }
    await clearAuthState(instanceId);
    await this.updateInstance(instanceId, {
      status: 'disconnected',
      qr_code: null,
      connected_at: null, // desconexão manual não gera alerta
      last_error: null,
    });
  }

  /** O participante/autor é o próprio número conectado? */
  private isMe(session: Session, who: string | { id?: string; lid?: string; phoneNumber?: string } | null | undefined) {
    const me = session.sock.user;
    if (!me || !who) return false;
    const mine = new Set([me.id, me.lid].filter(Boolean).map((j) => jidNormalizedUser(j!)));
    const ids = typeof who === 'string' ? [who] : [who.id, who.lid, who.phoneNumber];
    return ids.some((j) => j && mine.has(jidNormalizedUser(j)));
  }

  /** Move o grupo para "Excluídos" (o histórico é mantido). */
  /** Grava a entrada/saída de participante para a conversa do painel (0225). */
  private async recordParticipantEvent(
    session: Session,
    jid: string,
    update: { participants: GroupParticipant[]; action: string; author?: string; authorPn?: string },
  ) {
    if (update.action !== 'add' && update.action !== 'remove') return;
    const { data: group } = await db
      .from('groups')
      .select('id, company_id')
      .eq('instance_id', session.instanceId)
      .eq('jid', jid)
      .maybeSingle();
    if (!group) return;
    const { data: known } = await db.from('group_participants').select('jid, lid, phone, name').eq('group_id', group.id);
    const draft = buildParticipantEvent({
      action: update.action,
      participants: update.participants,
      author: update.author,
      authorPn: update.authorPn,
      known: (known ?? []) as KnownMember[],
      isMe: (who) => Boolean(who) && this.isMe(session, who as string),
    });
    if (!draft) return;
    check(
      await db.from('group_events').insert({ company_id: group.company_id, group_id: group.id, ...draft }),
      'insert group_event',
    );
  }

  private async markRemoved(session: Session, jid: string, reason: string) {
    const { data: group } = await db
      .from('groups')
      .select('id, name, removed_at')
      .eq('instance_id', session.instanceId)
      .eq('jid', jid)
      .maybeSingle();
    session.groupCache.delete(jid);
    if (!group || group.removed_at) return;
    check(await db.rpc('mark_group_removed', { p_group_id: group.id, p_reason: reason }), 'mark_group_removed');
    logger.info({ instanceId: session.instanceId, group: group.name, reason }, 'grupo excluído do WhatsApp');
  }

  private async syncGroups(session: Session) {
    try {
      const groups = await session.sock.groupFetchAllParticipating();
      for (const meta of Object.values(groups)) {
        await this.upsertGroup(session, meta);
      }

      // grupos dos quais o número saiu enquanto o worker estava desligado
      const active = (check(
        await db.from('groups').select('jid').eq('instance_id', session.instanceId).is('removed_at', null),
        'active groups',
      ) ?? []) as { jid: string }[];
      for (const { jid } of active) {
        if (!groups[jid]) await this.markRemoved(session, jid, 'not_participant');
      }
      logger.info({ instanceId: session.instanceId, total: Object.keys(groups).length }, 'grupos sincronizados');
      // mensagens sem remetente: pede ao celular o reenvio delas, com quem enviou (0081)
      setTimeout(() => void this.recoverUnknownSenders(session), 90_000);
      // membros atualizados (telefone e LID de cada um): cruza com o cadastro de atendentes e marca
      // como da equipe as mensagens antigas que eram deles (0076), sem segurar a conexão
      void recalcSenders(session.companyId)
        .then(({ data, error }) =>
          error ? logger.warn({ err: error.message }, 'não foi possível revisar as mensagens') : logger.info({ recalc: data }, 'mensagens revisadas: cliente × equipe'),
        );
    } catch (err) {
      logger.error({ err }, 'falha ao sincronizar grupos');
    }
  }

  private async upsertGroup(session: Session, meta: Partial<GroupMetadata> & { id: string }): Promise<GroupRow> {
    const settings = await getSettings(session.companyId);
    const existing = (
      await db.from('groups').select('*').eq('instance_id', session.instanceId).eq('jid', meta.id).maybeSingle()
    ).data as GroupRow | null;

    const values = {
      name: meta.subject || existing?.name || 'Grupo sem nome',
      description: meta.desc ?? null,
      participants_count: meta.participants?.length ?? meta.size ?? 0,
      // o número está no grupo de novo: sai da aba "Excluídos"
      removed_at: null,
      removed_reason: null,
    };

    let row: GroupRow;
    if (existing) {
      row = check(
        await db.from('groups').update(values).eq('id', existing.id).select('*').single(),
        'update group',
      ) as GroupRow;
    } else {
      row = check(
        await db
          .from('groups')
          .insert({
            ...values,
            instance_id: session.instanceId,
            jid: meta.id,
            monitored: settings.auto_monitor_new_groups,
          })
          .select('*')
          .single(),
        'insert group',
      ) as GroupRow;
    }
    session.groupCache.set(meta.id, row);
    // imagem do grupo e fotos dos participantes (fila, sem atrasar a sincronização)
    session.avatars.add([meta.id, ...(meta.participants ?? []).map((p) => p.id)]);
    if (meta.participants?.length) {
      await this.syncParticipants(row.id, meta.participants).catch((err) =>
        logger.warn({ err, group: row.name }, 'falha ao gravar os membros do grupo'),
      );
    }
    return row;
  }

  /**
   * Membros do grupo (tela do grupo): grava quem está no grupo agora, com telefone, nome (quando o
   * WhatsApp informa) e se é admin; quem saiu fica com left_at e volta a ativo se entrar de novo.
   */
  private async syncParticipants(groupId: string, participants: GroupParticipant[]) {
    const { data: existing } = await db.from('group_participants').select('jid, name').eq('group_id', groupId);
    const names = new Map((existing ?? []).map((r) => [r.jid as string, r.name as string | null]));
    const now = new Date().toISOString();
    const rows = participants.map((p) => ({
      group_id: groupId,
      jid: p.id,
      lid: p.lid ?? (p.id.endsWith('@lid') ? p.id : null),
      phone: phoneFromJid(p.phoneNumber) ?? phoneFromJid(p.id),
      // o nome só vem às vezes: não apaga um nome já conhecido
      name: p.name || p.notify || names.get(p.id) || null,
      role: p.admin === 'superadmin' || p.isSuperAdmin ? 'superadmin' : p.admin === 'admin' || p.isAdmin ? 'admin' : 'member',
      left_at: null,
      updated_at: now,
    }));
    check(await db.from('group_participants').upsert(rows, { onConflict: 'group_id,jid' }), 'upsert participants');
    const current = new Set(rows.map((r) => r.jid));
    const gone = [...names.keys()].filter((jid) => !current.has(jid));
    if (gone.length) {
      await db.from('group_participants').update({ left_at: now }).eq('group_id', groupId).in('jid', gone).is('left_at', null);
    }
  }

  private async getGroup(session: Session, jid: string): Promise<GroupRow> {
    const cached = session.groupCache.get(jid);
    if (cached) return cached;
    const row = (
      await db.from('groups').select('*').eq('instance_id', session.instanceId).eq('jid', jid).maybeSingle()
    ).data as GroupRow | null;
    if (row) {
      session.groupCache.set(jid, row);
      return row;
    }
    let meta: Partial<GroupMetadata> & { id: string } = { id: jid };
    try {
      meta = await session.sock.groupMetadata(jid);
    } catch {
      /* grupo sem acesso aos metadados */
    }
    return this.upsertGroup(session, meta);
  }

  private async handleMessage(session: Session, msg: WAMessage, upsertType?: string, receivedAt = Date.now()) {
    const startedAt = Date.now();
    const jid = msg.key.remoteJid;
    if (!jid || !msg.message) return;
    // chegou o reenvio de uma mensagem que antes não pôde ser aberta: tira da conta (0165)
    if (msg.key.id && session.undecrypted?.has(msg.key.id)) {
      await this.noteUndecrypted(session, session.undecrypted.get(msg.key.id)!, msg.key.id, -1, null).catch(() => {});
    }
    // mensagem enviada pela própria automação (acuse, aviso, cobrança): não entra como resposta da equipe
    if (this.automation?.isBotMessage(msg.key.id) || this.closing?.isBotMessage(msg.key.id) || this.broadcast?.isBotMessage(msg.key.id)) return;
    if (msg.message.pollUpdateMessage) {
      if (isJidGroup(jid)) await this.handlePollVote(session, msg);
      else if (isPrivateJid(jid)) await this.handlePrivatePollVote(session, msg, jid);
      return;
    }
    if (!isJidGroup(jid)) {
      if (isPrivateJid(jid)) {
        // "SAIR" em resposta a um disparo: a pessoa entra na lista de quem não recebe (0151)
        // e qualquer resposta a um disparo recente entra no relatório
        if (this.broadcast && !msg.key.fromMe) {
          const content = extractContent(msg.message);
          if (content) {
            void this.broadcast
              .handleIncoming({
                instanceId: session.instanceId,
                jid,
                alt: (msg.key as { remoteJidAlt?: string }).remoteJidAlt ?? null,
                name: msg.pushName ?? null,
                text: content.type === 'text' ? content.body : null,
              })
              .catch((err) => logger.warn({ err }, 'falha ao conferir resposta ou pedido de saída dos disparos'));
          }
        }
        await this.handlePrivateMessage(session, msg, false);
      }
      return;
    }
    const reaction = reactionOf(msg.message);
    if (reaction) return this.handleReaction(session, msg, reaction);
    const change = messageChangeOf(msg.message);
    if (change) return this.applyMessageChange(session, jid, change);
    const content = extractContent(msg.message);
    if (!content) return;

    let group = await this.getGroup(session, jid);
    if (group.removed_at) {
      // chegou mensagem: o número voltou a participar do grupo
      group = check(
        await db.from('groups').update({ removed_at: null, removed_reason: null }).eq('id', group.id).select('*').single(),
        'restore group',
      ) as GroupRow;
      session.groupCache.set(jid, group);
    }
    // grupo sem monitoramento: a mensagem é guardada (histórico, para não perder o que chegou enquanto estava
    // desligado), mas nada é acionado: sem pendência, alerta, demanda, resposta automática nem pesquisa (0157)
    let tracked = true;
    if (!group.monitored) {
      // o painel pode ter mudado a configuração; confere no banco antes de tratar como desligado
      session.groupCache.delete(jid);
      const fresh = await this.getGroup(session, jid);
      group = fresh;
      tracked = fresh.monitored;
    }

    const d = await this.describeMessage(session, msg, content);
    const { fromMe, participant, member, fromTeam, senderPhone, senderName, opensPending, ignoredAsLast, closes } = d;
    const ts = d.sentAtSeconds;

    const result = check(
      await db.rpc('ingest_message', {
        p_group_id: group.id,
        p_wa_message_id: msg.key.id!,
        p_sender_jid: participant,
        p_sender_phone: senderPhone,
        p_sender_name: senderName,
        p_from_me: fromMe,
        p_from_team: fromTeam,
        p_team_member_id: member?.id ?? null,
        p_message_type: content.type,
        p_body: content.body,
        p_sent_at: new Date(ts * 1000).toISOString(),
        p_opens_pending: opensPending,
        p_ignored_as_last: ignoredAsLast,
        p_closes: closes,
      }),
      'ingest_message',
    ) as { inserted: boolean; message_id?: string; stale?: boolean; ignored?: boolean; untracked?: boolean };
    // o banco também diz se o grupo estava desligado (fonte final: a linha travada no momento da gravação)
    tracked = tracked && !result.untracked;
    // mensagem interativa (Pix, botões...): guarda o conteúdo bruto e completa o texto de uma já gravada sem ele
    if (msg.key.id) {
      await syncTemplateMessage('messages', { group_id: group.id, wa_message_id: msg.key.id }, msg.message, content, Boolean(result.inserted)).catch(
        (err) => logger.warn({ err }, 'falha ao guardar o conteúdo da mensagem interativa'),
      );
    }
    // quanto a mensagem demorou do envio no WhatsApp até ficar gravada (só as ao vivo): acima de 5 s vai para o log, com a
    // espera na fila da conexão e o que fez a gravação demorar
    if (result.inserted && upsertType === 'notify') {
      const late = Date.now() - ts * 1000;
      if (late > 5000) {
        logger.warn(
          { group: jid, id: msg.key.id, atrasoSeg: Math.round(late / 1000), filaMs: startedAt - receivedAt, gravacaoMs: Date.now() - startedAt },
          'mensagem gravada com atraso',
        );
      }
    }
    // pendência da conversa (empresa ou cliente), por regras (0167)
    if (result.inserted) this.scheduleFollowup(session.companyId, group.id);
    // mensagem nova depois de muito tempo sem nada guardado: pede ao celular o que ficou no meio (0165)
    if (result.inserted && !result.stale && upsertType === 'notify') {
      void this.maybeFillGap(session, group.id, group.company_id, msg.key.id!, ts * 1000).catch((err) =>
        logger.warn({ err, group: jid }, 'falha ao pedir o intervalo sem mensagens'),
      );
    }

    // imagem/áudio: guarda o arquivo para abrir no painel (em segundo plano, não atrasa a mensagem);
    // grupo desligado guarda só o texto, sem ocupar o armazenamento com arquivos
    if (result.inserted && result.message_id && tracked) {
      void storeMessageMedia({
        sock: session.sock,
        msg,
        companyId: session.companyId,
        groupId: group.id,
        messageId: result.message_id,
        type: content.type,
        // documento de cliente chegando agora (não o histórico importado): pode ser analisado (0226)
        analysis:
          !fromTeam && !result.stale && upsertType === 'notify'
            ? { groupName: group.name, senderName: senderName ?? null, caption: content.body ?? null }
            : undefined,
      }).catch((err) => logger.warn({ err }, 'falha ao guardar o arquivo da mensagem'));
    }

    // avisos (regras de alerta) e demandas (comandos, prazos, classificação por IA) podem demorar
    // (WhatsApp, e-mail, IA): vão para a fila própria da conexão, sem atrasar a próxima mensagem
    const messageId = result.message_id;
    if (tracked && result.inserted && !result.stale && messageId) {
      session.sideQueue = (session.sideQueue ?? Promise.resolve())
        .then(async () => {
          if (!fromTeam && !result.ignored) {
            await onClientMessage(session.companyId, { id: group.id, name: group.name }, { id: messageId, body: content.body, senderName });
          }
          await processDemandSignals({
            companyId: session.companyId,
            groupId: group.id,
            groupName: group.name,
            messageId,
            quotedWaId: quotedMessageId(msg.message),
            body: content.body,
            messageType: content.type,
            fromTeam,
            senderName,
            teamMemberId: member?.id ?? null,
            opensPending,
          });
        })
        .catch((err) => logger.error({ err, id: messageId }, 'falha nos avisos/demandas da mensagem'));
    }

    // automação de atendimento (0144): na fila da conexão, na ordem das mensagens e sem atrasar a próxima
    if (tracked && this.automation && result.inserted && !result.stale && messageId && (fromTeam || !result.ignored)) {
      const automation = this.automation;
      session.sideQueue = (session.sideQueue ?? Promise.resolve())
        .then(() =>
          automation.handleMessage({
            companyId: session.companyId,
            instanceId: session.instanceId,
            group: { id: group.id, jid: group.jid, name: group.name },
            waMessageId: msg.key.id!,
            messageId,
            fromTeam,
            senderName,
            text: messagePreview(content.type, content.body),
            sentAt: new Date(ts * 1000),
            opensPending,
            isNotify: upsertType === 'notify',
            quoted: msg,
          }),
        )
        .catch((err) => logger.error({ err, id: messageId }, 'falha na automação de atendimento'));
    }

    // pesquisa de encerramento (0149): agenda após o fechamento, cancela se o cliente voltar e lê a resposta digitada
    if (tracked && this.closing && result.inserted && !result.stale && (fromTeam || !result.ignored)) {
      const closing = this.closing;
      session.sideQueue = (session.sideQueue ?? Promise.resolve())
        .then(() =>
          closing.handleMessage({
            companyId: session.companyId,
            instanceId: session.instanceId,
            group: { id: group.id, jid: group.jid, name: group.name },
            fromTeam,
            closes: Boolean(closes),
            senderName,
            text: content.body ?? '',
            sentAt: new Date(ts * 1000),
            isNotify: upsertType === 'notify',
          }),
        )
        .catch((err) => logger.error({ err, id: msg.key.id }, 'falha na pesquisa de encerramento'));
    }

    // resposta citando uma mensagem gravada sem remetente: a citação diz quem a escreveu (0080)
    void this.identifyByQuote(session, group.id, msg).catch((err) => logger.warn({ err }, 'falha ao identificar pela citação'));
    // citação para a conversa mostrar como no WhatsApp (0090)
    if (result.inserted && result.message_id) void this.saveQuote(result.message_id, msg);
    // contato compartilhado: guarda o telefone para o painel iniciar a conversa (0137)
    if (result.inserted && result.message_id && content.type === 'contact') void this.saveContactCards('messages', result.message_id, msg);
  }

  /** Guarda os contatos (nome e telefone) de um cartão de contato recebido (0137; sem o script, falha calada). */
  private async saveContactCards(table: 'messages' | 'private_messages', id: string, msg: WAMessage) {
    const cards = contactCardsOf(msg.message);
    if (!cards.length) return;
    await db.from(table).update({ contact_cards: cards }).eq('id', id);
  }

  /** Guarda a mensagem citada pela resposta (0090; sem o script, a gravação falha calada). */
  private async saveQuote(messageId: string, msg: WAMessage) {
    // encaminhada (0105; sem o script, a gravação falha calada)
    if (isForwarded(msg.message)) await db.from('messages').update({ forwarded: true }).eq('id', messageId);
    const q = quoteOf(msg.message);
    if (!q) return;
    await db
      .from('messages')
      .update({
        quoted_wa_id: q.id,
        quoted_sender_jid: q.participant ? jidNormalizedUser(q.participant) : null,
        quoted_body: q.body,
        quoted_type: q.type,
      })
      .eq('id', messageId);
  }

  /**
   * A mensagem cita outra que foi gravada sem remetente (o WhatsApp não informou): a citação traz
   * o autor da original. Completa o remetente e, se for da equipe (ou o número conectado), passa a
   * mensagem para a equipe e refaz o grupo (0080).
   */
  private async identifyByQuote(session: Session, groupId: string, msg: WAMessage) {
    const quote = quotedAuthor(msg.message);
    if (!quote) return;
    const { data: target } = await db
      .from('messages')
      .select('id')
      .eq('group_id', groupId)
      .eq('wa_message_id', quote.id)
      .is('sender_jid', null)
      .eq('from_me', false)
      .maybeSingle();
    if (!target) return;
    const author = jidNormalizedUser(quote.participant);
    const me = this.isMe(session, author);
    const alt = me ? null : await this.phoneJidForLid(session, msg.key.remoteJid, author);
    const member = me ? null : await findTeamMember(session.companyId, author, alt);
    const { error } = await db.rpc('identify_message_sender', {
      p_message_id: target.id,
      p_jid: author,
      p_phone: phoneFromJid(author) ?? phoneFromJid(alt),
      p_name: me ? (session.sock.user?.name ?? 'Número conectado') : (member?.name ?? session.lidNames.get(author) ?? null),
      p_team_member_id: member?.id ?? null,
      p_team: me || Boolean(member),
    });
    if (error) logger.warn({ err: error.message }, 'não foi possível identificar o remetente pela citação');
    else logger.info({ messageId: target.id, team: me || Boolean(member) }, 'remetente identificado pela citação');
  }

  // ------------------------------------------------------------------ recuperar mensagens antigas (0161, experimental)
  private recoveryBusy = false;
  /** conexão -> até quando não insistir (o celular não respondeu ao último pedido) */
  private recoveryMuted = new Map<string, number>();

  /**
   * Os pedidos de recuperação dos grupos e das conversas privadas dividem o celular (um pedido por vez). Antes cada fila tinha
   * o seu temporizador e a mesma trava: os dois disparavam juntos, a dos grupos pegava a trava e a das conversas privadas
   * encontrava "ocupado" e desistia, todo ciclo, então os pedidos das privadas ficavam "Na fila" para sempre. Agora uma
   * rotina só: primeiro os grupos, depois as conversas privadas.
   */
  private async processRecoveryQueues() {
    if (this.recoveryBusy) return;
    this.recoveryBusy = true;
    try {
      await this.processRecoveries();
      await this.processPrivateRecoveries();
    } finally {
      this.recoveryBusy = false;
    }
  }

  /** Pedidos de recuperação dos grupos: um de cada vez, na conexão do grupo. Sem o script 0161, não faz nada. */
  private async processRecoveries() {
    try {
      const now = new Date();
      // interrompidos (o worker reiniciou no meio): encerra com o motivo
      await db
        .from('history_requests')
        .update({ status: 'failed', note: 'Interrompido (o worker reiniciou ou perdeu a conexão). Peça de novo.', finished_at: now.toISOString(), updated_at: now.toISOString() })
        .eq('status', 'running')
        .lt('updated_at', new Date(now.getTime() - 10 * 60_000).toISOString());

      const { data, error } = await db
        .from('history_requests')
        .select('id, group_id, since, created_at, groups!inner(jid, instance_id)')
        .eq('status', 'pending')
        .order('created_at')
        .limit(50);
      if (error || !data?.length) return;
      for (const req of data as unknown as { id: string; group_id: string; since: string; created_at: string; groups: { jid: string; instance_id: string } }[]) {
        const session = this.sessions.get(req.groups.instance_id);
        if (!session || session.stopped || !session.sock.user) {
          // sem conexão há muito tempo: encerra em vez de ficar pendente para sempre
          if (now.getTime() - new Date(req.created_at).getTime() > 30 * 60_000) {
            await db
              .from('history_requests')
              .update({ status: 'failed', note: 'O número conectado ficou desconectado. Reconecte e peça de novo.', finished_at: now.toISOString(), updated_at: now.toISOString() })
              .eq('id', req.id)
              .eq('status', 'pending');
          }
          continue;
        }
        // o celular não respondeu há pouco: em vez de esperar de novo grupo por grupo, encerra com o motivo (pedido em lote)
        if (Date.now() < (this.recoveryMuted.get(req.groups.instance_id) ?? 0)) {
          await db
            .from('history_requests')
            .update({ status: 'failed', note: 'Pulado: o celular não respondeu há pouco. Peça de novo mais tarde.', finished_at: new Date().toISOString(), updated_at: new Date().toISOString() })
            .eq('id', req.id)
            .eq('status', 'pending');
          continue;
        }
        const { data: claimed } = await db
          .from('history_requests')
          .update({ status: 'running', started_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq('id', req.id)
          .eq('status', 'pending')
          .select('id');
        if (!claimed?.length) continue;
        const result = await this.runRecovery(session, req);
        if (result?.noReply) this.recoveryMuted.set(req.groups.instance_id, Date.now() + RECOVERY_MUTE_MS);
        // pausa entre grupos (pedido em lote), para não parecer abuso ao WhatsApp
        await new Promise((resolve) => setTimeout(resolve, RECOVERY_BETWEEN_GROUPS_MS));
      }
    } catch (err) {
      logger.warn({ err }, 'falha ao processar a recuperação de mensagens antigas');
    }
  }

  /** Pedidos de recuperação das conversas privadas (0178): um de cada vez, na conexão da conversa. Sem o script, não faz nada. */
  private privateRecoveryError: string | null = null;

  private async processPrivateRecoveries() {
    // roda depois dos grupos, na mesma rotina (processRecoveryQueues): um pedido ao celular por vez na conexão
    try {
      const now = new Date();
      await db
        .from('private_history_requests')
        .update({ status: 'failed', note: 'Interrompido (o worker reiniciou ou perdeu a conexão). Peça de novo.', finished_at: now.toISOString(), updated_at: now.toISOString() })
        .eq('status', 'running')
        .lt('updated_at', new Date(now.getTime() - 10 * 60_000).toISOString());
      const { data, error } = await db
        .from('private_history_requests')
        .select('id, chat_id, since, created_at, note, private_chats!inner(jid, instance_id)')
        .eq('status', 'pending')
        .order('created_at')
        .limit(20);
      if (error) {
        // sem o script 0178 ou falha do banco: registra (uma vez por mensagem) em vez de ficar parado sem explicação
        if (error.message !== this.privateRecoveryError) {
          this.privateRecoveryError = error.message;
          logger.warn({ err: error.message }, 'não foi possível ler os pedidos de recuperação das conversas privadas');
        }
        return;
      }
      this.privateRecoveryError = null;
      if (!data?.length) return;
      for (const req of data as unknown as { id: string; chat_id: string; since: string; created_at: string; note: string | null; private_chats: { jid: string; instance_id: string } }[]) {
        const session = this.sessions.get(req.private_chats.instance_id);
        if (!session || session.stopped || !session.sock.user) {
          // o painel mostra a nota: avisa que o pedido está parado porque o número não está conectado
          if (req.note !== PRIVATE_RECOVERY_WAITING_NOTE) {
            await db.from('private_history_requests').update({ note: PRIVATE_RECOVERY_WAITING_NOTE }).eq('id', req.id).eq('status', 'pending');
          }
          if (now.getTime() - new Date(req.created_at).getTime() > 30 * 60_000) {
            await db
              .from('private_history_requests')
              .update({ status: 'failed', note: 'O número conectado ficou desconectado. Reconecte e peça de novo.', finished_at: now.toISOString(), updated_at: now.toISOString() })
              .eq('id', req.id)
              .eq('status', 'pending');
          }
          continue;
        }
        const { data: claimed } = await db
          .from('private_history_requests')
          .update({ status: 'running', note: null, started_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq('id', req.id)
          .eq('status', 'pending')
          .select('id');
        if (!claimed?.length) continue;
        await this.runPrivateRecovery(session, req);
        await new Promise((resolve) => setTimeout(resolve, RECOVERY_BETWEEN_GROUPS_MS));
      }
    } catch (err) {
      logger.warn({ err }, 'falha ao processar a recuperação de mensagens das conversas privadas');
    }
  }

  private async runPrivateRecovery(session: Session, req: { id: string; chat_id: string; since: string; private_chats: { jid: string } }) {
    const log = logger.child({ chat: req.chat_id, request: req.id });
    const touch = (patch: Record<string, unknown>) =>
      db.from('private_history_requests').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', req.id);
    const cursorOf = (row: { wa_message_id: unknown; from_me: unknown; sent_at: unknown }): Cursor => ({
      id: row.wa_message_id as string,
      fromMe: Boolean(row.from_me),
      participant: null,
      at: new Date(row.sent_at as string).getTime(),
    });
    try {
      const result = await runHistoryRecovery({
        sinceMs: new Date(req.since).getTime(),
        // a mensagem mais recente guardada na conversa (o celular devolve as anteriores a ela)
        anchor: async () => {
          const { data } = await db
            .from('private_messages')
            .select('wa_message_id, from_me, sent_at')
            .eq('chat_id', req.chat_id)
            .order('sent_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          return data ? cursorOf(data) : null;
        },
        // o celular devolveu vazio para a âncora: tenta as mensagens guardadas logo antes dela
        alternatives: async () => {
          const { data } = await db
            .from('private_messages')
            .select('wa_message_id, from_me, sent_at')
            .eq('chat_id', req.chat_id)
            .order('sent_at', { ascending: false })
            .range(1, 4);
          return (data ?? []).map(cursorOf);
        },
        fetchPage: (cursor) => this.fetchPrivateHistoryPage(session, req.chat_id, req.private_chats.jid, cursor),
        progress: async (p) => {
          await touch({ requests_sent: p.requests, messages_found: p.found, messages_added: p.added, oldest_at: p.oldestAt ? new Date(p.oldestAt).toISOString() : null });
        },
        isCancelled: async () => {
          const { data } = await db.from('private_history_requests').select('status').eq('id', req.id).maybeSingle();
          return data?.status === 'cancelled';
        },
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });
      await touch({
        status: result.status,
        note: result.note,
        requests_sent: result.requests,
        messages_found: result.found,
        messages_added: result.added,
        oldest_at: result.oldestAt ? new Date(result.oldestAt).toISOString() : null,
        finished_at: new Date().toISOString(),
      });
      log.info({ status: result.status, requests: result.requests, found: result.found, added: result.added }, 'recuperação de mensagens da conversa privada concluída');
    } catch (err) {
      log.error({ err }, 'falha na recuperação de mensagens da conversa privada');
      await touch({ status: 'failed', note: 'Erro inesperado no worker. Peça de novo; se repetir, veja o log.', finished_at: new Date().toISOString() });
    }
  }

  /** Um pedido ao celular, numa conversa privada: mensagens anteriores à âncora, gravadas só como histórico. */
  private async fetchPrivateHistoryPage(session: Session, chatId: string, chatJid: string, cursor: Cursor): Promise<Page | null> {
    if (session.stopped || !session.sock.user) return null;
    const collected = new Map<string, WAMessage>();
    let replied = false;
    let finish: () => void = () => {};
    const done = new Promise<void>((resolve) => (finish = resolve));
    let quiet: ReturnType<typeof setTimeout> | null = null;
    // o jid da conversa pode vir como telefone ou como LID: aceita as duas formas
    const same = (m: WAMessage) => {
      const alt = (m.key as { remoteJidAlt?: string }).remoteJidAlt;
      return jidNormalizedUser(m.key.remoteJid ?? '') === chatJid || (alt ? jidNormalizedUser(alt) === chatJid : false);
    };
    session.recovery = {
      groupJid: chatJid,
      deliver: (messages) => {
        replied = true;
        for (const m of messages) if (m.key.id && same(m)) collected.set(m.key.id, m);
        if (quiet) clearTimeout(quiet);
        quiet = setTimeout(finish, RECOVERY_QUIET_MS);
      },
    };
    const overall = setTimeout(finish, RECOVERY_REPLY_MS);
    try {
      await session.sock.fetchMessageHistory(50, { remoteJid: chatJid, id: cursor.id, fromMe: cursor.fromMe }, cursor.at);
      await done;
    } finally {
      if (quiet) clearTimeout(quiet);
      clearTimeout(overall);
      session.recovery = null;
    }
    if (!replied) return null;
    const messages = [...collected.values()];
    if (!messages.length) return { found: 0, added: 0, oldest: null };
    // grava como histórico (não conta como não lida, não baixa arquivos); "novas" = a diferença na conversa
    const count = async () =>
      (await db.from('private_messages').select('id', { count: 'exact', head: true }).eq('chat_id', chatId)).count ?? 0;
    const before = await count();
    for (const m of messages) await this.handlePrivateMessage(session, m, true).catch((err) => logger.warn({ err }, 'falha ao gravar mensagem recuperada'));
    const added = Math.max(0, (await count()) - before);
    let oldest: WAMessage = messages[0];
    for (const m of messages) if (toSeconds(m.messageTimestamp) < toSeconds(oldest.messageTimestamp)) oldest = m;
    return { found: messages.length, added, oldest: { id: oldest.key.id!, fromMe: Boolean(oldest.key.fromMe), participant: null, at: toSeconds(oldest.messageTimestamp) * 1000 } };
  }

  private async runRecovery(session: Session, req: { id: string; group_id: string; since: string; groups: { jid: string } }): Promise<RecoveryResult | null> {
    const log = logger.child({ group: req.groups.jid, request: req.id });
    const touch = (patch: Record<string, unknown>) =>
      db.from('history_requests').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', req.id);
    try {
      const result = await runHistoryRecovery({
        sinceMs: new Date(req.since).getTime(),
        anchor: async () => {
          const { data } = await db
            .from('messages')
            .select('wa_message_id, from_me, sender_jid, sent_at')
            .eq('group_id', req.group_id)
            .order('sent_at', { ascending: false })
            .limit(1)
            .maybeSingle();
          if (!data) return null;
          return { id: data.wa_message_id as string, fromMe: Boolean(data.from_me), participant: (data.sender_jid as string | null) ?? null, at: new Date(data.sent_at as string).getTime() };
        },
        // o celular devolveu vazio para a âncora: a mesma mensagem com o remetente na outra forma (LID/número)
        // ou sem remetente, e as mensagens guardadas logo antes dela
        alternatives: () => this.recoveryAlternatives(session, req.group_id, req.groups.jid),
        fetchPage: (cursor) => this.fetchHistoryPage(session, req.group_id, req.groups.jid, cursor),
        progress: async (p) => {
          await touch({ requests_sent: p.requests, messages_found: p.found, messages_added: p.added, oldest_at: p.oldestAt ? new Date(p.oldestAt).toISOString() : null });
        },
        isCancelled: async () => {
          const { data } = await db.from('history_requests').select('status').eq('id', req.id).maybeSingle();
          return data?.status === 'cancelled';
        },
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });
      await touch({
        status: result.status,
        note: result.note,
        requests_sent: result.requests,
        messages_found: result.found,
        messages_added: result.added,
        oldest_at: result.oldestAt ? new Date(result.oldestAt).toISOString() : null,
        finished_at: new Date().toISOString(),
      });
      log.info({ status: result.status, requests: result.requests, found: result.found, added: result.added }, 'recuperação de mensagens antigas concluída');
      return result;
    } catch (err) {
      log.error({ err }, 'falha na recuperação de mensagens antigas');
      await touch({ status: 'failed', note: 'Erro inesperado no worker. Peça de novo; se repetir, veja o log.', finished_at: new Date().toISOString() });
      return null;
    }
  }

  /**
   * Mensagem de grupo que não pôde ser aberta (+1) ou que chegou depois pelo reenvio (-1): mantém a conta do grupo
   * (0165) e deixa no log o motivo dado pela biblioteca.
   */
  private async noteUndecrypted(session: Session, groupJid: string, id: string | null, delta: 1 | -1, reason: string | null) {
    const pending = (session.undecrypted ??= new Map());
    if (delta > 0) {
      if (id) {
        if (pending.has(id)) return; // o mesmo aviso repetido
        pending.set(id, groupJid);
        // só os mais recentes: o reenvio, quando vem, chega em segundos
        if (pending.size > 2000) pending.delete(pending.keys().next().value!);
      }
      logger.warn({ instance: session.instanceId, group: groupJid, id, reason }, 'mensagem de grupo não pôde ser aberta (aguardando reenvio do WhatsApp)');
    } else {
      if (!id || !pending.delete(id)) return;
      logger.info({ instance: session.instanceId, group: groupJid, id }, 'mensagem de grupo recuperada pelo reenvio do WhatsApp');
    }
    const group = await this.getGroup(session, groupJid);
    const { error } = await db.rpc('note_undecrypted_message', { p_group_id: group.id, p_delta: delta, p_reason: delta > 0 ? reason : null });
    if (error && !/note_undecrypted_message/.test(error.message)) throw error; // sem o script 0165: só o log
  }

  /**
   * Mensagem nova num grupo cuja mensagem anterior guardada é antiga (24 h ou mais): o que chegou nesse meio pode não
   * ter sido guardado (número desconectado, mensagens que não puderam ser abertas). A mensagem nova vira a âncora e a
   * recuperação pede ao celular o intervalo, como histórico. No máximo um pedido por grupo a cada 12 h e 40 por dia.
   */
  private async maybeFillGap(session: Session, groupId: string, companyId: string, waId: string, atMs: number) {
    const state = (session.gapFill ??= { last: new Map(), day: '', count: 0 });
    const today = new Date().toISOString().slice(0, 10);
    if (state.day !== today) Object.assign(state, { day: today, count: 0 });
    if (state.count >= GAP_FILL_PER_DAY) return;
    if (Date.now() - (state.last.get(groupId) ?? 0) < GAP_FILL_GROUP_EVERY_MS) return;
    const { data: prev } = await db
      .from('messages')
      .select('sent_at')
      .eq('group_id', groupId)
      .lt('sent_at', new Date(atMs).toISOString())
      .neq('wa_message_id', waId)
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!prev) return; // grupo novo: nada guardado antes
    const prevMs = new Date(prev.sent_at as string).getTime();
    const gap = atMs - prevMs;
    if (gap < GAP_FILL_MIN_MS) return;
    state.last.set(groupId, Date.now());
    state.count++;
    const days = Math.min(30, Math.max(1, Math.ceil(gap / 86_400_000)));
    const since = new Date(Math.max(prevMs - 60_000, atMs - days * 86_400_000)).toISOString();
    const { error } = await db
      .from('history_requests')
      .insert({ company_id: companyId, group_id: groupId, days, since, note: 'Pedido automático: o grupo ficou muito tempo sem mensagens guardadas.' });
    // já tem uma recuperação aberta no grupo: tudo bem
    if (error && error.code !== '23505') throw error;
    if (!error) logger.info({ group: groupId, gapHours: Math.round(gap / 3600_000), days }, 'intervalo sem mensagens: recuperação automática pedida');
  }

  /** Outras mensagens de partida da recuperação (no máximo 6 pedidos a mais). */
  private async recoveryAlternatives(session: Session, groupId: string, groupJid: string): Promise<Cursor[]> {
    const { data } = await db
      .from('messages')
      .select('wa_message_id, from_me, sender_jid, sent_at')
      .eq('group_id', groupId)
      .order('sent_at', { ascending: false })
      .limit(4);
    const out: Cursor[] = [];
    const seen = new Set<string>();
    for (const [i, row] of (data ?? []).entries()) {
      const id = row.wa_message_id as string | null;
      if (!id) continue;
      const fromMe = Boolean(row.from_me);
      const stored = (row.sender_jid as string | null) ?? null;
      const forms: (string | null)[] = [];
      if (i > 0) forms.push(stored);
      if (!fromMe && stored) forms.push(stored.endsWith('@lid') ? await this.phoneJidForLid(session, groupJid, stored) : await this.lidForPhoneJid(session, groupId, stored));
      forms.push(null);
      for (const participant of forms) {
        const key = `${id}|${participant ?? ''}`;
        if ((i === 0 && participant === stored) || seen.has(key)) continue;
        seen.add(key);
        out.push({ id, fromMe, participant, at: new Date(row.sent_at as string).getTime() });
      }
    }
    return out.slice(0, 6);
  }

  /** LID de quem foi gravado pelo número (o contrário de phoneJidForLid), para a âncora da recuperação. */
  private async lidForPhoneJid(session: Session, groupId: string, jid: string): Promise<string | null> {
    if (!jid.endsWith('@s.whatsapp.net')) return null;
    try {
      const lid = await (
        session.sock as unknown as { signalRepository?: { lidMapping?: { getLIDForPN(p: string): Promise<string | null> } } }
      ).signalRepository?.lidMapping?.getLIDForPN(jid);
      if (lid) return jidNormalizedUser(lid);
    } catch {
      /* sem a relação no aparelho */
    }
    const { data } = await db
      .from('group_participants')
      .select('lid')
      .eq('group_id', groupId)
      .eq('phone', jid.split('@')[0])
      .not('lid', 'is', null)
      .limit(1)
      .maybeSingle();
    return (data?.lid as string | null) ?? null;
  }

  /** Um pedido ao celular: mensagens anteriores à âncora. null = o celular não respondeu a tempo. */
  private async fetchHistoryPage(session: Session, groupId: string, groupJid: string, cursor: Cursor): Promise<Page | null> {
    if (session.stopped || !session.sock.user) return null;
    const collected = new Map<string, WAMessage>();
    let replied = false;
    let finish: () => void = () => {};
    const done = new Promise<void>((resolve) => (finish = resolve));
    let quiet: ReturnType<typeof setTimeout> | null = null;
    session.recovery = {
      groupJid,
      deliver: (messages) => {
        replied = true;
        for (const m of messages) if (m.key.remoteJid === groupJid && m.key.id) collected.set(m.key.id, m);
        if (quiet) clearTimeout(quiet);
        quiet = setTimeout(finish, RECOVERY_QUIET_MS);
      },
    };
    const overall = setTimeout(finish, RECOVERY_REPLY_MS);
    try {
      await session.sock.fetchMessageHistory(
        50,
        { remoteJid: groupJid, id: cursor.id, fromMe: cursor.fromMe, participant: cursor.participant ?? undefined },
        cursor.at,
      );
      await done;
    } finally {
      if (quiet) clearTimeout(quiet);
      clearTimeout(overall);
      session.recovery = null;
    }
    if (!replied) return null;
    const messages = [...collected.values()];
    if (!messages.length) return { found: 0, added: 0, oldest: null };
    const added = await this.ingestRecovered(session, groupId, messages);
    let oldest: WAMessage = messages[0];
    for (const m of messages) if (toSeconds(m.messageTimestamp) < toSeconds(oldest.messageTimestamp)) oldest = m;
    return {
      found: messages.length,
      added,
      oldest: { id: oldest.key.id!, fromMe: Boolean(oldest.key.fromMe), participant: oldest.key.participant ?? null, at: toSeconds(oldest.messageTimestamp) * 1000 },
    };
  }

  /**
   * Grava as mensagens recuperadas só como HISTÓRICO da conversa: não abre pendência, não calcula tempo de resposta e não
   * mexe na situação do grupo (nem aciona alertas, demandas, automação ou pesquisa). Arquivos (imagens, áudios) não são
   * baixados: a mensagem aparece com o tipo e a legenda. Devolve quantas eram novas.
   */
  private async ingestRecovered(session: Session, groupId: string, messages: WAMessage[]): Promise<number> {
    const rows: Record<string, unknown>[] = [];
    const byWaId = new Map<string, WAMessage>();
    for (const msg of messages) {
      if (!msg.key.id || !msg.message) continue;
      const content = extractContent(msg.message);
      if (!content) continue;
      try {
        const d = await this.describeMessage(session, msg, content);
        byWaId.set(msg.key.id, msg);
        rows.push({
          group_id: groupId,
          wa_message_id: msg.key.id,
          sender_jid: d.participant,
          sender_phone: d.senderPhone,
          sender_name: d.senderName,
          from_me: d.fromMe,
          from_team: d.fromTeam,
          team_member_id: d.member?.id ?? null,
          message_type: content.type,
          body: content.body,
          sent_at: new Date(d.sentAtSeconds * 1000).toISOString(),
          opens_pending: false,
          ignored_as_last: d.ignoredAsLast,
          closes_conversation: false,
        });
      } catch (err) {
        logger.warn({ err, id: msg.key.id }, 'mensagem recuperada ignorada');
      }
    }
    let added = 0;
    for (let i = 0; i < rows.length; i += HISTORY_BATCH) {
      const inserted = (check(
        await db
          .from('messages')
          .upsert(rows.slice(i, i + HISTORY_BATCH), { onConflict: 'group_id,wa_message_id', ignoreDuplicates: true })
          .select('id, wa_message_id'),
        'recovered insert',
      ) ?? []) as { id: string; wa_message_id: string }[];
      added += inserted.length;
      // citações e "encaminhada" das mensagens novas (0090, 0105)
      for (const row of inserted) {
        const msg = byWaId.get(row.wa_message_id);
        if (msg) await this.saveQuote(row.id, msg).catch(() => {});
      }
    }
    return added;
  }

  /**
   * Mensagens gravadas sem remetente (o WhatsApp não informou): pede ao celular conectado o reenvio
   * das mensagens ao redor delas (histórico sob demanda, sem novo QR code). A resposta chega pelo
   * messaging-history.set (ON_DEMAND) e completa quem enviou (fillSendersFromHistory).
   */
  private async recoverUnknownSenders(session: Session) {
    if (session.stopped || !session.sock.user) return;
    const log = logger.child({ instanceId: session.instanceId });
    const { data, error } = await db
      .from('messages')
      .select('id, group_id, sent_at, groups!messages_group_id_fkey!inner(jid, instance_id)')
      .eq('groups.instance_id', session.instanceId)
      .is('sender_jid', null)
      .eq('from_me', false)
      .order('sent_at', { ascending: false })
      .limit(500);
    if (error || !data?.length) return;
    const unknown = data as unknown as { id: string; group_id: string; sent_at: string; groups: { jid: string } }[];
    const covered = new Set<string>();
    let requests = 0;
    for (const u of unknown) {
      if (covered.has(u.id) || requests >= 40 || session.stopped) continue;
      // âncora: a primeira mensagem depois dela com remetente conhecido (o pedido traz as anteriores)
      const { data: anchor } = await db
        .from('messages')
        .select('wa_message_id, from_me, sender_jid, sent_at')
        .eq('group_id', u.group_id)
        .gt('sent_at', u.sent_at)
        .or('sender_jid.not.is.null,from_me.eq.true')
        .order('sent_at')
        .limit(1)
        .maybeSingle();
      if (!anchor) continue; // é a última do grupo: fica para a citação ou o "quem enviou?"
      const { data: before } = await db
        .from('messages')
        .select('id')
        .eq('group_id', u.group_id)
        .lt('sent_at', anchor.sent_at)
        .order('sent_at', { ascending: false })
        .limit(50);
      for (const b of (before ?? []) as { id: string }[]) covered.add(b.id);
      try {
        await session.sock.fetchMessageHistory(
          50,
          { remoteJid: u.groups.jid, id: anchor.wa_message_id as string, fromMe: Boolean(anchor.from_me), participant: (anchor.sender_jid as string | null) ?? undefined },
          new Date(anchor.sent_at as string).getTime(),
        );
        requests++;
      } catch (err) {
        log.warn({ err }, 'o WhatsApp recusou o pedido de mensagens antigas');
        return;
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    if (requests) log.info({ requests, unknown: unknown.length }, 'pedido o reenvio das mensagens sem remetente');
  }

  /** Histórico sob demanda (0081): completa o remetente das mensagens já gravadas sem ele. */
  private async fillSendersFromHistory(session: Session, messages: WAMessage[]) {
    const groups = (check(
      await db.from('groups').select('id, jid').eq('instance_id', session.instanceId),
      'groups for senders',
    ) ?? []) as { id: string; jid: string }[];
    const groupByJid = new Map(groups.map((g) => [g.jid, g.id]));
    const rows: Record<string, unknown>[] = [];
    for (const msg of messages) {
      const groupId = msg.key.remoteJid ? groupByJid.get(msg.key.remoteJid) : undefined;
      if (!groupId || !msg.key.id || msg.key.fromMe || !msg.message) continue;
      const content = extractContent(msg.message);
      if (!content) continue;
      const d = await this.describeMessage(session, msg, content);
      if (d.participant) {
        rows.push({ group_id: groupId, wa_message_id: msg.key.id, jid: d.participant, phone: d.senderPhone, name: d.senderName });
      }
      if (quotedAuthor(msg.message)) await this.identifyByQuote(session, groupId, msg).catch(() => {});
    }
    if (!rows.length) return;
    const { data: filled, error } = await db.rpc('fill_message_senders', { p_rows: rows });
    if (error || !(filled as number)) return;
    logger.info({ filled }, 'remetentes completados pelo reenvio do WhatsApp');
    // revisa cliente × equipe uma vez, depois que as respostas pararem de chegar
    if (session.recalcTimer) clearTimeout(session.recalcTimer);
    session.recalcTimer = setTimeout(() => {
      session.recalcTimer = null;
      void recalcSenders(session.companyId).then(({ error: e }) => {
        if (e) logger.warn({ err: e.message }, 'não foi possível revisar as mensagens');
      });
    }, 30_000);
  }

  /**
   * Reação a uma mensagem (👍 ❤️ ...): uma por pessoa por mensagem. Trocar o emoji substitui,
   * tirar a reação apaga. Não é mensagem: não conta nos tempos nem gera aviso; mas a reação da
   * equipe à mensagem do cliente tira o grupo de "aguardando resposta" (0111).
   */
  private async handleReaction(session: Session, msg: WAMessage, reaction: { targetId: string; emoji: string }) {
    const group = await this.getGroup(session, msg.key.remoteJid!);
    if (!group.monitored || group.removed_at) return;
    const { data: target } = await db
      .from('messages')
      .select('id')
      .eq('group_id', group.id)
      .eq('wa_message_id', reaction.targetId)
      .maybeSingle();
    if (!target) return; // mensagem que o sistema não tem (anterior ao monitoramento)
    const d = await this.describeMessage(session, msg, { type: 'reaction', body: reaction.emoji });
    const reactor = d.participant ?? (d.fromMe ? 'me' : null);
    if (!reactor) return;
    if (!reaction.emoji) {
      await db.from('message_reactions').delete().eq('message_id', target.id).eq('reactor_jid', reactor);
      return;
    }
    const { error } = await db.from('message_reactions').upsert(
      {
        company_id: session.companyId,
        group_id: group.id,
        message_id: target.id,
        reactor_jid: reactor,
        reactor_phone: d.senderPhone,
        reactor_name: d.senderName,
        from_team: d.fromTeam,
        team_member_id: d.member?.id ?? null,
        emoji: reaction.emoji,
        reacted_at: new Date(d.sentAtSeconds * 1000).toISOString(),
      },
      { onConflict: 'message_id,reactor_jid' },
    );
    if (error) logger.warn({ err: error.message }, 'não foi possível guardar a reação');
    // reação da equipe a uma mensagem do cliente conta como resposta (0111; sem o script, nada)
    else if (d.fromTeam) {
      const { data: answered } = await db.rpc('answer_by_reaction', { p_message: target.id });
      if (answered) logger.info({ group: group.id }, 'grupo respondido por reação da equipe');
      // a pendência da conversa também considera a reação (não há mensagem nova para disparar o recálculo)
      void this.refreshFollowup(session.companyId, group.id).catch((err) => logger.warn({ err, groupId: group.id }, 'falha ao recalcular a pendência depois da reação'));
    }
  }

  /** Mensagem editada ou apagada no WhatsApp (por qualquer pessoa): atualiza a conversa. */
  private async applyMessageChange(
    session: Session,
    jid: string,
    change: { kind: 'delete'; targetId: string } | { kind: 'edit'; targetId: string; body: string | null },
  ) {
    const group = await this.getGroup(session, jid);
    const { data: target } = await db
      .from('messages')
      .select('id, body, original_body')
      .eq('group_id', group.id)
      .eq('wa_message_id', change.targetId)
      .maybeSingle();
    if (!target) {
      logger.info({ id: change.targetId, kind: change.kind }, 'edição/exclusão de uma mensagem que não está guardada: ignorada');
      return;
    }
    // edição sem texto legível não apaga o que já estava guardado
    if (change.kind === 'edit' && !change.body?.trim()) return;
    const now = new Date().toISOString();
    const patch =
      change.kind === 'delete'
        ? { deleted_at: now }
        : { body: change.body, edited_at: now, original_body: target.original_body ?? target.body };
    const { error } = await db.from('messages').update(patch).eq('id', target.id);
    if (error) logger.warn({ err: error.message }, 'não foi possível registrar a edição/exclusão da mensagem');
    // o texto novo pode mudar a pendência da conversa (pedido, promessa, agradecimento)
    if (!error) this.scheduleFollowup(session.companyId, group.id);
  }

  /**
   * Conversa privada (0069): grava a mensagem e a conversa, se o módulo estiver ligado na empresa.
   * Não entra em pendências, SLA, alertas nem indicadores.
   */
  private async handlePrivateMessage(session: Session, msg: WAMessage, fromHistory: boolean) {
    if (!(await privateEnabled(session.companyId))) return;
    const jid = jidNormalizedUser(msg.key.remoteJid!);
    // reação e edição/exclusão feitas no WhatsApp (0070)
    const reaction = reactionOf(msg.message);
    if (reaction) return this.applyPrivateReaction(session, jid, msg, reaction);
    const change = messageChangeOf(msg.message);
    if (change) return this.applyPrivateChange(session, jid, change);
    const content = extractContent(msg.message);
    if (!content || !msg.key.id) return;
    const fromMe = Boolean(msg.key.fromMe);
    // conversa só com o LID (identificador interno): descobre o telefone
    const alt = (msg.key as { remoteJidAlt?: string }).remoteJidAlt;
    const phoneJid = jid.endsWith('@lid') ? (alt ? jidNormalizedUser(alt) : await this.phoneJidForLid(session, null, jid)) : jid;
    const saved = await contactName(session.instanceId, jid);
    const { data: ingested, error } = await db.rpc('ingest_private_message', {
      p_instance_id: session.instanceId,
      p_jid: jid,
      p_phone: phoneFromJid(phoneJid),
      p_name: saved ?? (fromMe ? null : msg.pushName ?? null),
      p_wa_message_id: msg.key.id,
      p_from_me: fromMe,
      p_sender_name: fromMe ? (session.outbox.get(msg.key.id) ?? session.sock.user?.name ?? 'Número conectado') : (msg.pushName ?? saved),
      p_message_type: content.type,
      p_body: content.body,
      p_sent_at: new Date(toSeconds(msg.messageTimestamp) * 1000).toISOString(),
      p_count_unread: !fromHistory,
    });
    if (error) logger.warn({ err: error.message }, 'não foi possível guardar a mensagem privada');
    {
      const r1 = ingested as { inserted?: boolean; chat_id?: string } | null;
      if (r1?.chat_id) {
        const filled = await syncTemplateMessage('private_messages', { chat_id: r1.chat_id, wa_message_id: msg.key.id }, msg.message, content, Boolean(r1.inserted)).catch(
          (err) => {
            logger.warn({ err }, 'falha ao guardar o conteúdo da mensagem interativa');
            return false;
          },
        );
        if (filled) await db.rpc('refresh_private_chat_preview', { p_chat_id: r1.chat_id }).then(() => {}, () => {});
      }
    }
    // mensagem do cliente que não pede resposta ("bom dia", "ok", "vou verificar", 👍): fora das pendências do painel (0185)
    {
      const r0 = ingested as { inserted?: boolean; message_id?: string } | null;
      if (r0?.inserted && r0.message_id && !fromMe) {
        const st = await getSettings(session.companyId).catch(() => null);
        if (st && !opensPendingPrivate(content.type, content.body, st)) {
          await db.from('private_messages').update({ opens_pending: false }).eq('id', r0.message_id).then(() => {}, () => {});
        }
      }
    }
    // imagem/áudio/arquivo: guarda para abrir no painel (em segundo plano)
    const r = ingested as { inserted?: boolean; message_id?: string; chat_id?: string } | null;
    // foto de perfil de quem escreveu (a fila ignora quem já foi visto nos últimos 7 dias)
    if (r?.inserted && !fromHistory && !fromMe) session.avatars.add([jid]);
    // chatbot de atendimento (0240): só mensagem nova do cliente; desligado ou com erro, nada muda
    if (this.chatbot && r?.inserted && r.chat_id && !fromHistory && !fromMe && Date.now() - toSeconds(msg.messageTimestamp) * 1000 < 5 * 60_000) {
      void this.chatbot
        .handleMessage({
          companyId: session.companyId,
          instanceId: session.instanceId,
          chatId: r.chat_id,
          jid,
          clientName: msg.pushName ?? saved,
          text: content.type === 'text' ? content.body : null,
          sentAt: new Date(toSeconds(msg.messageTimestamp) * 1000),
        })
        .catch((err) => logger.warn({ err }, 'falha no chatbot de atendimento'));
    }
    // resposta citando outra mensagem (0071)
    const quotedWa = quotedMessageId(msg.message);
    if (r?.inserted && r.message_id && r.chat_id && quotedWa) {
      const { data: q } = await db
        .from('private_messages')
        .select('id')
        .eq('chat_id', r.chat_id)
        .eq('wa_message_id', quotedWa)
        .maybeSingle();
      if (q) await db.from('private_messages').update({ quoted_message_id: q.id }).eq('id', r.message_id);
    }
    if (r?.inserted && r.message_id && content.type === 'contact') void this.saveContactCards('private_messages', r.message_id, msg);
    if (!fromHistory && r?.inserted && r.message_id && r.chat_id) {
      void storePrivateMedia({
        sock: session.sock,
        msg,
        companyId: session.companyId,
        chatId: r.chat_id,
        messageId: r.message_id,
        type: content.type,
      }).catch((err) => logger.warn({ err }, 'falha ao guardar o arquivo da conversa privada'));
    }
  }

  /** Mensagem privada desta conexão pelo id do WhatsApp (com a conversa). */
  // (sem filtrar pelo jid: a conversa pode ter sido unida a outra do mesmo número, 0179, e ter o jid na outra forma)
  private async privateTarget(session: Session, _jid: string, waId: string) {
    const { data } = await db
      .from('private_messages')
      .select('id, chat_id, body, original_body, private_chats!inner(instance_id, jid)')
      .eq('wa_message_id', waId)
      .eq('private_chats.instance_id', session.instanceId)
      .maybeSingle();
    return data as { id: string; chat_id: string; body: string | null; original_body: string | null } | null;
  }

  /** Reação recebida (ou retirada) numa conversa privada. */
  private async applyPrivateReaction(session: Session, jid: string, msg: WAMessage, reaction: { targetId: string; emoji: string }) {
    const target = await this.privateTarget(session, jid, reaction.targetId);
    if (!target) return;
    const fromMe = Boolean(msg.key.fromMe);
    const reactor = fromMe ? 'me' : jid;
    if (!reaction.emoji) {
      await db.from('private_reactions').delete().eq('message_id', target.id).eq('reactor_jid', reactor);
      return;
    }
    await db.from('private_reactions').upsert(
      {
        message_id: target.id,
        chat_id: target.chat_id,
        company_id: session.companyId,
        reactor_jid: reactor,
        from_me: fromMe,
        emoji: reaction.emoji,
        reacted_at: new Date(toSeconds(msg.messageTimestamp) * 1000).toISOString(),
      },
      { onConflict: 'message_id,reactor_jid' },
    );
  }

  /** Mensagem privada editada ou apagada no WhatsApp. */
  private async applyPrivateChange(
    session: Session,
    jid: string,
    change: { kind: 'delete'; targetId: string } | { kind: 'edit'; targetId: string; body: string | null },
  ) {
    const target = await this.privateTarget(session, jid, change.targetId);
    if (!target) {
      logger.info({ id: change.targetId, kind: change.kind }, 'edição/exclusão de uma mensagem privada que não está guardada: ignorada');
      return;
    }
    if (change.kind === 'edit' && !change.body?.trim()) return;
    const now = new Date().toISOString();
    await db
      .from('private_messages')
      .update(
        change.kind === 'delete'
          ? { deleted_at: now }
          : { body: change.body, edited_at: now, original_body: target.original_body ?? target.body },
      )
      .eq('id', target.id);
    await db.rpc('refresh_private_chat_preview', { p_chat_id: target.chat_id });
  }

  /** Editar, apagar e reagir nas conversas privadas, pedidos no painel (0070). */
  private async processPrivateActions(session: Session) {
    const { data, error } = await db
      .from('private_actions')
      .select('id')
      .eq('instance_id', session.instanceId)
      .eq('status', 'pending')
      .order('created_at')
      .limit(10);
    if (error) return; // sem o script 0070
    for (const { id } of (data ?? []) as { id: string }[]) {
      const { data: row } = await db
        .from('private_actions')
        .update({ status: 'sending' })
        .eq('id', id)
        .eq('status', 'pending')
        .select('*')
        .maybeSingle();
      if (!row) continue;
      try {
        const { data: m } = await db
          .from('private_messages')
          .select('id, chat_id, wa_message_id, from_me, body, original_body, sent_at, private_chats!inner(jid)')
          .eq('id', row.message_id)
          .maybeSingle();
        const chatJid = (m as { private_chats?: { jid: string } } | null)?.private_chats?.jid;
        if (!m || !chatJid) throw new Error('Mensagem não encontrada.');
        // editar/apagar/reagir vão para o mesmo endereço em que a mensagem foi enviada (o do WhatsApp, com ou sem o 9)
        const jid = await resolveDestination({ jid: chatJid, strict: false, cache: this.jidCache, lookup: (phone) => session.sock.onWhatsApp(phone) });
        const key = { remoteJid: jid, id: m.wa_message_id as string, fromMe: Boolean(m.from_me) };
        const now = new Date().toISOString();
        if (row.action === 'edit') {
          // mensagem assinada (0116): o texto novo sai com a mesma assinatura; no painel, sem ela
          await session.sock.sendMessage(jid, { text: ((row.text_to_send as string | null) ?? row.new_body) as string, edit: key });
          await db.from('private_messages').update({ body: row.new_body, edited_at: now, original_body: m.original_body ?? m.body }).eq('id', m.id);
        } else if (row.action === 'delete') {
          await session.sock.sendMessage(jid, { delete: key });
          await db.from('private_messages').update({ deleted_at: now }).eq('id', m.id);
        } else if (row.action === 'delete_me') {
          await session.sock.chatModify(
            { deleteForMe: { deleteMedia: true, key, timestamp: Math.floor(new Date(m.sent_at as string).getTime() / 1000) } },
            jid,
          );
          await db.from('private_messages').update({ hidden_at: now }).eq('id', m.id);
        } else {
          const emoji = (row.emoji as string | null) ?? '';
          await session.sock.sendMessage(jid, { react: { text: emoji, key } });
          if (emoji) {
            await db.from('private_reactions').upsert(
              { message_id: m.id, chat_id: m.chat_id, company_id: session.companyId, reactor_jid: 'me', from_me: true, emoji, reacted_at: now },
              { onConflict: 'message_id,reactor_jid' },
            );
          } else {
            await db.from('private_reactions').delete().eq('message_id', m.id).eq('reactor_jid', 'me');
          }
        }
        if (row.action !== 'react') await db.rpc('refresh_private_chat_preview', { p_chat_id: m.chat_id });
        await db.from('private_actions').update({ status: 'done', error: null, done_at: now }).eq('id', id);
      } catch (err) {
        logger.warn({ err, id }, 'falha na ação da conversa privada');
        await db
          .from('private_actions')
          .update({ status: 'failed', error: err instanceof Error ? err.message : String(err), done_at: new Date().toISOString() })
          .eq('id', id);
      }
    }
  }

  /**
   * Grava o status (tique) de uma mensagem privada enviada. O aviso do WhatsApp pode chegar antes de a mensagem entrar no banco
   * (ela é gravada logo depois do envio): sem a mensagem, espera e tenta de novo, como nos grupos, em vez de perder o tique.
   * Só avança (um tique menor não apaga um maior).
   */
  private async savePrivateStatus(session: Session, waId: string, status: number) {
    for (const wait of [0, 1500, 5000, 15000]) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      const { data, error } = await db
        .from('private_messages')
        .update({ wa_status: status })
        .eq('company_id', session.companyId)
        .eq('wa_message_id', waId)
        .or(`wa_status.is.null,wa_status.lt.${status}`)
        .select('id');
      if (error) throw new Error(error.message);
      if (data?.length) return;
      // nada mudou: ou a mensagem ainda não foi gravada (espera) ou já está com este tique ou um maior (pronto)
      const { data: exists } = await db.from('private_messages').select('id').eq('company_id', session.companyId).eq('wa_message_id', waId).maybeSingle();
      if (exists) return;
    }
  }

  /**
   * O WhatsApp aceitou a mensagem do grupo e depois a recusou (aviso com código de erro). Mesma regra das privadas: reenvia com o
   * MESMO id, até duas vezes (menos nas recusas em que não adianta); se não der, marca a mensagem como não entregue (status 0) e avisa
   * em tela quem escreveu (0194).
   */
  private async handleGroupSendError(session: Session, groupJid: string, waId: string, code: string | null) {
    const log = logger.child({ instanceId: session.instanceId, waId, code });
    const entry = this.resendable.get(waId);
    if (entry && shouldRetrySend(code, entry.attempts)) {
      entry.attempts += 1;
      log.warn({ tentativa: entry.attempts }, 'o WhatsApp recusou a mensagem do grupo: reenviando com o mesmo id');
      await new Promise((r) => setTimeout(r, retryDelayMs(entry.attempts)));
      try {
        await entry.resend();
        return; // se for recusada de novo, volta aqui; se for aceita, o tique chega pelos avisos normais
      } catch (err) {
        log.warn({ err }, 'falha ao reenviar a mensagem do grupo');
      }
    }
    log.warn('mensagem do grupo não entregue: recusada pelo WhatsApp');
    await this.saveWaStatus(session, groupJid, waId, ERROR_STATUS);
    await this.alertGroupSendFailed(session, groupJid, waId, code, entry?.attempts ?? 0).catch((err) => log.warn({ err }, 'falha ao criar o alerta de mensagem não entregue'));
  }

  /** Alerta em tela para quem escreveu a mensagem do grupo que não foi entregue depois dos reenvios (um só por mensagem). */
  private async alertGroupSendFailed(session: Session, groupJid: string, waId: string, code: string | null, retries: number) {
    if (this.failureAlerted.has(waId)) return;
    this.failureAlerted.add(waId);
    setTimeout(() => this.failureAlerted.delete(waId), 60 * 60_000);
    const group = await this.getGroup(session, groupJid);
    const [{ data: msg }, { data: out }] = await Promise.all([
      db.from('messages').select('body, message_type').eq('group_id', group.id).eq('wa_message_id', waId).maybeSingle(),
      db.from('outgoing_messages').select('created_by').eq('group_id', group.id).eq('wa_message_id', waId).maybeSingle(),
    ]);
    const alert = groupFailureAlert({
      groupName: (group as { name?: string | null }).name ?? null,
      body: (msg?.body as string | null) ?? null,
      messageType: (msg?.message_type as string | null) ?? 'text',
      code,
      retries,
      sender: (out?.created_by as string | null) ?? null,
    });
    // sem saber quem escreveu, não cria alerta que ninguém veria (alerta com lista vazia não aparece para ninguém)
    if (!alert.userIds.length) return;
    const { error } = await db.from('alerts').insert({
      type: 'message_failed',
      severity: 'critical',
      group_id: group.id,
      instance_id: session.instanceId,
      user_ids: alert.userIds,
      title: alert.title,
      description: alert.description,
    });
    if (error) throw new Error(error.message);
    logger.info({ waId, grupo: group.id }, 'alerta de mensagem do grupo não entregue criado');
  }

  /**
   * O WhatsApp aceitou a mensagem privada e depois a recusou (aviso com código de erro). Reenvia com o MESMO id (o cliente
   * nunca recebe duas vezes), até duas vezes, menos nas recusas em que isso não adianta (ex.: 463, conta com restrição). Se não
   * der, marca a mensagem como não entregue (status 0), e o painel mostra o aviso.
   */
  private async handlePrivateSendError(session: Session, waId: string, code: string | null) {
    const log = logger.child({ instanceId: session.instanceId, waId, code });
    const entry = this.resendable.get(waId);
    if (entry && shouldRetrySend(code, entry.attempts)) {
      entry.attempts += 1;
      log.warn({ tentativa: entry.attempts }, 'o WhatsApp recusou a mensagem privada: reenviando com o mesmo id');
      await new Promise((r) => setTimeout(r, retryDelayMs(entry.attempts)));
      try {
        await entry.resend();
        return; // se for recusada de novo, volta aqui; se for aceita, o tique chega pelos avisos normais
      } catch (err) {
        log.warn({ err }, 'falha ao reenviar a mensagem privada');
      }
    }
    log.warn('mensagem privada não entregue: recusada pelo WhatsApp');
    await this.savePrivateStatus(session, waId, ERROR_STATUS);
    await this.alertPrivateSendFailed(session, waId, code, entry?.attempts ?? 0).catch((err) => log.warn({ err }, 'falha ao criar o alerta de mensagem não entregue'));
  }

  /**
   * Alerta em tela (tela de Alertas e aviso no canto, no mesmo formato dos alertas do sistema) para quem escreveu a mensagem e
   * para o responsável pela conversa: a mensagem não foi entregue depois dos reenvios automáticos (0194). Um só por mensagem.
   */
  private async alertPrivateSendFailed(session: Session, waId: string, code: string | null, retries: number) {
    if (this.failureAlerted.has(waId)) return;
    this.failureAlerted.add(waId);
    setTimeout(() => this.failureAlerted.delete(waId), 60 * 60_000);
    const { data: msg } = await db
      .from('private_messages')
      .select('chat_id, body, message_type')
      .eq('company_id', session.companyId)
      .eq('wa_message_id', waId)
      .maybeSingle();
    if (!msg) return;
    const [{ data: chat }, { data: out }] = await Promise.all([
      db.from('private_chats').select('id, name, phone, assigned_to, instance_id').eq('id', msg.chat_id as string).maybeSingle(),
      db.from('private_outgoing').select('created_by').eq('wa_message_id', waId).maybeSingle(),
    ]);
    if (!chat) return;
    const alert = privateFailureAlert({
      contactName: (chat.name as string | null) ?? null,
      phone: (chat.phone as string | null) ?? null,
      body: (msg.body as string | null) ?? null,
      messageType: (msg.message_type as string | null) ?? 'text',
      code,
      retries,
      sender: (out?.created_by as string | null) ?? null,
      responsible: (chat.assigned_to as string | null) ?? null,
    });
    const { error } = await db.from('alerts').insert({
      type: 'message_failed',
      severity: 'critical',
      instance_id: chat.instance_id as string,
      private_chat_id: chat.id as string,
      user_ids: alert.userIds,
      title: alert.title,
      description: alert.description,
    });
    if (error) throw new Error(error.message);
    logger.info({ waId, destinatarios: alert.userIds.length }, 'alerta de mensagem privada não entregue criado');
  }

  /**
   * Reenvia, uma vez, as mensagens privadas do painel que foram para o endereço errado (número brasileiro com o 9 a mais ou a
   * menos, antes da correção em jid-resolve.ts) e o WhatsApp nunca confirmou: com o MESMO id da mensagem (a conversa não ganha
   * mensagem duplicada, o tique aparece quando chegar) e para o endereço que o WhatsApp conhece. Não reenvia se a conversa já seguiu depois
   * da mensagem (o cliente respondeu ou uma mensagem da equipe chegou); as que falharam em sequência são todas reenviadas. Só os últimos dias, poucas por vez
   * e com intervalo. A marca fica no próprio envio (`private_outgoing.error`), então não reenvia de novo.
   */
  private async redeliverMisaddressed() {
    const since = new Date(Date.now() - REDELIVER_DAYS * 86_400_000).toISOString();
    for (const session of this.sessions.values()) {
      if (!session.sock.user?.id || session.stopped) continue;
      const { data, error } = await db
        .from('private_outgoing')
        .select('*, private_chats!inner(id, jid)')
        .eq('instance_id', session.instanceId)
        .eq('status', 'sent')
        .is('error', null)
        .not('wa_message_id', 'is', null)
        .gte('sent_at', since)
        .order('sent_at')
        .limit(300);
      if (error || !data?.length) continue; // sem o script 0069
      const rows = data as unknown as (Record<string, unknown> & { id: string; wa_message_id: string; sent_at: string; created_by: string | null; private_chats: { id: string; jid: string } })[];
      const { data: msgs } = await db
        .from('private_messages')
        .select('wa_message_id, wa_status, deleted_at, hidden_at')
        .in('wa_message_id', rows.map((r) => r.wa_message_id));
      const byWaId = new Map(((msgs ?? []) as { wa_message_id: string; wa_status: number | null; deleted_at: string | null; hidden_at: string | null }[]).map((m) => [m.wa_message_id, m]));
      let sentNow = 0;
      // resumo do ciclo (vai para o log quando há candidatas): por que cada mensagem foi ou não reenviada
      const tally = { candidatas: 0, conversaSeguiu: 0, mesmoEndereco: 0, reenviadas: 0, falhas: 0 };
      for (const row of rows) {
        if (sentNow >= 20) break;
        const m = byWaId.get(row.wa_message_id);
        if (!m) continue;
        const base = { marked: false, chatJid: row.private_chats.jid, sentAt: row.sent_at, status: m.wa_status, gone: Boolean(m.deleted_at || m.hidden_at) };
        if (!needsRedelivery({ ...base, movedOn: false }, Date.now())) continue;
        tally.candidatas += 1;
        // a conversa já seguiu depois desta mensagem? Sim se o cliente escreveu depois, ou se uma mensagem da equipe chegou (entregue/lida).
        // Mensagens da equipe que também não chegaram não contam: todas as que falharam são reenviadas, na ordem
        const { data: later } = await db
          .from('private_messages')
          .select('id')
          .eq('chat_id', row.private_chats.id)
          .gt('sent_at', row.sent_at)
          .is('deleted_at', null)
          .is('hidden_at', null)
          .or('from_me.eq.false,wa_status.gte.3')
          .limit(1);
        if (later?.length) {
          tally.conversaSeguiu += 1;
          continue;
        }
        try {
          const to = await resolveDestination({ jid: row.private_chats.jid, strict: false, cache: this.jidCache, lookup: (phone) => session.sock.onWhatsApp(phone) });
          if (to === row.private_chats.jid) {
            tally.mesmoEndereco += 1; // foi para o endereço certo (ou o WhatsApp não conhece outro): só espera o cliente
            continue;
          }
          await this.redeliverRow(session, row, to);
          await db.from('private_outgoing').update({ error: `Reenviada ao endereço certo do WhatsApp em ${new Date().toISOString()}` }).eq('id', row.id);
          logger.info({ id: row.id, waId: row.wa_message_id, de: row.private_chats.jid, para: to }, 'mensagem privada reenviada ao endereço certo');
          sentNow += 1;
          tally.reenviadas += 1;
          await new Promise((r) => setTimeout(r, 1500));
        } catch (err) {
          tally.falhas += 1;
          logger.warn({ err, id: row.id }, 'falha ao reenviar a mensagem privada ao endereço certo; tenta de novo no próximo ciclo');
        }
      }
      const summary = JSON.stringify(tally);
      if (tally.candidatas && this.redeliverSummary.get(session.instanceId) !== summary) {
        this.redeliverSummary.set(session.instanceId, summary);
        logger.info({ instanceId: session.instanceId, ...tally }, 'mensagens do endereço errado: resumo do ciclo de reenvio');
      }
    }
  }

  /** Envia de novo uma mensagem privada do painel, com o id original, para `to` (texto, contato ou arquivo, citando ou não). */
  private async redeliverRow(session: Session, row: Record<string, unknown> & { wa_message_id: string; created_by: string | null }, to: string) {
    const waId = row.wa_message_id;
    session.outbox.set(waId, await this.senderLabel(row.created_by));
    let quoted: WAMessage | undefined;
    if (row.quoted_message_id) {
      const { data: q } = await db.from('private_messages').select('wa_message_id, from_me, body').eq('id', row.quoted_message_id as string).maybeSingle();
      if (q) quoted = { key: { remoteJid: to, id: q.wa_message_id as string, fromMe: Boolean(q.from_me) }, message: { conversation: (q.body as string) ?? '' } };
    }
    const contextInfo = row.forwarded ? FORWARDED : undefined;
    const type = (row.message_type as string) || 'text';
    const outText = (row.text_to_send as string | null) ?? (row.body as string | null);
    const sock = this.sessions.get(session.instanceId)?.sock ?? session.sock;
    if (type === 'contact') {
      const vcard = (row.text_to_send as string | null) ?? '';
      const name = ((row.media_name as string | null) || vcard.match(/^FN:(.*)$/m)?.[1] || 'Contato').trim();
      await sock.sendMessage(to, { contacts: { displayName: name, contacts: [{ displayName: name, vcard }] } } as AnyMessageContent, { messageId: waId, quoted });
    } else if (row.media_path) {
      const file = await db.storage.from('media').download(row.media_path as string);
      if (file.error || !file.data) throw new Error('Arquivo não encontrado no Storage.');
      const content = await mediaContent(type, Buffer.from(await file.data.arrayBuffer()), (row.media_mime as string | null) ?? 'application/octet-stream', {
        caption: outText ?? undefined,
        fileName: row.media_name as string | null,
        voice: Boolean(row.voice) || forwardedAsVoice(Boolean(row.forwarded), row.media_mime as string | null),
      });
      await sock.sendMessage(to, { ...content, ...(contextInfo ? { contextInfo } : {}) } as AnyMessageContent, { messageId: waId, quoted });
    } else {
      await sock.sendMessage(to, { text: outText as string, ...(contextInfo ? { contextInfo } : {}) }, { messageId: waId, quoted });
    }
    setTimeout(() => session.outbox.delete(waId), 10 * 60_000);
  }

  /** Nome de quem escreveu a mensagem (guardado por 10 minutos: uma consulta a menos no caminho de cada envio). */
  private async senderLabel(userId: string | null): Promise<string> {
    if (!userId) return 'Painel';
    const cached = this.senderNames.get(userId);
    if (cached && Date.now() - cached.at < 10 * 60_000) return cached.name;
    const { data: who } = await db.from('profiles').select('full_name, email').eq('id', userId).maybeSingle();
    const name = (who?.full_name as string) || (who?.email as string) || 'Painel';
    this.senderNames.set(userId, { name, at: Date.now() });
    return name;
  }

  /** Respostas privadas escritas no painel (0069): confere se o número tem WhatsApp e envia. */
  private async processPrivateOutbox(session: Session, me: string) {
    // as mensagens que o banco acabou de avisar (id vindo no próprio aviso) são pegas direto, na ordem do aviso, sem a consulta
    // da fila antes: uma ida ao banco a menos até o envio começar. Em seguida a consulta normal pega o que mais estiver na fila.
    const hinted = this.privateHints.get(session.instanceId) ?? [];
    this.privateHints.delete(session.instanceId);
    if (hinted.length) await this.sendPrivateIds(session, me, hinted);
    const { data, error } = await db
      .from('private_outgoing')
      .select('id')
      .eq('instance_id', session.instanceId)
      .eq('status', 'pending')
      .order('created_at')
      .limit(10);
    if (error) return; // sem o script 0069
    await this.sendPrivateIds(session, me, ((data ?? []) as { id: string }[]).map((r) => r.id));
  }

  /** Reserva e envia as mensagens privadas da fila, uma a uma e na ordem (a reserva evita envio duplicado). */
  private async sendPrivateIds(session: Session, me: string, ids: string[]) {
    for (const id of ids) {
      // picked_at (0203) mede quanto a mensagem esperou na fila; sem o script a coluna não existe e o envio segue sem ela
      const claim = (withPicked: boolean) =>
        db
          .from('private_outgoing')
          .update(withPicked ? { status: 'sending', picked_at: new Date().toISOString() } : { status: 'sending' })
          .eq('id', id)
          .eq('status', 'pending')
          .select('*, private_chats!inner(id, jid, last_message_at)')
          .maybeSingle();
      let claimed = await claim(this.pickedAtColumn);
      if (claimed.error && this.pickedAtColumn && /picked_at/.test(claimed.error.message)) {
        this.pickedAtColumn = false;
        claimed = await claim(false);
      }
      const row = claimed.data;
      if (!row) continue;
      const chat = (row as unknown as { private_chats: { id: string; jid: string; last_message_at: string | null } }).private_chats;
      const waId = generateMessageIDV2(me);
      // tempos de cada etapa (ms), para o log mostrar onde o envio demora: espera na fila, conferência do número, envio, gravação
      const t0 = Date.now();
      const waited = t0 - new Date(row.created_at as string).getTime();
      this.delayStats.record(waited);
      try {
        // o endereço como o WhatsApp conhece (celular brasileiro com ou sem o 9: mandar para o errado não dá erro, só não entrega).
        // Conversa nova confere sempre; com histórico, só os números brasileiros, e o achado fica guardado por conversa
        // (a consulta não se repete a cada mensagem). Ver jid-resolve.ts
        const to = await resolveDestination({
          jid: chat.jid,
          strict: !chat.last_message_at,
          cache: this.jidCache,
          lookup: (phone) => session.sock.onWhatsApp(phone),
        });
        const tChecked = Date.now();
        session.outbox.set(waId, await this.senderLabel((row.created_by as string | null) ?? null));
        // resposta citando uma mensagem (0071)
        let quoted: WAMessage | undefined;
        if (row.quoted_message_id) {
          const { data: q } = await db
            .from('private_messages')
            .select('wa_message_id, from_me, body')
            .eq('id', row.quoted_message_id)
            .maybeSingle();
          if (q) quoted = { key: { remoteJid: to, id: q.wa_message_id as string, fromMe: Boolean(q.from_me) }, message: { conversation: (q.body as string) ?? '' } };
        }
        // "Responder no privado" (0105): cita a mensagem do grupo
        let quotedFrom: string | null = null;
        if (row.quoted_group_message_id) {
          const { data: q } = await db
            .from('messages')
            .select('wa_message_id, sender_jid, sender_name, from_me, body, groups!messages_group_id_fkey!inner(jid, name)')
            .eq('id', row.quoted_group_message_id)
            .maybeSingle();
          const g = (q as { groups?: { jid: string; name: string } } | null)?.groups;
          if (q && g) {
            quoted = {
              key: { remoteJid: g.jid, id: q.wa_message_id as string, fromMe: Boolean(q.from_me), participant: (q.sender_jid as string | null) ?? undefined },
              message: { conversation: (q.body as string) ?? '' },
            };
            quotedFrom = [g.name, q.sender_name as string | null].filter(Boolean).join(' · ');
          }
        }
        const contextInfo = row.forwarded ? FORWARDED : undefined;
        const type = (row.message_type as string) || 'text';
        let sentSeconds: number | null = null;
        // a conexão atual do número (se reconectou, usa a nova) e como reenviar esta mensagem
        const sock = () => this.sessions.get(session.instanceId)?.sock ?? session.sock;
        let resend: () => Promise<WAMessage | undefined>;
        // com a assinatura do usuário (0116), quando houver; sem o script, o texto como foi escrito
        const outText = (row.text_to_send as string | null) ?? (row.body as string | null);
        const caption = outText ?? undefined;
        if (type === 'contact') {
          // contato enviado pelo painel (0182): o cartão (vCard) vem pronto em text_to_send
          const vcard = (row.text_to_send as string | null) ?? '';
          const name = ((row.media_name as string | null) || vcard.match(/^FN:(.*)$/m)?.[1] || 'Contato').trim();
          resend = () => sock().sendMessage(to, { contacts: { displayName: name, contacts: [{ displayName: name, vcard }] } } as AnyMessageContent, { messageId: waId, quoted });
          await resend();
        } else if (row.media_path) {
          // arquivo enviado pelo painel: está no Storage
          const file = await db.storage.from('media').download(row.media_path as string);
          if (file.error || !file.data) throw new Error('Arquivo não encontrado no Storage.');
          const buffer = Buffer.from(await file.data.arrayBuffer());
          const mimetype = (row.media_mime as string | null) ?? 'application/octet-stream';
          const content = await mediaContent(type, buffer, mimetype, { caption, fileName: row.media_name as string | null, voice: Boolean(row.voice) || forwardedAsVoice(Boolean(row.forwarded), row.media_mime as string | null) });
          resend = () => sock().sendMessage(to, { ...content, ...(contextInfo ? { contextInfo } : {}) } as AnyMessageContent, { messageId: waId, quoted });
          const sent = await resend();
          sentSeconds = Number(sent?.message?.audioMessage?.seconds ?? sent?.message?.videoMessage?.seconds) || null;
        } else {
          resend = () => sock().sendMessage(to, { text: outText as string, ...(contextInfo ? { contextInfo } : {}) }, { messageId: waId, quoted });
          await resend();
        }
        // se o WhatsApp recusar a mensagem depois (aviso de erro), o worker reenvia com o mesmo id (guarda por 10 minutos)
        this.resendable.set(waId, { resend, attempts: 0 });
        setTimeout(() => this.resendable.delete(waId), 10 * 60_000);
        const tSent = Date.now();
        const now = new Date().toISOString();
        // texto simples: avisa a tela já (✓ na hora), sem esperar gravar no banco; a linha real a substitui logo depois (aviso do banco, 0205)
        if (type === 'text' && !row.media_path && !row.forwarded && !row.quoted_message_id && !row.quoted_group_message_id && row.body) {
          void sendEarly(
            { supabaseUrl: env.supabaseUrl, serviceKey: env.supabaseServiceRoleKey },
            { outgoingId: id, chatId: chat.id, companyId: session.companyId, waMessageId: waId, body: row.body as string, senderName: session.outbox.get(waId) ?? 'Painel', sentAt: now },
          );
        }
        // marca como enviada e grava na conversa ao mesmo tempo (duas idas ao banco viram uma); o eco do WhatsApp com o mesmo id é ignorado
        const [, { data: ing }] = await Promise.all([
          Promise.resolve(db.from('private_outgoing').update({ status: 'sent', wa_message_id: waId, sent_at: now, error: null }).eq('id', id)),
          db.rpc('ingest_private_message', {
            p_instance_id: session.instanceId,
            p_jid: chat.jid,
            p_phone: phoneFromJid(to),
            p_name: null,
            p_wa_message_id: waId,
            p_from_me: true,
            p_sender_name: session.outbox.get(waId) ?? 'Painel',
            p_message_type: type,
            p_body: type === 'document' && !row.body ? row.media_name : row.body,
            p_sent_at: now,
            p_count_unread: false,
          }),
        ]);
        // o arquivo enviado e a citação já ficam na mensagem gravada
        const sentId = (ing as { message_id?: string } | null)?.message_id;
        // contato enviado (0182): o cartão aparece na conversa como o de um contato recebido
        if (sentId && type === 'contact') {
          const vcard = (row.text_to_send as string | null) ?? '';
          const phone = vcard.match(/waid=(\d+)/)?.[1] ?? vcard.match(/TEL[^:]*:\+?([\d ]+)/)?.[1]?.replace(/\D/g, '') ?? '';
          await db.from('private_messages').update({ contact_cards: [{ name: (row.media_name as string | null) ?? null, phone }] }).eq('id', sentId);
        }
        // encaminhada e citação de um grupo (0105), à parte (sem o script, a mensagem fica sem isso)
        if (sentId && (row.forwarded || quotedFrom)) {
          await db
            .from('private_messages')
            .update({ forwarded: Boolean(row.forwarded), ...(quotedFrom ? { quoted_body: (quoted?.message?.conversation as string) ?? null, quoted_from: quotedFrom } : {}) })
            .eq('id', sentId);
        }
        if (sentId && (row.media_path || row.quoted_message_id)) {
          await db
            .from('private_messages')
            .update({
              ...(row.media_path ? { media_path: row.media_path, media_mime: row.media_mime, media_status: 'stored' } : {}),
              ...(row.quoted_message_id ? { quoted_message_id: row.quoted_message_id } : {}),
            })
            .eq('id', sentId);
          // duração do áudio enviado (0088), à parte
          if (sentSeconds) await db.from('private_messages').update({ media_seconds: Math.round(sentSeconds) }).eq('id', sentId);
        }
        setTimeout(() => session.outbox.delete(waId), 10 * 60_000);
        logger.info(
          { id, ms: { fila: waited, conferirNumero: tChecked - t0, prepararEEnviar: tSent - tChecked, gravar: Date.now() - tSent, total: Date.now() - t0 + waited } },
          'mensagem privada enviada',
        );
      } catch (err) {
        session.outbox.delete(waId);
        logger.warn({ err, id }, 'falha ao enviar mensagem privada');
        await db
          .from('private_outgoing')
          .update({ status: 'failed', error: err instanceof Error ? err.message : String(err) })
          .eq('id', id);
      }
    }
  }

  /**
   * Fotos de perfil dos contatos (0113): as conversas privadas (as mais recentes primeiro) e a agenda
   * do WhatsApp entram na fila das fotos, que só busca quem não foi visto nos últimos 7 dias.
   */
  private async queueContactPhotos(session: Session) {
    if (!(await privateEnabled(session.companyId))) return;
    const [{ data: chats }, { data: contacts }] = await Promise.all([
      db
        .from('private_chats')
        .select('jid')
        .eq('instance_id', session.instanceId)
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .limit(1000),
      db.from('wa_contacts').select('jid').eq('instance_id', session.instanceId).not('name', 'is', null).limit(5000),
    ]);
    session.avatars.add([...(chats ?? []), ...(contacts ?? [])].map((r) => r.jid as string));
  }

  /**
   * "Sincronizar contatos" (0072): pede ao WhatsApp o reenvio completo dos dados sincronizados
   * (a agenda chega pelos eventos contacts.upsert, com os nomes salvos) e completa com os membros
   * de todos os grupos do número (nome que usam no WhatsApp, telefone e LID).
   */
  private async syncContacts(session: Session) {
    const log = logger.child({ instanceId: session.instanceId });
    try {
      if (!(await privateEnabled(session.companyId))) throw new Error('conversas privadas desligadas na empresa');
      try {
        // a agenda (com os nomes salvos) fica na coleção critical_unblock_low. Sem apagar a versão
        // guardada, o WhatsApp só manda as mudanças desde a última vez (e a agenda inteira veio uma
        // vez só, no pareamento); sem versão, ele manda a coleção completa de novo
        await session.sock.authState.keys.set({ 'app-state-sync-version': { critical_unblock_low: null } });
        await session.sock.resyncAppState(['critical_unblock_low'], true);
        await session.sock.resyncAppState(ALL_WA_PATCH_NAMES.filter((n) => n !== 'critical_unblock_low'), false);
      } catch (err) {
        log.warn({ err }, 'o WhatsApp não reenviou a agenda (segue com os membros dos grupos)');
      }
      // membros de todos os grupos do número: telefone, LID e o nome conhecido
      const groups = await session.sock.groupFetchAllParticipating();
      const { data: known } = await db
        .from('group_participants')
        .select('jid, name, groups!inner(instance_id)')
        .eq('groups.instance_id', session.instanceId)
        .not('name', 'is', null);
      const nameOf = new Map(((known ?? []) as { jid: string; name: string }[]).map((r) => [r.jid, r.name]));
      const people = new Map<string, { id: string; lid?: string; phoneNumber?: string; notify?: string }>();
      for (const g of Object.values(groups)) {
        for (const p of g.participants ?? []) {
          if (this.isMe(session, p.id)) continue;
          const notify = p.notify ?? nameOf.get(p.id) ?? undefined;
          people.set(p.id, { id: p.id, lid: p.lid ?? undefined, phoneNumber: p.phoneNumber ?? undefined, notify });
        }
      }
      await saveContacts(session.instanceId, session.companyId, [...people.values()]);
      // dá um tempo para a agenda reenviada terminar de gravar e conta
      await new Promise((r) => setTimeout(r, 8000));
      const { count } = await db.from('wa_contacts').select('jid', { count: 'exact', head: true }).eq('instance_id', session.instanceId);
      await this.updateInstance(session.instanceId, {
        contacts_sync_status: 'done',
        contacts_synced_at: new Date().toISOString(),
        contacts_count: count ?? 0,
      });
      log.info({ contacts: count, groupMembers: people.size }, 'contatos sincronizados sob demanda');
      void this.queueContactPhotos(session).catch((err) => log.warn({ err }, 'fotos dos contatos'));
      // com os números dos LIDs em mãos, revisa de novo quem é cliente e quem é da equipe (0076)
      const { data: recalc, error: recalcError } = await recalcSenders(session.companyId);
      if (recalcError) log.warn({ err: recalcError.message }, 'não foi possível revisar as mensagens');
      else log.info({ recalc }, 'mensagens revisadas: cliente × equipe');
    } catch (err) {
      log.warn({ err }, 'falha ao sincronizar os contatos');
      await this.updateInstance(session.instanceId, { contacts_sync_status: 'failed' }).catch(() => {});
    }
  }

  /**
   * Como ownMessageId, mas espera a mensagem ser gravada: o aviso de "enviada"/"entregue" do WhatsApp pode chegar antes
   * de a própria mensagem entrar no banco (mensagem enviada pelo painel), e o tique se perdia.
   */
  private async ownMessageIdWaiting(session: Session, groupJid: string, waId: string): Promise<{ id: string; groupId: string } | null> {
    for (const wait of [0, 1500, 5000, 15000]) {
      if (wait) await new Promise((r) => setTimeout(r, wait));
      const found = await this.ownMessageId(session, groupJid, waId);
      if (found) return found;
    }
    return null;
  }

  /** Mensagem do número conectado neste grupo, pelo id do WhatsApp. */
  private async ownMessageId(session: Session, groupJid: string, waId: string): Promise<{ id: string; groupId: string } | null> {
    const group = await this.getGroup(session, groupJid);
    const { data } = await db.from('messages').select('id').eq('group_id', group.id).eq('wa_message_id', waId).maybeSingle();
    return data ? { id: data.id as string, groupId: group.id } : null;
  }

  /** Status geral da mensagem (2 enviada, 3 entregue, 4 lida, 5 reproduzida): só avança. */
  private async saveWaStatus(session: Session, groupJid: string, waId: string, status: number) {
    const target = await this.ownMessageIdWaiting(session, groupJid, waId);
    if (!target) return;
    await db.from('messages').update({ wa_status: status }).eq('id', target.id).or(`wa_status.is.null,wa_status.lt.${status}`);
  }

  /** Confirmação de uma pessoa: entregue e/ou lida (ouvida conta como lida). */
  private async saveReceipt(
    session: Session,
    groupJid: string,
    waId: string,
    receipt: { userJid?: string | null; receiptTimestamp?: unknown; readTimestamp?: unknown; playedTimestamp?: unknown },
  ) {
    const target = await this.ownMessageIdWaiting(session, groupJid, waId);
    if (!target || !receipt.userJid || this.isMe(session, receipt.userJid)) return;
    const iso = (t: unknown) => (toSeconds(t) > 0 ? new Date(toSeconds(t) * 1000).toISOString() : null);
    const read = iso(receipt.readTimestamp) ?? iso(receipt.playedTimestamp);
    const row: Record<string, unknown> = {
      message_id: target.id,
      company_id: session.companyId,
      group_id: target.groupId,
      user_jid: jidNormalizedUser(receipt.userJid),
    };
    const delivered = iso(receipt.receiptTimestamp) ?? read;
    if (delivered) row.delivered_at = delivered;
    if (read) row.read_at = read;
    const { error } = await db.from('message_receipts').upsert(row, { onConflict: 'message_id,user_jid' });
    if (error) logger.warn({ err: error.message }, 'falha ao gravar a confirmação');
  }

  /** Dados comuns de uma mensagem de grupo (remetente, equipe, horário). */
  /** A última mensagem do grupo que conta (da equipe ou do cliente pedindo algo) foi da equipe? */
  /**
   * A mensagem responde (cita) uma mensagem da equipe? Ex.: o cliente responde ao arquivo que a
   * atendente mandou com "Obrigado @Fulana": o assunto está encerrado, mesmo com outra mensagem dele
   * no meio.
   */
  private async quotedIsTeam(session: Session, msg: WAMessage): Promise<boolean> {
    const quote = quotedAuthor(msg.message);
    if (!quote) return false;
    if (this.isMe(session, quote.participant)) return true;
    const group = msg.key.remoteJid ? session.groupCache.get(msg.key.remoteJid) : undefined;
    if (group) {
      const { data } = await db.from('messages').select('from_team').eq('group_id', group.id).eq('wa_message_id', quote.id).maybeSingle();
      if (data) return Boolean(data.from_team);
    }
    return Boolean(await findTeamMember(session.companyId, quote.participant, null));
  }

  private async lastWasTeam(session: Session, msg: WAMessage): Promise<boolean> {
    const group = msg.key.remoteJid ? session.groupCache.get(msg.key.remoteJid) : undefined;
    if (!group) return false;
    const { data } = await db
      .from('messages')
      .select('from_team')
      .eq('group_id', group.id)
      .eq('ignored_as_last', false)
      // pula os agradecimentos anteriores do cliente ("ok" e depois "obrigada"): contam como encerrados
      .or('from_team.eq.true,opens_pending.eq.true')
      .lt('sent_at', new Date(toSeconds(msg.messageTimestamp) * 1000).toISOString())
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    return Boolean(data?.from_team);
  }

  /**
   * Telefone (como jid @s.whatsapp.net) de quem aparece só pelo LID: primeiro o próprio WhatsApp
   * (relação LID → número guardada pela conexão), depois a lista de membros do grupo.
   */
  private async phoneJidForLid(session: Session, groupJid: string | null | undefined, jid: string | null): Promise<string | null> {
    if (!jid || !jid.endsWith('@lid')) return null;
    const known = session.lidPhones.get(jid);
    if (known) return known;
    // sem número da última vez: só o próprio WhatsApp (em memória) por alguns minutos, sem ir ao banco
    const missAt = session.lidMisses?.get(jid);
    const recentMiss = Boolean(missAt && Date.now() - missAt < 5 * 60_000);
    let phoneJid: string | null = null;
    try {
      const pn = await (
        session.sock as unknown as { signalRepository?: { lidMapping?: { getPNForLID(l: string): Promise<string | null> } } }
      ).signalRepository?.lidMapping?.getPNForLID(jid);
      if (pn) phoneJid = jidNormalizedUser(pn);
    } catch {
      /* sem a relação no aparelho */
    }
    if (!phoneJid && groupJid && !recentMiss) {
      const group = session.groupCache.get(groupJid);
      if (group) {
        const { data } = await db
          .from('group_participants')
          .select('phone, name')
          .eq('group_id', group.id)
          .or(`jid.eq.${jid},lid.eq.${jid}`)
          .not('phone', 'is', null)
          .limit(1)
          .maybeSingle();
        if (data?.phone) phoneJid = `${data.phone}@s.whatsapp.net`;
        if (data?.name) session.lidNames.set(jid, data.name as string);
      }
    }
    if (!phoneJid && !recentMiss) {
      // contatos do WhatsApp (0069/0073): a agenda e os membros de todos os grupos guardam o LID com o número
      const { data } = await db
        .from('wa_contacts')
        .select('phone')
        .eq('instance_id', session.instanceId)
        .or(`jid.eq.${jid},lid.eq.${jid}`)
        .not('phone', 'is', null)
        .limit(1)
        .maybeSingle();
      if (data?.phone) phoneJid = `${data.phone}@s.whatsapp.net`;
    }
    // só guarda o que achou: sem número, tenta de novo quando a lista de membros for atualizada
    if (phoneJid) {
      session.lidPhones.set(jid, phoneJid);
      session.lidMisses?.delete(jid);
    } else {
      (session.lidMisses ??= new Map()).set(jid, Date.now());
    }
    return phoneJid;
  }

  private async describeMessage(session: Session, msg: WAMessage, content: { type: string; body: string | null }) {
    const fromMe = Boolean(msg.key.fromMe);
    // o remetente costuma vir em key.participant; mensagens reenviadas depois de falha na decodificação
    // e parte do histórico o trazem só em msg.participant ou em key.participantAlt (0078)
    const keyAlt = (msg.key as { participantAlt?: string }).participantAlt ?? null;
    const participant = fromMe
      ? jidNormalizedUser(session.sock.user?.id)
      : (msg.key.participant || msg.participant || keyAlt || null);
    if (!fromMe && !participant && msg.key.remoteJid?.endsWith('@g.us')) {
      logger.warn({ id: msg.key.id, group: msg.key.remoteJid }, 'mensagem de grupo sem remetente');
    }
    // remetente só com LID (identificador interno, sem o número): descobre o telefone para
    // reconhecer a equipe e mostrar nome/telefone na conversa
    const participantAlt =
      (keyAlt && keyAlt !== participant ? keyAlt : null) ??
      (fromMe ? null : await this.phoneJidForLid(session, msg.key.remoteJid, participant));
    // outro número conectado da empresa no mesmo grupo: é a empresa, mesmo sem cadastro em Pessoas
    const company = fromMe ? null : await findCompanyNumber(session.companyId, participant, participantAlt);
    const registered = fromMe || company ? null : await findTeamMember(session.companyId, participant, participantAlt);
    // assinada com o nome de alguém da equipe ("*Nome:*"): é da equipe, mesmo vindo de um número não cadastrado
    const member = registered ?? (fromMe || company ? null : await findSignedMember(session.companyId, content.body));
    const team = fromMe || Boolean(company) || Boolean(member);
    const settings = await getSettings(session.companyId);
    return {
      fromMe,
      participant,
      member,
      fromTeam: team,
      senderPhone: phoneFromJid(participant) ?? phoneFromJid(participantAlt),
      senderName: fromMe
        ? (session.outbox.get(msg.key.id ?? '') ?? session.sock.user?.name ?? 'Número conectado')
        : (company?.name ?? member?.name ?? msg.pushName ?? session.lidNames.get(participant ?? '') ?? null),
      sentAtSeconds: toSeconds(msg.messageTimestamp),
      opensPending: !(
        // recebida antes da data de corte das pendências (0187): não pede resposta
        (settings.pending_ignore_before ? toSeconds(msg.messageTimestamp) * 1000 < new Date(settings.pending_ignore_before).getTime() : false) ||
        (settings.ignore_acknowledgements &&
        (isAcknowledgement(content.type, content.body, settings.ignore_phrases) ||
          // o cliente só informa ("sem movimentação, escritório acompanhando"): não pede resposta
          (!team && isInformational(content.type, content.body)) ||
          // agradecimento/confirmação logo depois da equipe: encerra o assunto (só volta a pedir
          // resposta se vier pergunta, pedido ou dúvida)
          (!team &&
            isThanksAfterTeam(content.type, content.body) &&
            // respondendo (citando) uma mensagem da equipe, ou logo depois da equipe
            ((await this.quotedIsTeam(session, msg)) || (await this.lastWasTeam(session, msg))))))
      ),
      // figurinha/emoji do cliente não conta como a última mensagem dele
      ignoredAsLast:
        !team && settings.ignore_stickers_emoji !== false && isStickerOrEmoji(content.type, content.body),
      // \fechamento: encerra a conversa (marcado no envio pelo painel ou reconhecido pelo texto)
      closes:
        team &&
        (session.closingOutbox.has(msg.key.id ?? '') ||
          isClosingMessage(content.body, await closingTemplate(session.companyId))),
    };
  }

  // -------------------------------------------------------------------
  // Importação do histórico
  // -------------------------------------------------------------------

  private enqueueHistory(session: Session, messages: WAMessage[]) {
    if (!session.history) {
      session.history = {
        queue: Promise.resolve(),
        imported: 0,
        touchedGroups: new Set(),
        liveSince: new Date().toISOString(),
        finishTimer: null,
      };
    }
    const h = session.history;
    if (h.finishTimer) clearTimeout(h.finishTimer);
    h.queue = h.queue
      .then(() => this.importHistoryBatch(session, messages))
      .catch((err) => logger.error({ err }, 'falha ao importar lote do histórico'))
      .finally(() => {
        if (h.finishTimer) clearTimeout(h.finishTimer);
        h.finishTimer = setTimeout(() => {
          h.queue = h.queue.then(() => this.finishHistory(session)).catch((err) =>
            logger.error({ err }, 'falha ao concluir a importação do histórico'),
          );
        }, HISTORY_IDLE_MS);
      });
  }

  private async importHistoryBatch(session: Session, messages: WAMessage[]) {
    const settings = await getSettings(session.companyId);
    if (settings.history_import_days <= 0 || session.stopped) return;
    const cutoff = Date.now() / 1000 - settings.history_import_days * 86400;

    // conversas privadas do período (0069; só com o módulo ligado na empresa)
    const privates = messages.filter((m) => isPrivateJid(m.key.remoteJid) && m.message && toSeconds(m.messageTimestamp) >= cutoff);
    if (privates.length && (await privateEnabled(session.companyId))) {
      for (const m of privates) await this.handlePrivateMessage(session, m, true);
      logger.info({ messages: privates.length }, 'histórico das conversas privadas importado');
    }

    // só grupos já sincronizados, monitorados e ativos (não cria grupos de que o número já saiu)
    await session.groupsReady;
    const groups = (check(
      await db
        .from('groups')
        .select('id, jid')
        .eq('instance_id', session.instanceId)
        .eq('monitored', true)
        .is('removed_at', null),
      'history groups',
    ) ?? []) as { id: string; jid: string }[];
    const groupByJid = new Map(groups.map((g) => [g.jid, g.id]));

    const rows: Record<string, unknown>[] = [];
    for (const msg of messages) {
      const jid = msg.key.remoteJid;
      if (!jid || !msg.key.id || !msg.message) continue;
      const groupId = groupByJid.get(jid);
      if (!groupId) continue;
      if (toSeconds(msg.messageTimestamp) < cutoff) continue;
      const content = extractContent(msg.message);
      if (!content) continue;

      const d = await this.describeMessage(session, msg, content);
      rows.push({
        group_id: groupId,
        wa_message_id: msg.key.id,
        sender_jid: d.participant,
        sender_phone: d.senderPhone,
        sender_name: d.senderName,
        from_me: d.fromMe,
        from_team: d.fromTeam,
        team_member_id: d.member?.id ?? null,
        message_type: content.type,
        body: content.body,
        sent_at: new Date(d.sentAtSeconds * 1000).toISOString(),
        opens_pending: d.opensPending && !d.ignoredAsLast,
        ignored_as_last: d.ignoredAsLast,
        closes_conversation: d.closes,
      });
    }
    if (!rows.length) return;

    const h = session.history!;
    if (h.imported === 0) {
      await this.updateInstance(session.instanceId, {
        history_status: 'importing',
        history_imported: 0,
        history_started_at: new Date().toISOString(),
        history_finished_at: null,
      });
    }

    for (let i = 0; i < rows.length; i += HISTORY_BATCH) {
      const chunk = rows.slice(i, i + HISTORY_BATCH);
      // mensagens já existentes são ignoradas; retorna só as inseridas
      const inserted = (check(
        await db
          .from('messages')
          .upsert(chunk, { onConflict: 'group_id,wa_message_id', ignoreDuplicates: true })
          .select('group_id'),
        'history insert',
      ) ?? []) as { group_id: string }[];
      for (const r of inserted) h.touchedGroups.add(r.group_id);
      h.imported += inserted.length;
    }
    // citações das respostas importadas (0090)
    for (const msg of messages) {
      const groupId = msg.key.remoteJid ? groupByJid.get(msg.key.remoteJid) : undefined;
      if (!groupId || !msg.key.id || !quoteOf(msg.message)) continue;
      const { data: row } = await db.from('messages').select('id').eq('group_id', groupId).eq('wa_message_id', msg.key.id).maybeSingle();
      if (row) await this.saveQuote(row.id as string, msg);
    }
    // respostas citando mensagens gravadas sem remetente: a citação diz quem as escreveu (0080)
    for (const msg of messages) {
      const groupId = msg.key.remoteJid ? groupByJid.get(msg.key.remoteJid) : undefined;
      if (groupId && quotedAuthor(msg.message)) await this.identifyByQuote(session, groupId, msg).catch(() => {});
    }
    // mensagens já gravadas sem remetente: completa com o que veio agora (0078)
    const senders = rows
      .filter((r) => r.sender_jid && !r.from_me)
      .map((r) => ({ group_id: r.group_id, wa_message_id: r.wa_message_id, jid: r.sender_jid, phone: r.sender_phone, name: r.sender_name }));
    if (senders.length) {
      const { data: filled, error } = await db.rpc('fill_message_senders', { p_rows: senders });
      if (!error && (filled as number) > 0) {
        h.sendersFilled = (h.sendersFilled ?? 0) + (filled as number);
        logger.info({ filled }, 'remetentes completados em mensagens antigas');
      }
    }
    await this.updateInstance(session.instanceId, { history_imported: h.imported });
    logger.info({ instanceId: session.instanceId, total: h.imported }, 'histórico importado (parcial)');
  }

  /** Recalcula tempos de resposta e situação dos grupos que receberam histórico. */
  private async finishHistory(session: Session) {
    const h = session.history;
    if (!h) return;
    session.history = null;
    if (h.sendersFilled) {
      // remetentes completados: revisa quem é cliente e quem é da equipe (0076)
      const { error } = await recalcSenders(session.companyId);
      if (error) logger.warn({ err: error.message }, 'não foi possível revisar as mensagens');
    }
    if (h.imported === 0) return;

    for (const groupId of h.touchedGroups) {
      const { error } = await db.rpc('rebuild_group_state', { p_group_id: groupId, p_live_since: h.liveSince });
      if (error) logger.error({ error: error.message, groupId }, 'falha ao recalcular grupo');
      session.groupCache.clear();
    }
    await this.updateInstance(session.instanceId, {
      history_status: 'done',
      history_imported: h.imported,
      history_finished_at: new Date().toISOString(),
    });
    logger.info({ instanceId: session.instanceId, total: h.imported, groups: h.touchedGroups.size }, 'histórico importado');
  }
}
