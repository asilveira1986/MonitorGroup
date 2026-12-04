import { getContentType, normalizeMessageContent, type proto } from 'baileys';
import { TEMPLATE_TYPES, templateText } from './template.js';

/** Tipos de mensagem que não representam conteúdo real de conversa. */
const IGNORED_TYPES = new Set<string>([
  'protocolMessage',
  'reactionMessage',
  'senderKeyDistributionMessage',
  'messageContextInfo',
  'pollUpdateMessage',
  'keepInChatMessage',
  'pinInChatMessage',
  'encReactionMessage',
  // pacotes técnicos/criptografados do WhatsApp, sem texto para mostrar: respostas a Eventos
  // ("vou / não vou"), edições e comentários criptografados, resumo de enquete, marcador de
  // "aguardando esta mensagem" e menção do grupo em status. Antes apareciam como "secretEncrypted".
  'secretEncryptedMessage',
  'encEventResponseMessage',
  'encCommentMessage',
  'pollResultSnapshotMessage',
  'placeholderMessage',
  'statusMentionMessage',
]);

const TYPE_LABELS: Record<string, string> = {
  conversation: 'text',
  extendedTextMessage: 'text',
  imageMessage: 'image',
  videoMessage: 'video',
  audioMessage: 'audio',
  documentMessage: 'document',
  documentWithCaptionMessage: 'document',
  stickerMessage: 'sticker',
  contactMessage: 'contact',
  contactsArrayMessage: 'contact',
  locationMessage: 'location',
  liveLocationMessage: 'location',
  pollCreationMessage: 'poll',
  pollCreationMessageV3: 'poll',
};

export function extractContent(message: proto.IMessage | null | undefined): { type: string; body: string | null } | null {
  const content = normalizeMessageContent(message);
  const type = getContentType(content);
  if (!content || !type || IGNORED_TYPES.has(type)) return null;
  // template e mensagens com botões/listas (WhatsApp Business): o texto montado, como mensagem de texto
  if (TEMPLATE_TYPES.has(type)) {
    const text = templateText(content);
    return text ? { type: 'text', body: text } : { type: type.replace(/Message$/, ''), body: null };
  }

  const body =
    content.conversation ??
    content.extendedTextMessage?.text ??
    content.imageMessage?.caption ??
    content.videoMessage?.caption ??
    content.documentMessage?.caption ??
    content.documentWithCaptionMessage?.message?.documentMessage?.caption ??
    content.documentMessage?.fileName ??
    content.pollCreationMessage?.name ??
    content.pollCreationMessageV3?.name ??
    content.contactMessage?.displayName ??
    content.locationMessage?.name ??
    null;

  return { type: TYPE_LABELS[type] ?? type.replace(/Message$/, ''), body: body || null };
}

type ContactCard = { name: string | null; phone: string };

/** Telefone e nome de um cartão de contato (vCard): o `waid` do WhatsApp, ou o primeiro TEL. */
function parseVCard(vcard: string | null | undefined, displayName: string | null | undefined): ContactCard | null {
  const text = vcard ?? '';
  const waid = /waid=(\d{8,15})/i.exec(text)?.[1];
  const tel = /^(?:item\d+\.)?TEL[^:\r\n]*:([^\r\n]+)/im.exec(text)?.[1];
  const phone = waid ?? (tel ? tel.replace(/\D/g, '') : '');
  if (phone.length < 8 || phone.length > 15) return null;
  const fn = /^FN[^:\r\n]*:([^\r\n]+)/im.exec(text)?.[1]?.trim();
  return { name: displayName?.trim() || fn || null, phone };
}

/** Contatos compartilhados na mensagem (um ou vários), para o painel iniciar a conversa com eles. */
export function contactCardsOf(message: proto.IMessage | null | undefined): ContactCard[] {
  const content = normalizeMessageContent(message);
  if (!content) return [];
  const list = [
    ...(content.contactMessage ? [content.contactMessage] : []),
    ...(content.contactsArrayMessage?.contacts ?? []),
  ];
  return list.map((c) => parseVCard(c.vcard, c.displayName)).filter((c): c is ContactCard => Boolean(c));
}

