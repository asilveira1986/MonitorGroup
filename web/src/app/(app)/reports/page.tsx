import { BarChart3, FileBarChart, MessagesSquare } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/ui';
import { requireMenu } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';

export const metadata: Metadata = { title: 'Monitor Group · Relatórios' };

/** Lista dos relatórios: só os títulos. Cada um abre com os filtros e mostra os dados depois de aplicá-los. */
export default async function ReportsPage() {
  await requireMenu('/reports');
  const supabase = await createClient();
  const { data: privateAllowed } = await supabase.rpc('can_use_private_chats');
  const reports = [
    { href: '/reports/indicators', title: 'Indicadores', icon: FileBarChart },
    { href: '/reports/messages', title: 'Mensagens por período', icon: BarChart3 },
    ...(privateAllowed ? [{ href: '/reports/private-idle', title: 'Conversas privadas sem interação', icon: MessagesSquare }] : []),
  ] as const;
  return (
    <>
      <PageHeader title="Relatórios" />
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {reports.map((r) => (
          <li key={r.href}>
            <Link
              href={r.href}
              className="flex items-center gap-3 rounded-2xl border border-line bg-surface px-4 py-4 text-sm font-semibold text-ink shadow-sm hover:bg-surface-2"
            >
              <r.icon className="h-5 w-5 shrink-0 text-brand-text" aria-hidden />
              {r.title}
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
