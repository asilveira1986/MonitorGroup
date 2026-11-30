import { AlertTriangle, ArrowLeft } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, EmptyState, PageHeader } from '@/components/ui';
import { appSettings } from '@/lib/app-settings';
import { requireMenu } from '@/lib/auth';
import { addDays, midnightInTz, todayYmd } from '@/lib/indicator-filters';
import { daysInRange, parseRange } from '@/lib/messages-range';
import { bucketFor, buildSeries, type PeriodRow } from '@/lib/messages-series';
import { createClient } from '@/lib/supabase/server';
import { MessagesFilters } from './filters';
import { MessagesView } from './messages-view';

export const metadata: Metadata = { title: 'Monitor Group · Mensagens por período' };

const dmy = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`;
const isUuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);

/**
 * Mensagens por período (Relatórios): quantas mensagens foram recebidas (clientes) e enviadas (equipe) num intervalo de datas
 * livre, dos grupos ou das conversas privadas, por hora (um dia) ou por dia, com o total, a média, o pico e a comparação com
 * o período anterior do mesmo tamanho. Mesma permissão dos Relatórios.
 */
export default async function MessagesByPeriodPage({ searchParams }: PageProps<'/reports/messages'>) {
  await requireMenu('/reports');
  const sp = await searchParams;
  const supabase = await createClient();
  const [{ data: settings }, { data: groups }, { data: privateAllowed }] = await Promise.all([
    appSettings(),
    supabase.from('groups').select('id, name').eq('monitored', true).is('removed_at', null).order('name'),
    supabase.rpc('can_use_private_chats'),
  ]);
  const tz = settings?.timezone ?? 'America/Sao_Paulo';
  const now = new Date();
  const today = todayYmd(tz, now);
  const range = parseRange({ from: sp.from, to: sp.to }, today);
  const origin: 'grupos' | 'privado' = privateAllowed && sp.origem === 'privado' ? 'privado' : 'grupos';
  const group = origin === 'grupos' && isUuid(sp.group) && (groups ?? []).some((g) => g.id === sp.group) ? (sp.group as string) : null;

  // do começo do primeiro dia até o fim do último (ou agora, se o último é hoje); o período anterior tem o mesmo tamanho
  const fromDate = midnightInTz(tz, range.from);
  const endOfLast = midnightInTz(tz, addDays(range.to, 1));
  const toDate = endOfLast < now ? endOfLast : now;
  const length = toDate.getTime() - fromDate.getTime();
  const prevFrom = new Date(fromDate.getTime() - length);
  const bucket = bucketFor(fromDate.toISOString(), toDate.toISOString());
  const days = daysInRange(range);

  const call = (from: Date, to: Date, b: string) =>
    supabase.rpc('messages_by_period', { p_from: from.toISOString(), p_to: to.toISOString(), p_group_id: group, p_origin: origin, p_bucket: b });
  const [cur, prev] = await Promise.all([call(fromDate, toDate, bucket), call(prevFrom, fromDate, 'day')]);

  const scopeLabel = [
    range.from === range.to ? dmy(range.from) : `${dmy(range.from)} a ${dmy(range.to)}`,
    origin === 'privado' ? 'conversas privadas' : (groups ?? []).find((g) => g.id === group)?.name ?? 'todos os grupos',
  ].join(' · ');

  const rows = ((cur.data as { rows?: PeriodRow[] } | null)?.rows ?? []) as PeriodRow[];
  const prevRows = ((prev.data as { rows?: PeriodRow[] } | null)?.rows ?? []) as PeriodRow[];
  const previous = prevRows.reduce((a, r) => ({ received: a.received + r.received, sent: a.sent + r.sent }), { received: 0, sent: 0 });
  const series = buildSeries(rows, fromDate.toISOString(), toDate.toISOString(), bucket, tz);

  return (
    <>
      <PageHeader
        title="Mensagens por período"
        description="Quantas mensagens foram recebidas (clientes) e enviadas (equipe) no intervalo que você escolher."
        action={
          <Link
            href="/reports"
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-line bg-surface px-3 text-sm text-ink-2 hover:bg-surface-2 hover:text-ink print:hidden"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden /> Relatórios
          </Link>
        }
      />
      <div className="space-y-4">
        <MessagesFilters
          from={range.from}
          to={range.to}
          today={today}
          origin={origin}
          group={group}
          groups={(groups ?? []) as { id: string; name: string }[]}
          privateAllowed={Boolean(privateAllowed)}
        />
        {range.adjusted && (
          <p className="text-xs text-muted print:hidden">As datas foram ajustadas: a data final não passa de hoje e o intervalo máximo é de um ano.</p>
        )}
        {cur.error ? (
          <Card>
            <EmptyState
              icon={<AlertTriangle />}
              title="Não foi possível carregar as mensagens"
              description={/messages_by_period/.test(cur.error.message) ? 'Falta aplicar o script do banco (item 0198).' : cur.error.message}
            />
          </Card>
        ) : (
          <MessagesView
            series={series}
            previous={previous}
            bucket={bucket}
            fileName={`mensagens_${range.from}_a_${range.to}.csv`}
            scopeLabel={`${scopeLabel} · ${days === 1 ? '1 dia' : `${days} dias`}`}
            comparisonLabel={days === 1 && range.to === today ? 'ontem até esta hora' : 'o período anterior'}
          />
        )}
      </div>
    </>
  );
}