/**
 * Pessoas marcadas (@) na mensagem: o WhatsApp só mostra o nome e avisa a pessoa quando o envio leva a lista de
 * identificadores. Sem ninguém marcado, o conteúdo segue como estava.
 */
export function withMentions<T extends object>(content: T, mentions: string[] | null | undefined): T | (T & { mentions: string[] }) {
  const list = [...new Set((mentions ?? []).filter((j) => /^\d{5,20}@(s\.whatsapp\.net|lid)$/.test(j)))];
  return list.length ? { ...content, mentions: list } : content;
}

/** Reação a uma mensagem: o id da mensagem reagida e o emoji ('' = reação retirada). */
export function reactionOf(message: proto.IMessage | null | undefined): { targetId: string; emoji: string } | null {
  const r = normalizeMessageContent(message)?.reactionMessage;
  const targetId = r?.key?.id;
  if (!r || !targetId) return null;
  return { targetId, emoji: r.text ?? '' };
}

/**
 * Mensagem editada ou apagada no WhatsApp (protocolMessage): o id da mensagem alterada e o novo
 * texto (edição). REVOKE = 0 (apagar para todos), MESSAGE_EDIT = 14.
 */
export function messageChangeOf(
  message: proto.IMessage | null | undefined,
): { kind: 'delete'; targetId: string } | { kind: 'edit'; targetId: string; body: string | null } | null {
  const p = normalizeMessageContent(message)?.protocolMessage;
  const targetId = p?.key?.id;
  if (!p || !targetId) return null;
  if (p.type === 0) return { kind: 'delete', targetId };
  if (p.type === 14) return { kind: 'edit', targetId, body: extractContent(p.editedMessage)?.body ?? null };
  return null;
}

/** WebMessageInfo.StubType.REVOKE (mensagem apagada para todos) */
const STUB_REVOKE = 1;

/**
 * Edição ou "apagar para todos" que o Baileys 7 entrega como atualização (`messages.update`), e não como mensagem nova:
 * a edição traz `update.message.editedMessage.message` e a exclusão `messageStubType` REVOKE (REVOKE). A chave aponta para
 * a mensagem original (quem a escreveu pode ser o cliente, a equipe ou o próprio número conectado).
 */
export function changeFromUpdate(
  key: { id?: string | null } | null | undefined,
  update: { message?: proto.IMessage | null; messageStubType?: number | null } | null | undefined,
): { kind: 'delete'; targetId: string } | { kind: 'edit'; targetId: string; body: string | null } | null {
  if (!update) return null;
  // a edição também pode vir como protocolMessage (tipo 14), solta ou dentro de editedMessage: o id da
  // mensagem original está na própria protocolMessage
  const wrapped = update.message?.editedMessage?.message;
  const viaProtocol = messageChangeOf(wrapped) ?? messageChangeOf(update.message);
  if (viaProtocol) return viaProtocol;
  const targetId = key?.id;
  if (!targetId) return null;
  if (wrapped) return { kind: 'edit', targetId, body: extractContent(wrapped)?.body ?? null };
  if (update.messageStubType === STUB_REVOKE) return { kind: 'delete', targetId };
  return null;
}

export const digitsOnly = (value: string | null | undefined) => (value ?? '').replace(/\D/g, '');

/** "5511999998888@s.whatsapp.net" ou "5511999998888:12@s.whatsapp.net" -> "5511999998888" */
export function phoneFromJid(jid: string | null | undefined): string | null {
  if (!jid || !jid.endsWith('@s.whatsapp.net')) return null;
  return digitsOnly(jid.split('@')[0].split(':')[0]) || null;
}

