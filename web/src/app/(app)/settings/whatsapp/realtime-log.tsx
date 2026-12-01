import { Card, CardHeader } from '@/components/ui';

export type RealtimeLogRow = { event: string; channel: string; n: number; users: number; avg_down_ms: number | null; max_down_ms: number | null };

const EVENT_LABEL: Record<string, string> = {
  error: 'Erro no canal',
  timeout: 'Canal não respondeu',
  closed: 'Canal fechado',
  stale: 'Canal parado sem avisar',
  recovered: 'Voltou sozinho',
  resync_visible: 'Voltou à aba e buscou o que faltava',
  resync_online: 'Internet voltou e buscou o que faltava',
};
const secs = (ms: number | null) => (ms === null ? '-' : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/** Quedas do tempo real vistas pelos navegadores nas últimas 24 horas (0204): quantas, em quais telas e quanto tempo ficaram fora. */
export function RealtimeLog({ rows }: { rows: RealtimeLogRow[] }) {
  return (
    <Card>
      <CardHeader
        title="Conexão do tempo real"
        description="Quando o aviso automático de mensagens cai nos navegadores da equipe (últimas 24 horas). A tela reconecta sozinha e busca o que perdeu; aqui fica o registro."
      />
      <div className="p-4 sm:p-5">
        {rows.length === 0 ? (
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
                {rows.map((r) => (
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
      </div>
    </Card>
  );
}
