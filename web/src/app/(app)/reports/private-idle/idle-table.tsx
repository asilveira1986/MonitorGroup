'use client';

import { Download } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/ui';
import { idleCsv } from '@/lib/private-idle';

export type IdleRow = {
  id: string;
  cliente: string;
  telefone: string;
  responsavel: string;
  numero: string;
  ultima: string;
  dias: number;
  falou: string;
  previa: string;
};

/** Tabela do relatório de conversas privadas sem interação, com exportação em CSV. */
export function IdleTable({ rows, fileName }: { rows: IdleRow[]; fileName: string }) {
  const exportCsv = () => {
    const blob = new Blob([idleCsv(rows)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="space-y-3">
      <div className="flex justify-end print:hidden">
        <Button size="sm" variant="secondary" onClick={exportCsv} disabled={rows.length === 0}>
          <Download className="h-3.5 w-3.5" /> Exportar (CSV)
        </Button>
      </div>
      <div className="overflow-x-auto rounded-2xl border border-line bg-surface">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead className="border-b border-line text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="px-3 py-2 font-medium">Cliente</th>
              <th className="px-3 py-2 font-medium">Responsável</th>
              <th className="px-3 py-2 font-medium">Número</th>
              <th className="px-3 py-2 font-medium">Última mensagem</th>
              <th className="px-3 py-2 text-right font-medium">Parada há</th>
              <th className="px-3 py-2 font-medium">Falou por último</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-line last:border-0 align-top">
                <td className="px-3 py-2">
                  <Link href={`/private?c=${r.id}`} className="font-medium text-ink hover:text-brand-text hover:underline">
                    {r.cliente}
                  </Link>
                  {r.telefone && r.telefone !== r.cliente && <div className="text-xs text-muted">{r.telefone}</div>}
                  {r.previa && <div className="mt-0.5 max-w-xs truncate text-xs text-ink-2">{r.previa}</div>}
                </td>
                <td className="px-3 py-2 text-ink-2">{r.responsavel}</td>
                <td className="px-3 py-2 text-ink-2">{r.numero}</td>
                <td className="px-3 py-2 text-ink-2">{r.ultima}</td>
                <td className="px-3 py-2 text-right font-medium tabular-nums">{r.dias === 1 ? '1 dia' : `${r.dias} dias`}</td>
                <td className="px-3 py-2">
                  <span className={r.falou === 'Cliente' ? 'text-warning-ink' : 'text-ink-2'}>{r.falou}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
