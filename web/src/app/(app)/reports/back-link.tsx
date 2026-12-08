import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';

/** Volta à lista de relatórios. */
export function ReportsBackLink() {
  return (
    <Link
      href="/reports"
      className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-line bg-surface px-3 text-sm text-ink-2 hover:bg-surface-2 hover:text-ink print:hidden"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden /> Relatórios
    </Link>
  );
}

/** Texto antes de aplicar os filtros: o relatório só carrega os dados depois do "Aplicar". */
export function ApplyHint() {
  return (
    <p className="rounded-2xl border border-dashed border-line px-4 py-8 text-center text-sm text-muted print:hidden">
      Escolha os filtros e clique em <span className="font-medium text-ink-2">Aplicar</span> para ver os dados.
    </p>
  );
}

/** O relatório mostra dados só quando a URL traz aplicar=1 (o botão Aplicar e os atalhos põem). */
export const isApplied = (sp: Record<string, unknown>) => sp.aplicar === '1';
