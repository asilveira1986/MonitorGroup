/**
 * Fila de envio da conversa do grupo: junta as linhas que vieram com a página e as que a tela acompanha (as da tela valem sobre as da
 * página), esconde as já confirmadas e as que já chegaram como mensagem pelo WhatsApp, na ordem em que foram criadas.
 */
type Row = { id: string; wa_message_id: string | null; created_at: string };

export function mergeQueue<T extends Row>(fromPage: T[], local: Map<string, T>, done: Set<string>, arrivedWaIds: Set<string | null>): T[] {
  const merged = new Map(fromPage.filter((o) => !done.has(o.id)).map((o) => [o.id, o]));
  for (const [id, o] of local) merged.set(id, o);
  return [...merged.values()].filter((o) => !o.wa_message_id || !arrivedWaIds.has(o.wa_message_id)).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
}
