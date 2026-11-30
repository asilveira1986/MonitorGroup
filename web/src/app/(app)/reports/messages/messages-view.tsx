'use client';

import { ArrowDownRight, ArrowUpRight, Download, Inbox, Send, TrendingUp } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, EmptyState } from '@/components/ui';
import { cn, formatNumber } from '@/lib/format';
import { changePct, summarize, type Bucket, type SeriesPoint } from '@/lib/messages-series';

type Tip = { active?: boolean; label?: string; payload?: { name?: string; value?: number; color?: string }[] };

function MessagesTooltip({ active, label, payload }: Tip) {
  if (!active || !payload?.length) return null;
  const total = payload.reduce((a, p) => a + (p.value ?? 0), 0);
  return (
    <div className="rounded-xl border border-line bg-surface px-3 py-2 text-xs shadow-lg">
      <p className="mb-1 font-semibold text-ink">{label}</p>
      {payload.map((p) => (
        <p key={p.name} className="flex items-center gap-2 text-ink-2">
          <span className="h-2 w-2 rounded-full" style={{ background: p.color }} />
          {p.name}
          <span className="tabular ml-auto pl-4 font-medium text-ink">{formatNumber(p.value ?? 0)}</span>
        </p>
      ))}
      <p className="mt-1 flex border-t border-line pt-1 text-ink-2">
        Total <span className="tabular ml-auto pl-4 font-semibold text-ink">{formatNumber(total)}</span>
      </p>
    </div>
  );
}

function Delta({ now, before, label }: { now: number; before: number; label: string }) {
  const pct = changePct(now, before);
  if (pct === null) return <span className="text-xs text-muted">sem {label} para comparar</span>;
  const up = pct >= 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn('inline-flex items-center gap-0.5 text-xs font-medium', pct === 0 ? 'text-muted' : up ? 'text-good-ink' : 'text-critical-ink')}>
      <Icon className="h-3.5 w-3.5" aria-hidden /> {pct > 0 ? '+' : ''}
      {pct}% vs {label}
    </span>
  );
}

const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;

/**
 * "Mensagens por período": totais (recebidas, enviadas, total, média e pico, comparados com o período anterior), o gráfico
 * recebidas x enviadas por hora ou por dia e a tabela do período, com exportação em CSV.
 */
