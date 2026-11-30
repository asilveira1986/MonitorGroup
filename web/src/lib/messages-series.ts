/**
 * Mensagens por período (Dashboard): monta a série completa (com os períodos vazios em zero), os totais e a variação.
 * Sem dependências, para a tela e os testes usarem a mesma conta. As linhas vêm do banco (messages_by_period, 0198), já no fuso da empresa.
 */
export type PeriodRow = { at: string; received: number; sent: number };
export type Bucket = 'hour' | 'day';
export type SeriesPoint = { key: string; label: string; received: number; sent: number; total: number };

const DAY_MS = 86_400_000;
/** No máximo estes pontos no gráfico (períodos muito longos ficam limitados aos mais recentes). */
const MAX_POINTS = 120;

/** Por hora quando o período cabe num dia (hoje, ontem, um dia escolhido); senão, por dia. */
export function bucketFor(from: string, to: string): Bucket {
  return new Date(to).getTime() - new Date(from).getTime() <= 26 * 3_600_000 ? 'hour' : 'day';
}

/** Data AAAA-MM-DD de um instante no fuso. */
export function ymdInTz(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

/** Hora (0-23) de um instante no fuso. */
function hourInTz(date: Date, timeZone: string): number {
  const h = Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', hourCycle: 'h23' }).format(date));
  return Number.isFinite(h) ? h : 0;
}

const addDays = (ymd: string, days: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** "seg 03/11" */
function dayLabel(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  return new Intl.DateTimeFormat('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit', timeZone: 'UTC' }).format(d).replace('.', '').replace(',', '');
}

/** Série do período: um ponto por hora (do dia) ou por dia, com zero onde não houve mensagem. */
export function buildSeries(rows: PeriodRow[], from: string, to: string, bucket: Bucket, timeZone: string): SeriesPoint[] {
  const byKey = new Map(rows.map((r) => [r.at, r]));
  const point = (key: string, label: string): SeriesPoint => {
    const r = byKey.get(key);
    const received = r?.received ?? 0;
    const sent = r?.sent ?? 0;
    return { key, label, received, sent, total: received + sent };
  };
  // o fim do período é exclusivo: o último instante que conta é um pouco antes
  const last = new Date(Math.max(new Date(from).getTime(), new Date(to).getTime() - 1));
  const firstDay = ymdInTz(new Date(from), timeZone);
  const lastDay = ymdInTz(last, timeZone);
  const out: SeriesPoint[] = [];
  if (bucket === 'hour') {
    const lastHour = firstDay === lastDay ? hourInTz(last, timeZone) : 23;
    const firstHour = hourInTz(new Date(from), timeZone);
    for (let h = firstHour; h <= lastHour; h++) {
      const hh = String(h).padStart(2, '0');
      out.push(point(`${firstDay}T${hh}:00`, `${h}h`));
    }
    return out;
  }
  // períodos muito longos: só os dias mais recentes
  const startDay = addDays(lastDay, -(MAX_POINTS - 1)) > firstDay ? addDays(lastDay, -(MAX_POINTS - 1)) : firstDay;
  for (let day = startDay; day <= lastDay; day = addDays(day, 1)) out.push(point(`${day}T00:00`, dayLabel(day)));
  return out;
}

export type SeriesSummary = { received: number; sent: number; total: number; points: number; average: number; peak: SeriesPoint | null };

/** Totais da série, média por ponto (dia ou hora) e o ponto de pico (o primeiro, em caso de empate; null se não houve mensagem). */
export function summarize(series: SeriesPoint[]): SeriesSummary {
  const received = series.reduce((a, p) => a + p.received, 0);
  const sent = series.reduce((a, p) => a + p.sent, 0);
  const peak = series.reduce<SeriesPoint | null>((best, p) => (p.total > (best?.total ?? 0) ? p : best), null);
  return { received, sent, total: received + sent, points: series.length, average: series.length ? (received + sent) / series.length : 0, peak };
}

/** Variação percentual sobre o período anterior (inteiro); null quando o anterior não tem mensagens para comparar. */
export function changePct(current: number, previous: number): number | null {
  if (!previous) return null;
  return Math.round(((current - previous) / previous) * 100);
}
