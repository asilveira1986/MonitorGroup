export type RealtimeLogRow = { event: string; channel: string; n: number; users: number; avg_down_ms: number | null; max_down_ms: number | null };

/** Retornos à aba (não são quedas): uma linha só, somando os canais de cada pessoa que voltou. */
export function summarizeTabReturns(rows: RealtimeLogRow[]) {
  const list = rows.filter((r) => r.event === 'resync_visible');
  if (!list.length) return null;
  const n = list.reduce((a, r) => a + r.n, 0);
  const weighted = list.filter((r) => r.avg_down_ms !== null);
  const wn = weighted.reduce((a, r) => a + r.n, 0);
  return {
    // cada volta à aba registra todos os canais da pessoa: o número de pessoas é o maior entre os canais
    people: Math.max(...list.map((r) => r.users)),
    // e o de voltas, o do canal com mais registros (os canais se repetem a cada volta)
    returns: Math.max(...list.map((r) => r.n)),
    records: n,
    avgAwayMs: wn ? Math.round(weighted.reduce((a, r) => a + (r.avg_down_ms as number) * r.n, 0) / wn) : null,
    maxAwayMs: Math.max(...list.map((r) => r.max_down_ms ?? 0)) || null,
  };
}