export function MessagesView({
  series,
  previous,
  bucket,
  fileName,
  scopeLabel,
  comparisonLabel,
}: {
  series: SeriesPoint[];
  previous: { received: number; sent: number };
  bucket: Bucket;
  fileName: string;
  scopeLabel: string;
  comparisonLabel: string;
}) {
  const sum = summarize(series);
  const unit = bucket === 'hour' ? 'hora' : 'dia';
  const prevTotal = previous.received + previous.sent;

  const exportCsv = () => {
    const lines = [
      ['Período', 'Recebidas (clientes)', 'Enviadas (equipe)', 'Total'].map(csvCell).join(';'),
      ...series.map((p) => [p.key.replace('T', ' '), p.received, p.sent, p.total].map(csvCell).join(';')),
      ['Total', sum.received, sum.sent, sum.total].map(csvCell).join(';'),
    ];
    const blob = new Blob([`﻿${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  const cards = [
    { label: 'Recebidas', hint: 'dos clientes', value: sum.received, before: previous.received, icon: Inbox, color: 'var(--series-1)' },
    { label: 'Enviadas', hint: 'da equipe', value: sum.sent, before: previous.sent, icon: Send, color: 'var(--series-2)' },
    { label: 'Total', hint: 'recebidas + enviadas', value: sum.total, before: prevTotal, icon: TrendingUp, color: 'var(--ink)' },
  ];

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {cards.map((c) => (
          <Card key={c.label} className="p-4">
            <p className="flex items-center gap-1.5 text-xs font-medium text-ink-2">
              <c.icon className="h-3.5 w-3.5" style={{ color: c.color }} aria-hidden /> {c.label} <span className="font-normal text-muted">· {c.hint}</span>
            </p>
            <p className="tabular mt-1 text-2xl font-semibold text-ink">{formatNumber(c.value)}</p>
            <Delta now={c.value} before={c.before} label={comparisonLabel} />
          </Card>
        ))}
        <Card className="p-4">
          <p className="text-xs font-medium text-ink-2">Média por {unit}</p>
          <p className="tabular mt-1 text-2xl font-semibold text-ink">{formatNumber(Math.round(sum.average * 10) / 10)}</p>
          <span className="text-xs text-muted">{formatNumber(sum.points)} {sum.points === 1 ? unit : bucket === 'hour' ? 'horas' : 'dias'} no período</span>
        </Card>
        <Card className="p-4">
          <p className="text-xs font-medium text-ink-2">Pico</p>
          <p className="tabular mt-1 text-2xl font-semibold text-ink">{sum.peak ? formatNumber(sum.peak.total) : '—'}</p>
          <span className="text-xs text-muted">{sum.peak ? `${sum.peak.label}` : 'sem mensagens'}</span>
        </Card>
      </div>

      <Card className="p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-ink">Mensagens por {unit}</h2>
            <p className="text-xs text-muted">{scopeLabel}</p>
          </div>
          <div className="flex items-center gap-4 text-xs text-ink-2">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: 'var(--series-1)' }} /> Recebidas (clientes)
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: 'var(--series-2)' }} /> Enviadas (equipe)
            </span>
          </div>
        </div>
        {sum.total === 0 ? (
          <EmptyState icon={<Inbox />} title="Nenhuma mensagem no período" description="Troque as datas ou o filtro para ver outro intervalo." />
        ) : (
          <ResponsiveContainer width="100%" height={280}>
            <BarChart data={series} margin={{ top: 8, right: 4, left: -16, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--grid)" />
              <XAxis dataKey="label" stroke="var(--axis)" fontSize={11} tickLine={false} axisLine={false} tick={{ fill: 'var(--muted)' }} minTickGap={12} />
              <YAxis stroke="var(--axis)" fontSize={11} tickLine={false} axisLine={false} tick={{ fill: 'var(--muted)' }} allowDecimals={false} />
              <Tooltip content={<MessagesTooltip />} cursor={{ fill: 'var(--surface-2)' }} />
              <Bar dataKey="received" name="Recebidas" stackId="m" fill="var(--series-1)" radius={[0, 0, 0, 0]} />
              <Bar dataKey="sent" name="Enviadas" stackId="m" fill="var(--series-2)" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </Card>

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4 sm:px-5">
          <h2 className="text-sm font-semibold text-ink">Tabela do período</h2>
          <button
            type="button"
            onClick={exportCsv}
            className="inline-flex h-9 items-center gap-2 rounded-xl bg-brand px-3 text-sm font-medium text-brand-ink hover:opacity-90 print:hidden"
          >
            <Download className="h-4 w-4" aria-hidden /> Exportar (CSV)
          </button>
        </div>
        <div className="max-h-[28rem] overflow-auto px-4 pb-4 pt-3 sm:px-5">
          <table className="w-full text-left text-sm">
            <thead className="sticky top-0 bg-surface">
              <tr className="border-b border-line text-xs text-muted">
                <th className="py-2 pr-3 font-medium">{bucket === 'hour' ? 'Hora' : 'Dia'}</th>
                <th className="py-2 pr-3 text-right font-medium">Recebidas</th>
                <th className="py-2 pr-3 text-right font-medium">Enviadas</th>
                <th className="py-2 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody>
              {series.map((p) => (
                <tr key={p.key} className="border-b border-line/60 last:border-0">
                  <td className="py-1.5 pr-3 text-ink-2">{p.label}</td>
                  <td className="tabular py-1.5 pr-3 text-right">{formatNumber(p.received)}</td>
                  <td className="tabular py-1.5 pr-3 text-right">{formatNumber(p.sent)}</td>
                  <td className="tabular py-1.5 text-right font-medium text-ink">{formatNumber(p.total)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-line font-semibold text-ink">
                <td className="py-2 pr-3">Total</td>
                <td className="tabular py-2 pr-3 text-right">{formatNumber(sum.received)}</td>
                <td className="tabular py-2 pr-3 text-right">{formatNumber(sum.sent)}</td>
                <td className="tabular py-2 text-right">{formatNumber(sum.total)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </Card>
    </div>
  );
}
