import type { ChatbotOption, ChatbotSender, ChatbotSettings, ChatbotStore } from './types.js';

type Log = { info: (o: unknown, m?: string) => void; warn: (o: unknown, m?: string) => void; error: (o: unknown, m?: string) => void };

export type ChatbotMessage = {
  companyId: string;
  instanceId: string;
  chatId: string;
  jid: string;
  clientName: string | null;
  /** texto da mensagem; null quando não é texto (áudio, imagem, arquivo...) */
  text: string | null;
  sentAt: Date;
};

const HOUR = 3_600_000;

/** Texto sem acento/caixa/pontuação, para comparar a resposta digitada com as opções. */
export function normalizeAnswer(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Qual opção o texto escolhe: "1", "2"... ou o texto da opção. -1 se nenhuma. */
export function matchOption(text: string, options: ChatbotOption[]): number {
  const t = normalizeAnswer(text);
  if (!t) return -1;
  if (/^\d{1,2}$/.test(t)) {
    const n = Number(t);
    return n >= 1 && n <= options.length ? n - 1 : -1;
  }
  return options.findIndex((o) => normalizeAnswer(o.label) === t);
}

/** O cliente pediu o menu de novo ("menu", "0", "voltar", "inicio"). */
export function asksForMenu(text: string): boolean {
  const t = normalizeAnswer(text);
  return t === '0' || t === 'menu' || t === 'voltar' || t === 'inicio' || t === 'ajuda';
}

/** Troca {nome} e {setor} no texto configurado. */
export function fillVars(template: string, vars: { nome?: string | null; setor?: string | null }): string {
  const first = (vars.nome ?? '').trim().split(/\s+/)[0] ?? '';
  return template.replaceAll('{nome}', first).replaceAll('{setor}', vars.setor ?? '').replace(/[ \t]+\n/g, '\n').trim();
}

/** A lista numerada que faz o papel dos botões. */
export function menuText(prompt: string, options: ChatbotOption[]): string {
  return [prompt.trim(), '', ...options.map((o, i) => `*${i + 1}* - ${o.label}`)].join('\n');
}

export function createChatbot(deps: { store: ChatbotStore; sender: ChatbotSender; logger: Log; now?: () => Date }) {
  const { store, sender, logger } = deps;
  const now = deps.now ?? (() => new Date());

  const send = (m: ChatbotMessage, text: string) => sender.sendText({ instanceId: m.instanceId, jid: m.jid, text });

  /** Envia o menu: lista numerada no texto, ou enquete (o cliente toca na opção). */
  async function sendMenu(m: ChatbotMessage, s: ChatbotSettings, kind: 'welcome' | 'invalid' | 'again') {
    const welcome = kind === 'welcome' ? fillVars(s.welcomeMessage, { nome: m.clientName }) : '';
    if (s.menuStyle === 'poll') {
      const lead = kind === 'invalid' ? s.invalidMessage.trim() : welcome;
      if (lead) await send(m, lead);
      const poll = await sender.sendPoll({ instanceId: m.instanceId, jid: m.jid, question: s.menuPrompt.trim(), options: s.options.map((o) => o.label) });
      await store.savePoll({ pollWaId: poll.id, companyId: m.companyId, chatId: m.chatId, instanceId: m.instanceId, jid: m.jid, optionIds: s.options.map((o) => o.id), message: poll.message });
      return;
    }
    const body = kind === 'invalid' ? menuText(s.invalidMessage, s.options) : menuText(s.menuPrompt, s.options);
    await send(m, welcome ? `${welcome}\n\n${body}` : body);
  }

  async function sendWelcome(m: ChatbotMessage, s: ChatbotSettings) {
    await sendMenu(m, s, 'welcome');
    await store.saveSession({ chatId: m.chatId, companyId: m.companyId, status: 'menu', invalidCount: 0, at: now() });
  }

  async function handoff(m: ChatbotMessage, s: ChatbotSettings, option: ChatbotOption | null) {
    const sector = option?.sectorName ?? null;
    const base = option?.reply.trim() || s.handoffMessage;
    await send(m, fillVars(base, { nome: m.clientName, setor: sector ?? 'responsável' }));
    await store.saveSession({ chatId: m.chatId, companyId: m.companyId, status: 'handoff', invalidCount: 0, option, at: now() });
    await store
      .createHandoffAlert({
        companyId: m.companyId,
        instanceId: m.instanceId,
        chatId: m.chatId,
        sectorId: option?.sectorId ?? null,
        title: sector ? `Chatbot: cliente aguarda o setor ${sector}` : 'Chatbot: cliente pediu um atendente',
        description: `${m.clientName ?? 'Um cliente'} escolheu "${option?.label ?? 'falar com um atendente'}" no atendimento automático.`,
      })
      .catch((err) => logger.warn({ err }, 'falha ao avisar o setor do direcionamento do chatbot'));
    logger.info({ chat: m.chatId, option: option?.label ?? null }, 'chatbot direcionou a conversa');
  }

  /**
   * Uma mensagem nova de um cliente em conversa privada. Devolve true quando o robô respondeu.
   * Desligado (ou sem configuração) não faz nada.
   */
  async function handleMessage(m: ChatbotMessage): Promise<boolean> {
    const s = await store.getSettings(m.companyId);
    if (!s || !s.enabled || s.options.length === 0) return false;

    // já há uma pessoa atendendo: o robô não se mete
    const chat = await store.getChatState(m.chatId);
    if (chat?.assignedTo && !chat.closedAt) return false;

    const session = await store.getSession(m.chatId);
    const expired = !session || now().getTime() - session.updatedAt.getTime() >= s.resetHours * HOUR;
    if (session?.status === 'handoff' && !expired) return false; // já direcionada: aguarda o atendente
    if (expired) {
      await sendWelcome(m, s);
      return true;
    }

    // conversa no menu: lê a escolha
    const text = m.text?.trim() ?? '';
    if (text && asksForMenu(text)) {
      await sendMenu(m, s, 'again');
      await store.saveSession({ chatId: m.chatId, companyId: m.companyId, status: 'menu', invalidCount: 0, at: now() });
      return true;
    }
    const index = text ? matchOption(text, s.options) : -1;
    if (index < 0) {
      const invalid = (session?.invalidCount ?? 0) + 1;
      if (invalid > s.maxInvalid) {
        await handoff(m, s, null);
        return true;
      }
      await sendMenu(m, s, 'invalid');
      await store.saveSession({ chatId: m.chatId, companyId: m.companyId, status: 'menu', invalidCount: invalid, at: now() });
      return true;
    }

    return choose(m, s, s.options[index]!);
  }

  /** A opção escolhida (digitada ou tocada na enquete). */
  async function choose(m: ChatbotMessage, s: ChatbotSettings, option: ChatbotOption): Promise<boolean> {
    if (option.kind === 'message') {
      // resposta personalizada; o menu continua aberto
      const reply = fillVars(option.reply || option.label, { nome: m.clientName });
      if (s.menuStyle === 'poll') {
        await send(m, reply);
        await sendMenu(m, s, 'again');
      } else {
        await send(m, [reply, '', 'Para ver as opções de novo, responda *0*.'].join('\n'));
      }
      await store.saveSession({ chatId: m.chatId, companyId: m.companyId, status: 'menu', invalidCount: 0, option, at: now() });
      return true;
    }
    await handoff(m, s, option);
    return true;
  }

  /** Voto numa enquete do menu (já decifrado): índice da opção tocada. Devolve true quando o robô respondeu. */
  async function handleVote(v: { pollWaId: string; optionIndex: number; voterName: string | null }): Promise<boolean> {
    const poll = await store.getPoll(v.pollWaId);
    if (!poll) return false;
    const s = await store.getSettings(poll.companyId);
    if (!s || !s.enabled || s.options.length === 0) return false;
    const chat = await store.getChatState(poll.chatId);
    if (chat?.assignedTo && !chat.closedAt) return false;
    const m: ChatbotMessage = { companyId: poll.companyId, instanceId: poll.instanceId, chatId: poll.chatId, jid: poll.jid, clientName: v.voterName, text: null, sentAt: now() };
    const session = await store.getSession(poll.chatId);
    const expired = !session || now().getTime() - session.updatedAt.getTime() >= s.resetHours * HOUR;
    if (expired) {
      await sendWelcome(m, s);
      return true;
    }
    if (session.status !== 'menu') return false; // já direcionada: o voto antigo não vale
    const optionId = poll.optionIds[v.optionIndex];
    const option = s.options.find((o) => o.id === optionId);
    if (!option) return false; // o menu mudou depois da enquete: o cliente vota de novo na próxima
    return choose(m, s, option);
  }

  return { handleMessage, handleVote };
}

export type ChatbotService = ReturnType<typeof createChatbot>;
