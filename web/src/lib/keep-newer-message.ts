/**
 * Dois avisos da mesma mensagem podem chegar fora de ordem (o rápido por Broadcast e o lento por postgres_changes), e a
 * mensagem enviada com arquivo é gravada em dois passos (a linha e, logo depois, o arquivo guardado). O aviso mais velho
 * nunca desfaz o que a tela já sabe: mantém o tique mais avançado, o que foi apagado ou escondido, o texto já editado e os
 * campos que só aparecem depois (arquivo, citação, cartões de contato, encaminhada).
 */
type Row = {
  id: string;
  wa_status?: number | null;
  edited_at?: string | null;
  deleted_at?: string | null;
  hidden_at?: string | null;
};

/** Campos preenchidos num segundo passo: se o aviso novo vem sem eles, vale o que já se tinha. */
const LATE_FIELDS = ['media_path', 'media_mime', 'media_status', 'media_size', 'media_seconds', 'quoted_message_id', 'quoted_body', 'quoted_from', 'contact_cards', 'forwarded'] as const;

export function keepNewerMessage<T extends Row>(old: T | undefined, incoming: T): T {
  if (!old) return incoming;
  const base = old.edited_at && !incoming.edited_at ? old : incoming;
  const a = old.wa_status ?? null;
  const b = incoming.wa_status ?? null;
  const merged: Record<string, unknown> = {
    ...base,
    wa_status: a === null ? b : b === null ? a : Math.max(a, b),
    deleted_at: incoming.deleted_at ?? old.deleted_at,
    hidden_at: incoming.hidden_at ?? old.hidden_at,
  };
  const o = old as unknown as Record<string, unknown>;
  const n = incoming as unknown as Record<string, unknown>;
  for (const k of LATE_FIELDS) {
    const empty = n[k] === null || n[k] === undefined || n[k] === false;
    if (empty && o[k] !== null && o[k] !== undefined && o[k] !== false) merged[k] = o[k];
  }
  return merged as unknown as T;
}