/** Verifica se alguma palavra-chave aparece no texto (sem diferenciar acentos/maiúsculas). */
export function findKeyword(text: string | null, keywords: string[] | null | undefined): string | null {
  if (!text || !keywords?.length) return null;
  const normalized = normalize(text);
  for (const keyword of keywords) {
    const k = normalize(keyword).trim();
    if (!k) continue;
    const pattern = new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(k)}($|[^\\p{L}\\p{N}])`, 'u');
    if (pattern.test(normalized)) return keyword;
  }
  return null;
}

const normalize = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Compara telefones tolerando o 9º dígito de celulares brasileiros
 * (ex.: 5511999998888 x 551199998888).
 */
export function samePhone(a: string, b: string): boolean {
  if (a === b) return true;
  const strip9 = (p: string) => (p.startsWith('55') && p.length === 13 ? p.slice(0, 4) + p.slice(5) : p);
  return strip9(a) === strip9(b);
}

export { isAcknowledgement, isStickerOrEmoji, isThanksAfterTeam } from './acknowledgement.js';

/**
 * Resposta citando outra mensagem (como no WhatsApp): id da original, quem a escreveu e um trecho
 * dela (para mostrar a citação mesmo quando a original não está no sistema).
 */
export function quoteOf(
  message: proto.IMessage | null | undefined,
): { id: string; participant: string | null; type: string | null; body: string | null } | null {
  const content = normalizeMessageContent(message);
  const type = getContentType(content);
  if (!content || !type) return null;
  const ctx = ((content as Record<string, unknown>)[type] as { contextInfo?: proto.IContextInfo } | undefined)?.contextInfo;
  if (!ctx?.stanzaId) return null;
  const quoted = ctx.quotedMessage ? extractContent(ctx.quotedMessage) : null;
  return {
    id: ctx.stanzaId,
    participant: ctx.participant ?? null,
    type: quoted?.type ?? null,
    body: quoted?.body ? quoted.body.slice(0, 300) : null,
  };
}

/** Mensagem citada e quem a escreveu (a citação traz o autor da mensagem original). */
export function quotedAuthor(message: proto.IMessage | null | undefined): { id: string; participant: string } | null {
  const content = normalizeMessageContent(message);
  const type = getContentType(content);
  if (!content || !type) return null;
  const ctx = ((content as Record<string, unknown>)[type] as { contextInfo?: proto.IContextInfo } | undefined)?.contextInfo;
  return ctx?.stanzaId && ctx.participant ? { id: ctx.stanzaId, participant: ctx.participant } : null;
}

/** Mensagem encaminhada ("Encaminhada" no WhatsApp, 0105). */
export function isForwarded(message: proto.IMessage | null | undefined): boolean {
  const content = normalizeMessageContent(message);
  const type = getContentType(content);
  if (!content || !type) return false;
  const ctx = ((content as Record<string, unknown>)[type] as { contextInfo?: proto.IContextInfo } | undefined)?.contextInfo;
  return Boolean(ctx?.isForwarded);
}

/** Id da mensagem citada (quando a mensagem é uma resposta a outra). */
export function quotedMessageId(message: proto.IMessage | null | undefined): string | null {
  const content = normalizeMessageContent(message);
  const type = getContentType(content);
  if (!content || !type) return null;
  const inner = (content as Record<string, unknown>)[type] as { contextInfo?: proto.IContextInfo } | undefined;
  return inner?.contextInfo?.stanzaId ?? null;
}

/**
 * Áudio encaminhado que era mensagem de voz (OGG/Opus): vai de novo como mensagem de voz. Como arquivo de áudio comum
 * o WhatsApp do destinatário pode não entregar ou não tocar.
 */
export function forwardedAsVoice(forwarded: boolean | null | undefined, mimetype: string | null | undefined): boolean {
  return Boolean(forwarded) && /ogg|opus/i.test(mimetype ?? '');
}
