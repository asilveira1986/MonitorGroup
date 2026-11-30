import { Card, CardHeader } from '@/components/ui';
import { STAGE_LABEL, timingVerdict, type SendTimingRow } from '@/lib/send-timing';

const secs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/**
 * Medição do atraso no envio de mensagens privadas (0203), nas últimas 24 horas: quanto tempo cada etapa leva e qual é a mais
 * lenta. O navegador mede o clique até a mensagem aparecer; o worker e o banco medem a fila e o envio ao WhatsApp.
 */
export function SendTiming({ rows }: { rows: SendTimingRow[] }) {
  return (
    <Card>
      <CardHeader
        title="Atraso no envio de mensagens"
        description="Quanto tempo cada etapa leva ao enviar um texto pelo painel de conversas privadas (últimas 24 horas). Mede só mensagens de texto enviadas depois desta atualização."
      />
      <div className="space-y-3 p-4 sm:p-5">
        <p className="rounded-lg bg-surface-2/60 px-3 py-2 text-sm text-ink-2">{timingVerdict(rows)}</p>
        {rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted">
                <tr>
                  <th className="py-1.5 pr-3 font-medium">Etapa</th>
                  <th className="px-3 py-1.5 text-right font-medium">Mensagens</th>
                  <th className="px-3 py-1.5 text-right font-medium">Média</th>
                  <th className="px-3 py-1.5 text-right font-medium">95% até</th>
                  <th className="pl-3 py-1.5 text-right font-medium">Máximo</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.stage} className="border-t border-line">
                    <td className="py-2 pr-3" title={STAGE_LABEL[r.stage]?.hint}>
                      <span className={r.stage === 'total' ? 'font-semibold' : ''}>{STAGE_LABEL[r.stage]?.name ?? r.stage}</span>
                    </td>
                    <td className="tabular px-3 py-2 text-right">{r.n}</td>
                    <td className="tabular px-3 py-2 text-right">{secs(r.avg_ms)}</td>
                    <td className="tabular px-3 py-2 text-right font-semibold">{secs(r.p95_ms)}</td>
                    <td className="tabular pl-3 py-2 text-right text-muted">{secs(r.max_ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}
