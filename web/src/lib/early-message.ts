/**
 * Mensagem provisória do aviso antecipado (worker/src/early-broadcast.ts): assim que o WhatsApp aceita o texto, a tela recebe uma
 * linha com id `early-<id do WhatsApp>` (já com ✓). Quando a linha real chega, ela a substitui; a provisória nunca fica junto
 * da real nem volta depois dela.
 */
export const EARLY_PREFIX = 'early-';
export const isEarlyId = (id: string) => id.startsWith(EARLY_PREFIX);

type Row = { id: string; wa_message_id?: string | null; sent_at: string };

/** Junta as linhas novas às da tela, na ordem da hora, trocando a provisória pela real (e ignorando provisória que chega depois da real). */
export function mergeRows<T extends Row>(prev: T[] | null, rows: T[], keep: (old: T | undefined, incoming: T) => T): T[] {
  const byId = new Map((prev ?? []).map((x) => [x.id, x]));
  const realWa = new Set([...byId.values()].filter((x) => !isEarlyId(x.id) && x.wa_message_id).map((x) => x.wa_message_id as string));
  for (const m of rows) {
    if (isEarlyId(m.id)) {
      if (m.wa_message_id && realWa.has(m.wa_message_id)) continue;
      byId.set(m.id, m);
      continue;
    }
    byId.set(m.id, keep(byId.get(m.id), m));
    if (m.wa_message_id) {
      realWa.add(m.wa_message_id);
      byId.delete(`${EARLY_PREFIX}${m.wa_message_id}`);
    }
  }
  return [...byId.values()].sort((a, b) => (a.sent_at < b.sent_at ? -1 : 1));
}
