/** Grupos oferecidos como destino do resumo diário de pendências (0223). */
export type GroupOption = { id: string; name: string; instance_id: string | null; jid?: string | null; internal?: boolean };

/**
 * O mesmo grupo do WhatsApp existe uma vez por número conectado que participa dele (mesmo jid):
 * mostra cada um uma vez. Fica a cópia já escolhida, senão a de um número conectado, senão a primeira.
 * Mantém a ordem em que cada grupo apareceu.
 */
export function uniqueGroups<T extends GroupOption>(groups: T[], selected: string[] = [], connected: ReadonlySet<string> = new Set()): T[] {
  const picked = new Map<string, T>();
  const score = (g: T) => (selected.includes(g.id) ? 2 : g.instance_id && connected.has(g.instance_id) ? 1 : 0);
  for (const g of groups) {
    const key = g.jid || g.id;
    const cur = picked.get(key);
    if (!cur) picked.set(key, g);
    else if (score(g) > score(cur)) picked.set(key, g); // Map mantém a posição da primeira inserção
  }
  return [...picked.values()];
}

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Busca pelo nome, sem diferenciar maiúsculas nem acentos; vazio mostra tudo. */
export function matchesSearch(name: string, query: string): boolean {
  const q = plain(query).trim();
  return !q || plain(name).includes(q);
}
