/**
 * Período livre da tela "Mensagens por período" (Relatórios): lê De/Até da URL, corrige o que não vale e oferece os atalhos
 * (hoje, ontem, 7 e 30 dias, este mês e o mês passado). Datas AAAA-MM-DD no fuso da empresa. Sem dependências, testado.
 */
export type DateRange = { from: string; to: string };

/** O mais longo que a tela mostra de uma vez. */
export const MAX_RANGE_DAYS = 366;
const DAY_MS = 86_400_000;

const isYmd = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

export const addDaysYmd = (ymd: string, days: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Quantos dias o intervalo tem (as duas pontas contam). */
export function daysInRange(r: DateRange): number {
  return Math.round((Date.parse(`${r.to}T00:00:00Z`) - Date.parse(`${r.from}T00:00:00Z`)) / DAY_MS) + 1;
}

/**
 * De/Até da URL: sem valor, os últimos 7 dias; data inválida ou depois de hoje vira hoje; De depois de Até troca as pontas;
 * intervalo maior que um ano fica com o ano mais recente.
 */
export function parseRange(sp: { from?: unknown; to?: unknown }, today: string): DateRange & { adjusted: boolean } {
  const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);
  const rawFrom = first(sp.from);
  const rawTo = first(sp.to);
  let adjusted = false;
  let to = isYmd(rawTo) ? rawTo : today;
  if (rawTo !== undefined && !isYmd(rawTo)) adjusted = true;
  if (to > today) {
    to = today;
    adjusted = true;
  }
  let from = isYmd(rawFrom) ? rawFrom : addDaysYmd(to, -6);
  if (rawFrom !== undefined && !isYmd(rawFrom)) adjusted = true;
  if (from > to) {
    [from, to] = [to, from];
    adjusted = true;
  }
  if (daysInRange({ from, to }) > MAX_RANGE_DAYS) {
    from = addDaysYmd(to, -(MAX_RANGE_DAYS - 1));
    adjusted = true;
  }
  return { from, to, adjusted };
}

/** Atalhos de período a partir de hoje. */
export function rangePresets(today: string): { key: string; label: string; from: string; to: string }[] {
  const monthStart = `${today.slice(0, 8)}01`;
  const lastMonthEnd = addDaysYmd(monthStart, -1);
  return [
    { key: 'today', label: 'Hoje', from: today, to: today },
    { key: 'yesterday', label: 'Ontem', from: addDaysYmd(today, -1), to: addDaysYmd(today, -1) },
    { key: '7d', label: 'Últimos 7 dias', from: addDaysYmd(today, -6), to: today },
    { key: '30d', label: 'Últimos 30 dias', from: addDaysYmd(today, -29), to: today },
    { key: 'month', label: 'Este mês', from: monthStart, to: today },
    { key: 'lastmonth', label: 'Mês passado', from: `${lastMonthEnd.slice(0, 8)}01`, to: lastMonthEnd },
  ];
}
