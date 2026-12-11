/**
 * Validação da configuração do chatbot de atendimento (0240): primeira mensagem, textos, tempos e opções do menu.
 * Sem dependências, para as ações do servidor e os testes usarem o mesmo código.
 */
import type { Validation } from './automation-rules.ts';

export type ChatbotMenuStyle = 'numbered' | 'poll';

export const MENU_STYLE_LABEL: Record<ChatbotMenuStyle, string> = {
  numbered: 'Lista numerada (o cliente digita o número)',
  poll: 'Enquete do WhatsApp (o cliente toca na opção)',
};

export type ChatbotOptionKind = 'sector' | 'message' | 'human';

export type ChatbotOptionValue = {
  /** presente nas opções que já existem (para manter o histórico dos direcionamentos) */
  id: string | null;
  label: string;
  kind: ChatbotOptionKind;
  sectorId: string | null;
  reply: string;
  enabled: boolean;
};

export type ChatbotValues = {
  enabled: boolean;
  menuStyle: ChatbotMenuStyle;
  welcomeMessage: string;
  menuPrompt: string;
  invalidMessage: string;
  handoffMessage: string;
  resetHours: number;
  maxInvalid: number;
  options: ChatbotOptionValue[];
};

export type ChatbotInput = Partial<Record<keyof ChatbotValues, unknown>> & Record<string, unknown>;

export const MAX_OPTIONS = 9; // o cliente responde com um só dígito
const MAX_TEXT = 1000;
const MAX_LABEL = 80;
const UUID = /^[0-9a-f-]{36}$/i;

export const KIND_LABEL: Record<ChatbotOptionKind, string> = {
  sector: 'Direcionar para um setor',
  message: 'Responder com uma mensagem',
  human: 'Chamar um atendente',
};

export const DEFAULTS = {
  welcomeMessage: 'Olá, {nome}! 👋 Seja bem-vindo(a). Eu sou o assistente virtual e vou direcionar o seu atendimento.',
  menuPrompt: 'Com qual setor você quer falar? Responda com o número da opção:',
  invalidMessage: 'Não entendi sua resposta. 😅 Responda apenas com o número de uma das opções:',
  handoffMessage: 'Certo! Já avisamos o setor {setor}. Em instantes alguém vai continuar o seu atendimento.',
  resetHours: 12,
  maxInvalid: 2,
} as const;

export const emptyOption = (): ChatbotOptionValue => ({ id: null, label: '', kind: 'sector', sectorId: null, reply: '', enabled: true });

function text(raw: unknown, name: string, opts: { required?: boolean } = {}): Validation<string> {
  if (raw === undefined || raw === null) return opts.required ? { ok: false, error: `Preencha ${name}.` } : { ok: true, value: '' };
  if (typeof raw !== 'string') return { ok: false, error: `Valor inválido em ${name}.` };
  const v = raw.trim();
  if (opts.required && !v) return { ok: false, error: `Preencha ${name}.` };
  if (v.length > MAX_TEXT) return { ok: false, error: `${name[0]!.toUpperCase()}${name.slice(1)} passa de ${MAX_TEXT} caracteres.` };
  return { ok: true, value: v };
}

function int(raw: unknown, name: string, min: number, max: number): Validation<number> {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) return { ok: false, error: `${name} precisa ser um número inteiro de ${min} a ${max}.` };
  return { ok: true, value: n };
}

