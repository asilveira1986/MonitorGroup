import type { proto } from 'baileys';

/**
 * Mensagens de template e interativas (WhatsApp Business: avisos, botões, listas, carrossel) e as
 * respostas a elas. O WhatsApp manda o texto em partes (título, corpo, rodapé, botões); aqui vira um
 * texto só para mostrar na conversa:
 *
 *   *Título*
 *   Corpo do aviso
 *   _Rodapé_
 *   🔘 Botão de resposta
 *   🔗 Abrir site: https://…
 *   📞 Ligar: +55…
 */
export const TEMPLATE_TYPES = new Set<string>([
  'templateMessage',
  'interactiveMessage',
  'buttonsMessage',
  'listMessage',
  'templateButtonReplyMessage',
  'buttonsResponseMessage',
  'listResponseMessage',
  'interactiveResponseMessage',
]);

const clean = (s: string | null | undefined) => (s ?? '').trim();
const join = (parts: (string | null | undefined)[]) => parts.map(clean).filter(Boolean).join('\n');
const bold = (s: string | null | undefined) => (clean(s) ? `*${clean(s)}*` : '');
const italic = (s: string | null | undefined) => (clean(s) ? `_${clean(s)}_` : '');

function hydratedButtons(buttons: proto.IHydratedTemplateButton[] | null | undefined): string[] {
  return (buttons ?? [])
    .map((b) => {
      if (b.quickReplyButton?.displayText) return `🔘 ${clean(b.quickReplyButton.displayText)}`;
      if (b.urlButton?.displayText) return `🔗 ${join([b.urlButton.displayText, b.urlButton.url]).replace('\n', ': ')}`;
      if (b.callButton?.displayText) return `📞 ${join([b.callButton.displayText, b.callButton.phoneNumber]).replace('\n', ': ')}`;
      return '';
    })
    .filter(Boolean);
}

const PIX_KEY_TYPES: Record<string, string> = { CPF: 'CPF', CNPJ: 'CNPJ', PHONE: 'Telefone', EMAIL: 'E-mail', EVP: 'Chave aleatória' };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? clean(String(v)) : '');

/** Valor monetário do WhatsApp Pay: { value: 12345, offset: 100 } = 123,45. */
function money(v: unknown, currency: unknown): string {
  if (!isObj(v)) return '';
  const value = Number(v.value);
  const offset = Number(v.offset) || 100;
  if (!Number.isFinite(value)) return '';
  const text = (value / offset).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${str(currency) === 'BRL' || !str(currency) ? 'R$' : str(currency)} ${text}`;
}

/** Cobrança / Pix (payment_info, review_and_pay, order_details...): chave, código copia e cola, favorecido e valor. */
function paymentLines(p: Record<string, unknown>): string[] {
  const lines: string[] = [];
  const total = money(p.total_amount, p.currency);
  if (total) lines.push(`💰 Valor: ${total}`);
  const settings = Array.isArray(p.payment_settings) ? p.payment_settings : [];
  for (const entry of settings) {
    if (!isObj(entry)) continue;
    const pix = (entry.pix_static_code ?? entry.pix_dynamic_code ?? entry.pix) as unknown;
    if (isObj(pix)) {
      const keyType = str(pix.key_type).toUpperCase();
      lines.push('💠 Pix');
      if (str(pix.merchant_name)) lines.push(`Favorecido: ${str(pix.merchant_name)}`);
      if (str(pix.key)) lines.push(`Chave${PIX_KEY_TYPES[keyType] ? ` (${PIX_KEY_TYPES[keyType]})` : ''}: ${str(pix.key)}`);
      const code = str(pix.code) || str(pix.payload) || str(pix.copy_code) || str(pix.qr_code);
      if (code) lines.push(`Copia e cola: ${code}`);
    }
  }
  if (str(p.reference_id)) lines.push(`Referência: ${str(p.reference_id)}`);
  return lines;
}

/** Último recurso: os campos de texto do botão, para não mostrar só o tipo da mensagem. */
function genericLines(p: Record<string, unknown>): string[] {
  return Object.entries(p)
    .filter(([, v]) => (typeof v === 'string' || typeof v === 'number') && clean(String(v)))
    .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${clean(String(v))}`);
}

