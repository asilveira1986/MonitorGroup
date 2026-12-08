import { AlertTriangle, Lock, MessageCircle } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Card, EmptyState, PageHeader } from '@/components/ui';
import { appSettings } from '@/lib/app-settings';
import { requireMenu } from '@/lib/auth';
import { cn, formatDateTime, formatPhone } from '@/lib/format';
import { filterIdle, IDLE_PRESETS, idleDays, lastSpeakerLabel, parseIdleDays, parseSpeaker, type IdleChat } from '@/lib/private-idle';
import { createClient } from '@/lib/supabase/server';
import { ApplyHint, isApplied, ReportsBackLink } from '../back-link';
import { IdleTable, type IdleRow } from './idle-table';

export const metadata: Metadata = { title: 'Monitor Group · Conversas privadas sem interação' };

const LIMIT = 2000;
const SELECT = 'h-9 rounded-xl border border-line bg-surface px-2 text-sm';

/**
 * Conversas privadas em aberto (não finalizadas) sem nenhuma mensagem, de qualquer lado, há X dias: a lista de clientes
 * parados, com responsável, número, última mensagem e quem falou por último. Cada pessoa vê as conversas que a RLS libera
 * (as suas e as sem responsável; administradores veem todas). Mesma permissão dos Relatórios.
 */
export default async function PrivateIdleReportPage({ searchParams }: PageProps<'/reports/private-idle'>) {
  await requireMenu('/reports');
  const sp = await searchParams;
  const supabase = await createClient();
  const [{ data: allowed }, { data: settings }] = await Promise.all([supabase.rpc('can_use_private_chats'), appSettings()]);
  const tz = settings?.timezone ?? 'America/Sao_Paulo';

  if (!allowed) {
    return (
      <>
        <PageHeader title="Conversas privadas sem interação" action={<ReportsBackLink />} />
        <Card>
          <EmptyState
            icon={<Lock />}
            title="Desligado nesta empresa"
            description="As conversas privadas não estão liberadas para esta empresa. Quem administra a plataforma liga em Empresas › Conversas privadas."
          />
        </Card>
      </>
    );
  }

  const days = parseIdleDays(sp.days);
  const speaker = parseSpeaker(sp.speaker);
  const assignee = typeof sp.assignee === 'string' && (sp.assignee === 'none' || /^[0-9a-f-]{36}$/i.test(sp.assignee)) ? sp.assignee : 'all';

  // os dados só carregam depois de aplicar os filtros
  const applied = isApplied(sp);
  const [{ data, error }, { data: instances }, { data: agentRows }] = await Promise.all([
    applied ? supabase.rpc('private_idle_report', { p_days: days, p_limit: LIMIT }) : Promise.resolve({ data: null, error: null }),
    supabase.from('whatsapp_instances').select('id, name, phone'),
    supabase.rpc('private_chat_agents'),
  ]);
  const all = (data ?? []) as IdleChat[];
  const agents = (agentRows ?? []) as { id: string; name: string }[];
  const agentName = new Map(agents.map((a) => [a.id, a.name]));
  const instanceName = new Map(((instances ?? []) as { id: string; name: string | null; phone: string | null }[]).map((i) => [i.id, i.name || formatPhone(i.phone)]));
  const now = new Date();

  const filtered = filterIdle(all, { speaker, assignee });
  const rows: IdleRow[] = filtered.map((c) => ({
    id: c.id,
    cliente: c.name || formatPhone(c.phone) || c.jid.split('@')[0],
    telefone: formatPhone(c.phone),
    responsavel: c.assigned_to ? (agentName.get(c.assigned_to) ?? 'Outro usuário') : 'Sem responsável',
    numero: instanceName.get(c.instance_id) ?? '—',
    ultima: formatDateTime(c.last_at, tz),
    dias: idleDays(c.last_at, now),
    falou: lastSpeakerLabel(c),
    previa: c.last_preview ?? '',
  }));

  const waitingClient = filtered.filter((c) => c.last_from_me === false).length;
  const link = (d: number) => {
    const q = new URLSearchParams({ days: String(d), aplicar: '1' });
    if (speaker !== 'all') q.set('speaker', speaker);
    if (assignee !== 'all') q.set('assignee', assignee);
    return `/reports/private-idle?${q.toString()}`;
  };

  return (
    <>
      <PageHeader
        title="Conversas privadas sem interação"
        description="Conversas privadas em aberto, sem nenhuma mensagem há pelo menos o número de dias escolhido."
        action={<ReportsBackLink />}
      />
      <div className="space-y-4">
        <form method="get" className="flex flex-wrap items-end gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm print:hidden">
          <input type="hidden" name="aplicar" value="1" />
          <div>
            <label htmlFor="idle-days" className="block text-xs text-muted">
              Sem interação há (dias)
            </label>
            <input id="idle-days" name="days" type="number" min={1} max={365} defaultValue={days} className={cn(SELECT, 'w-24')} />
          </div>
          <div>
            <label htmlFor="idle-speaker" className="block text-xs text-muted">
              Falou por último
            </label>
            <select id="idle-speaker" name="speaker" defaultValue={speaker} className={SELECT}>
              <option value="all">Cliente ou equipe</option>
              <option value="client">Cliente (aguarda a equipe)</option>
              <option value="team">Equipe (cliente não respondeu)</option>
            </select>
          </div>
          <div>
            <label htmlFor="idle-assignee" className="block text-xs text-muted">
              Responsável
            </label>
            <select id="idle-assignee" name="assignee" defaultValue={assignee} className={SELECT}>
              <option value="all">Todos</option>
              <option value="none">Sem responsável</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="h-9 rounded-xl bg-brand px-4 text-sm font-medium text-brand-ink hover:opacity-90">
            Aplicar
          </button>
          <div className="flex w-full flex-wrap gap-1.5" role="group" aria-label="Atalhos de dias">
            {IDLE_PRESETS.map((d) => (
              <Link
                key={d}
                href={link(d)}
                aria-current={d === days ? 'true' : undefined}
                className={cn(
                  'rounded-full border px-3 py-1 text-xs',
                  d === days ? 'border-brand bg-brand-soft text-brand-text' : 'border-line text-ink-2 hover:bg-surface-2',
                )}
              >
                {d} dias
              </Link>
            ))}
          </div>
        </form>

        {!applied ? (
          <ApplyHint />
        ) : error ? (
          <Card>
            <EmptyState
              icon={<AlertTriangle />}
              title="Não foi possível carregar o relatório"
              description={/private_idle_report/.test(error.message) ? 'Falta aplicar o script do banco (item 0230).' : error.message}
            />
          </Card>
        ) : rows.length === 0 ? (
          <Card>
            <EmptyState
              icon={<MessageCircle />}
              title="Nenhuma conversa parada"
              description={`Não há conversas privadas em aberto sem interação há ${days} dia(s) ou mais${speaker !== 'all' || assignee !== 'all' ? ' com esses filtros' : ''}.`}
            />
          </Card>
        ) : (
          <>
            <p className="text-sm text-ink-2">
              <span className="font-medium text-ink">{rows.length} conversa(s)</span> sem interação há {days} dia(s) ou mais
              {waitingClient > 0 && <> · {waitingClient} aguardando resposta da equipe</>}
              {all.length >= LIMIT && <> · mostrando as {LIMIT} mais paradas</>}
            </p>
            <IdleTable rows={rows} fileName={`conversas_privadas_sem_interacao_${days}_dias.csv`} />
          </>
        )}
      </div>
    </>
  );
}