export function validateOptions(raw: unknown): Validation<ChatbotOptionValue[]> {
  if (!Array.isArray(raw)) return { ok: false, error: 'Informe as opções do menu.' };
  const options: ChatbotOptionValue[] = [];
  for (const item of raw) {
    const o = (item ?? {}) as Record<string, unknown>;
    const label = typeof o.label === 'string' ? o.label.trim() : '';
    if (!label) return { ok: false, error: 'Toda opção precisa de um texto (é o que o cliente vê no menu).' };
    if (label.length > MAX_LABEL) return { ok: false, error: `O texto de uma opção passa de ${MAX_LABEL} caracteres.` };
    const kind = o.kind;
    if (kind !== 'sector' && kind !== 'message' && kind !== 'human') return { ok: false, error: `Tipo inválido na opção "${label}".` };
    const sectorId = typeof o.sectorId === 'string' && o.sectorId ? o.sectorId : null;
    if (sectorId && !UUID.test(sectorId)) return { ok: false, error: `Setor inválido na opção "${label}".` };
    if (kind === 'sector' && !sectorId) return { ok: false, error: `Escolha o setor da opção "${label}".` };
    const reply = text(o.reply, `a mensagem da opção "${label}"`, { required: kind === 'message' });
    if (!reply.ok) return reply;
    const id = typeof o.id === 'string' && UUID.test(o.id) ? o.id : null;
    options.push({ id, label, kind, sectorId: kind === 'sector' ? sectorId : null, reply: reply.value, enabled: o.enabled !== false });
  }
  if (options.length > MAX_OPTIONS) return { ok: false, error: `No máximo ${MAX_OPTIONS} opções.` };
  const seen = new Set<string>();
  for (const o of options) {
    const key = o.label.toLowerCase();
    if (seen.has(key)) return { ok: false, error: `A opção "${o.label}" está repetida.` };
    seen.add(key);
  }
  return { ok: true, value: options };
}

export function validateChatbot(input: ChatbotInput): Validation<ChatbotValues> {
  if (typeof input.enabled !== 'boolean') return { ok: false, error: 'Informe se o chatbot está ligado.' };
  const menuStyle = input.menuStyle === undefined ? 'numbered' : input.menuStyle;
  if (menuStyle !== 'numbered' && menuStyle !== 'poll') return { ok: false, error: 'Estilo do menu inválido.' };
  const welcome = text(input.welcomeMessage, 'a primeira mensagem', { required: true });
  if (!welcome.ok) return welcome;
  const prompt = text(input.menuPrompt, 'o texto acima do menu', { required: true });
  if (!prompt.ok) return prompt;
  const invalid = text(input.invalidMessage, 'a mensagem de resposta não entendida', { required: true });
  if (!invalid.ok) return invalid;
  const handoff = text(input.handoffMessage, 'a mensagem de direcionamento', { required: true });
  if (!handoff.ok) return handoff;
  const reset = int(input.resetHours, 'O prazo para recomeçar (horas)', 1, 168);
  if (!reset.ok) return reset;
  const maxInvalid = int(input.maxInvalid, 'O limite de respostas não entendidas', 1, 5);
  if (!maxInvalid.ok) return maxInvalid;
  const options = validateOptions(input.options);
  if (!options.ok) return options;
  // ligar sem nenhuma opção ativa deixaria o robô sem o que oferecer
  if (input.enabled && !options.value.some((o) => o.enabled)) return { ok: false, error: 'Para ligar o chatbot, cadastre ao menos uma opção ligada no menu.' };
  return {
    ok: true,
    value: {
      enabled: input.enabled,
      menuStyle,
      welcomeMessage: welcome.value,
      menuPrompt: prompt.value,
      invalidMessage: invalid.value,
      handoffMessage: handoff.value,
      resetHours: reset.value,
      maxInvalid: maxInvalid.value,
      options: options.value,
    },
  };
}

/** Como o cliente vai ver a primeira mensagem (prévia da tela; igual à do worker, com {nome} de exemplo). */
export function previewMenu(v: Pick<ChatbotValues, 'welcomeMessage' | 'menuPrompt' | 'options'>, name = 'Maria'): string {
  const welcome = v.welcomeMessage.replaceAll('{nome}', name).trim();
  const lines = v.options.filter((o) => o.enabled && o.label.trim()).map((o, i) => `${i + 1} - ${o.label.trim()}`);
  return [welcome, '', v.menuPrompt.trim(), '', ...lines].join('\n');
}
