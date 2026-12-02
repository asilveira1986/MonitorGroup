/**
 * Conversa ativa (aberta) de um contato nas conversas privadas: para a tela de Contatos mostrar quem está com ela e avisar antes de
 * abrir a conversa de um colega. O telefone compara sem o 9 do celular, como o banco (`phone_key`, 0075).
 */
export type ActiveChat = { id: string; jid: string; phone: string | null; assigned_to: string | null; last_message_at: string | null };

/**
 * Telefone comparável: só dígitos; número com DDD (10 ou 11 dígitos) vale como brasileiro (55 na frente, como o "Nova conversa");
 * celular brasileiro (55 + DDD + 9 + 8 dígitos) sem o 9.
 */
export function phoneKey(phone: string | null | undefined): string | null {
  let d = (phone ?? '').replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  if (/^55[1-9][0-9]9[0-9]{8}$/.test(d)) return d.slice(0, 4) + d.slice(-8);
  return d || null;
}

export type ActiveIndex = { byJid: Map<string, ActiveChat>; byPhone: Map<string, ActiveChat> };

/** Índice das conversas abertas por identificador (jid) e por telefone; havendo mais de uma, vale a de mensagem mais recente. */
export function buildActiveIndex(chats: ActiveChat[]): ActiveIndex {
  const newer = (a: ActiveChat | undefined, b: ActiveChat) => (!a || (b.last_message_at ?? '') > (a.last_message_at ?? '') ? b : a);
  const byJid = new Map<string, ActiveChat>();
  const byPhone = new Map<string, ActiveChat>();
  for (const c of chats) {
    byJid.set(c.jid, newer(byJid.get(c.jid), c));
    const key = phoneKey(c.phone) ?? (c.jid.endsWith('@s.whatsapp.net') ? phoneKey(c.jid.split('@')[0]) : null);
    if (key) byPhone.set(key, newer(byPhone.get(key), c));
  }
  return { byJid, byPhone };
}

/** A conversa aberta deste contato (pelo identificador ou pelo telefone), se houver. */
export function activeChatOf(contact: { jid: string; phone: string | null }, index: ActiveIndex): ActiveChat | null {
  const byJid = index.byJid.get(contact.jid);
  if (byJid) return byJid;
  const key = phoneKey(contact.phone) ?? (contact.jid.endsWith('@s.whatsapp.net') ? phoneKey(contact.jid.split('@')[0]) : null);
  return (key && index.byPhone.get(key)) || null;
}

/** Avisar antes de abrir: a conversa aberta está sob responsabilidade de OUTRA pessoa. */
export function belongsToColleague(chat: ActiveChat | null, me: string): boolean {
  return Boolean(chat?.assigned_to && chat.assigned_to !== me);
}
