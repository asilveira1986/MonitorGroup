import Link from 'next/link';
import { cn } from '@/lib/format';

const TABS = [
  { href: '/reports', label: 'Indicadores' },
  { href: '/reports/messages', label: 'Mensagens por período' },
  { href: '/reports/private-idle', label: 'Conversas privadas sem interação', privateOnly: true },
];

/** Abas dos relatórios (Gestão › Relatórios). A de conversas privadas só aparece onde o módulo está ligado. */
export function ReportTabs({ active, privateAllowed }: { active: string; privateAllowed: boolean }) {
  return (
    <nav aria-label="Tipos de relatório" className="-mt-1 mb-4 flex flex-wrap gap-1 border-b border-line print:hidden">
      {TABS.filter((t) => !t.privateOnly || privateAllowed).map((t) => {
        const on = t.href === active;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={on ? 'page' : undefined}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-sm font-medium',
              on ? 'border-brand text-brand-text' : 'border-transparent text-ink-2 hover:text-ink',
            )}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
