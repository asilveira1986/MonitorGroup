import { Card, CardHeader } from '@/components/ui';
import { summarizeTabReturns, type RealtimeLogRow } from '@/lib/realtime-log-summary';

export type { RealtimeLogRow };
/** Motivo de uma queda e quantas vezes aconteceu (0214). */
export type RealtimeReasonRow = { event: string; detail: string; n: number; users: number; channels: string };


const EVENT_LABEL: Record<string, string> = {
  error: 'Erro no canal',
  timeout: 'Canal não respondeu',
  closed: 'Canal fechado',
  stale: 'Canal parado sem avisar',
  recovered: 'Voltou sozinho',
  resync_online: 'Internet voltou e buscou o que faltava',
};
const secs = (ms: number | null) => (ms === null ? '-' : ms < 1000 ? `${ms} ms` : ms < 120_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60_000)} min`);

/**
 * Quedas do tempo real vistas pelos navegadores nas últimas 24 horas (0204): quantas, em quais telas e quanto tempo ficaram fora.
 * Voltar para a aba do sistema não é queda: aparece à parte, só como informação.
 */
export function RealtimeLog({ rows, reasons = null }: { rows: RealtimeLogRow[]; reasons?: RealtimeReasonRow[] | null }) {
  const drops = rows.filter((r) => r.event !== 'resync_visible');
  const returns = summarizeTabReturns(rows);
  return (
    <Card>
      <CardHeader
        title="Conexão do tempo real"
        description="Quando o aviso automático de mensagens cai nos navegadores da equipe (últimas 24 horas). A tela reconecta sozinha e busca o que perdeu; aqui fica o registro."
      />
      <div className="space-y-4 p-4 sm:p-5">
        {drops.length === 0 ? (
          <p className="rounded-lg bg-surface-2/60 px-3 py-2 text-sm text-ink-2">Nenhuma queda registrada nas últimas 24 horas.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted">
                <tr>
                  <th className="py-1.5 pr-3 font-medium">O que aconteceu</th>
                  <th className="px-3 py-1.5 font-medium">Tela (canal)</th>
                  <th className="px-3 py-1.5 text-right font-medium">Vezes</th>
                  <th className="px-3 py-1.5 text-right font-medium">Pessoas</th>
                  <th className="px-3 py-1.5 text-right font-medium">Fora do ar (média)</th>
                  <th className="pl-3 py-1.5 text-right font-medium">Máximo</th>
                </tr>
              </thead>
              <tbody>
                {drops.map((r) => (
                  <tr key={`${r.event}|${r.channel}`} className="border-t border-line">
                    <td className="py-2 pr-3">{EVENT_LABEL[r.event] ?? r.event}</td>
                    <td className="px-3 py-2 font-mono text-xs text-ink-2">{r.channel}</td>
                    <td className="tabular px-3 py-2 text-right">{r.n}</td>
                    <td className="tabular px-3 py-2 text-right">{r.users}</td>
                    <td className="tabular px-3 py-2 text-right">{secs(r.avg_down_ms)}</td>
                    <td className="tabular pl-3 py-2 text-right text-muted">{secs(r.max_down_ms)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {drops.length > 0 && (
          <p className="text-xs text-muted">Sem tempo (-): o navegador não informou quanto durou a queda. “Voltou sozinho” traz o tempo que o canal ficou fora do ar.</p>
        )}
        {reasons && reasons.length > 0 && (
          <div className="overflow-x-auto">
            <p className="mb-1 text-xs font-medium text-ink">Motivo das quedas (as mais comuns)</p>
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted">
                <tr>
                  <th className="py-1.5 pr-3 font-medium">O que aconteceu</th>
                  <th className="px-3 py-1.5 font-medium">Motivo e contexto</th>
                  <th className="px-3 py-1.5 text-right font-medium">Vezes</th>
                  <th className="pl-3 py-1.5 text-right font-medium">Pessoas</th>
                </tr>
              </thead>
              <tbody>
                {reasons.map((r) => (
                  <tr key={`${r.event}|${r.detail}`} className="border-t border-line">
                    <td className="py-2 pr-3">{EVENT_LABEL[r.event] ?? r.event}</td>
                    <td className="px-3 py-2 text-xs text-ink-2">{r.detail}</td>
                    <td className="tabular px-3 py-2 text-right">{r.n}</td>
                    <td className="tabular pl-3 py-2 text-right">{r.users}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-1 text-xs text-muted">O contexto mostra se a aba estava oculta, se estava sem internet e se o login tinha vencido na hora da queda. Só quedas novas, depois desta atualização, trazem o contexto.</p>
          </div>
        )}
        {returns && (
          <p className="rounded-lg bg-surface-2/60 px-3 py-2 text-xs text-ink-2">
            <span className="font-medium text-ink">Voltas à aba (não são quedas):</span> {returns.people} {returns.people === 1 ? 'pessoa voltou' : 'pessoas voltaram'} à aba do sistema cerca de{' '}
            {returns.returns} {returns.returns === 1 ? 'vez' : 'vezes'}; ficaram fora da aba em média {secs(returns.avgAwayMs)} (máximo {secs(returns.maxAwayMs)}). Ao voltar, a tela busca o que perdeu.
          </p>
        )}
      </div>
    </Card>
  );
}