/** Botões do formato novo (nativeFlow): o texto vem num JSON (display_text, url, phone_number, Pix...). */
function nativeFlowButtons(buttons: proto.Message.InteractiveMessage.NativeFlowMessage.INativeFlowButton[] | null | undefined): string[] {
  return (buttons ?? []).flatMap((b) => {
    let p: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(b.buttonParamsJson ?? '{}');
      if (isObj(parsed)) p = parsed;
    } catch {
      /* sem parâmetros legíveis */
    }
    const pay = paymentLines(p);
    if (pay.length) return pay;
    const text = clean((p.display_text as string) ?? (p.title as string) ?? '');
    if (!text) return genericLines(p);
    if (b.name === 'cta_url' && p.url) return [`🔗 ${text}: ${clean(p.url as string)}`];
    if (b.name === 'cta_call' && p.phone_number) return [`📞 ${text}: ${clean(p.phone_number as string)}`];
    if (b.name === 'cta_copy' && p.copy_code) return [`📋 ${text}: ${clean(p.copy_code as string)}`];
    return [`🔘 ${text}`];
  });
}

function interactiveText(m: proto.Message.IInteractiveMessage | null | undefined): string {
  if (!m) return '';
  const cards = (m.carouselMessage?.cards ?? []).map((c) => interactiveText(c)).filter(Boolean);
  return join([
    bold(m.header?.title),
    m.header?.subtitle,
    m.body?.text,
    italic(m.footer?.text),
    ...nativeFlowButtons(m.nativeFlowMessage?.buttons),
    ...cards.map((c) => `\n${c}`),
  ]);
}

/** O texto de uma mensagem de template/interativa (ou null, se não for uma delas ou vier vazia). */
export function templateText(content: proto.IMessage | null | undefined): string | null {
  if (!content) return null;
  let text = '';
  const t = content.templateMessage;
  if (t) {
    const h = t.hydratedTemplate ?? t.hydratedFourRowTemplate;
    text = h
      ? join([bold(h.hydratedTitleText), h.hydratedContentText, italic(h.hydratedFooterText), ...hydratedButtons(h.hydratedButtons)])
      : interactiveText(t.interactiveMessageTemplate);
  } else if (content.interactiveMessage) {
    text = interactiveText(content.interactiveMessage);
  } else if (content.buttonsMessage) {
    const b = content.buttonsMessage;
    text = join([
      bold(b.text),
      b.contentText,
      italic(b.footerText),
      ...(b.buttons ?? []).map((x) => (x.buttonText?.displayText ? `🔘 ${clean(x.buttonText.displayText)}` : '')),
    ]);
  } else if (content.listMessage) {
    const l = content.listMessage;
    const rows = (l.sections ?? []).flatMap((s) => [
      s.title && (l.sections?.length ?? 0) > 1 ? bold(s.title) : '',
      ...(s.rows ?? []).map((r) => (r.title ? `▫️ ${join([r.title, r.description]).replace('\n', ' — ')}` : '')),
    ]);
    text = join([bold(l.title), l.description, italic(l.footerText), l.buttonText ? `📋 ${clean(l.buttonText)}` : '', ...rows]);
  } else if (content.templateButtonReplyMessage) {
    text = clean(content.templateButtonReplyMessage.selectedDisplayText);
  } else if (content.buttonsResponseMessage) {
    text = clean(content.buttonsResponseMessage.selectedDisplayText);
  } else if (content.listResponseMessage) {
    const r = content.listResponseMessage;
    text = join([r.title, r.description]);
  } else if (content.interactiveResponseMessage) {
    text = clean(content.interactiveResponseMessage.body?.text);
  }
  return text || null;
}

/** Tipos gravados quando a mensagem interativa chegou sem texto legível (`type` sem o sufixo "Message"). */
export const UNREAD_TEMPLATE_LABELS = [...TEMPLATE_TYPES].map((t) => t.replace(/Message$/, ''));

/**
 * O conteúdo bruto de uma mensagem de template/interativa (JSON), para guardar e reler depois se o formato
 * for melhorado. Dados binários (miniaturas) ficam de fora. null se não for uma dessas mensagens.
 */
export function templateRaw(content: proto.IMessage | null | undefined): Record<string, unknown> | null {
  if (!content) return null;
  const type = [...TEMPLATE_TYPES].find((t) => (content as Record<string, unknown>)[t]);
  if (!type) return null;
  const json = JSON.stringify({ [type]: (content as Record<string, unknown>)[type] }, (_k, v: unknown) =>
    v instanceof Uint8Array || (v && typeof v === 'object' && (v as { type?: string }).type === 'Buffer') ? undefined : v,
  );
  return json.length > 200_000 ? null : (JSON.parse(json) as Record<string, unknown>);
}
