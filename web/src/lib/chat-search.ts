/**
 * Pesquisa de conversas privadas na tela (a mesma regra do banco, `search_private_chats`, 0213): sem acento e sem diferença de
 * maiúscula, cada palavra digitada precisa aparecer no nome ou no telefone, e o número casa com ou sem o 9 do celular.
 */
import { phoneKey } from './active-chat.ts';

/** Minúsculas, sem acento, só letras e números separados por um espaço. */
export function normalizeText(text: string | null | undefined): string {
  return (text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const digitsOf = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '');

/** O número digitado sem o 9 do celular (55 + DDD + 9 + 8 dígitos, ou DDD + 9 + 8 dígitos). */
function withoutNinth(d: string): string {
  return d.replace(/^(55)?(\d{2})9(\d{8})$/, '$1$2$3');
}

/** O telefone da conversa contém o que foi digitado (3 dígitos ou mais), com ou sem o 9. */
export function phoneMatches(phone: string | null | undefined, typedDigits: string): boolean {
  if (typedDigits.length < 3) return false;
  const pd = digitsOf(phone);
  if (!pd) return false;
  const d2 = withoutNinth(typedDigits);
  const pk = phoneKey(phone) ?? '';
  return pd.includes(typedDigits) || pd.includes(d2) || pk.includes(d2);
}

/** A conversa responde à pesquisa? `name` e `phone` da conversa; o texto vazio responde a tudo. */
export function matchesChat(chat: { name: string | null; phone: string | null }, term: string): boolean {
  const words = normalizeText(term).split(' ').filter(Boolean);
  if (!words.length) return true;
  const typedDigits = digitsOf(term);
  // palavras (com pelo menos uma letra): todas no nome ou no telefone
  if (words.some((w) => /[a-z]/.test(w))) {
    const hay = normalizeText(`${chat.name ?? ''} ${chat.phone ?? ''}`);
    if (words.every((w) => hay.includes(w))) return true;
  }
  return phoneMatches(chat.phone, typedDigits);
}
