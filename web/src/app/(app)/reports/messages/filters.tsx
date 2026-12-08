'use client';

import { CalendarRange, MessagesSquare, Users } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, Field, Input, Select } from '@/components/ui';
import { cn } from '@/lib/format';
import { rangePresets } from '@/lib/messages-range';

/**
 * Filtros da tela "Mensagens por período": De/Até livres, atalhos, origem (grupos ou privadas) e grupo.
 * Tudo vai para a URL (a tela é gerada no servidor, com as permissões de quem vê).
 */
export function MessagesFilters({
  from,
  to,
  today,
  origin,
  group,
  groups,
  privateAllowed,
}: {
  from: string;
  to: string;
  today: string;
  origin: 'grupos' | 'privado';
  group: string | null;
  groups: { id: string; name: string }[];
  privateAllowed: boolean;
}) {
  const router = useRouter();
  const [start, setStart] = useState(from);
  const [end, setEnd] = useState(to);
  const [orig, setOrig] = useState(origin);
  const [grp, setGrp] = useState(group ?? '');
  const presets = rangePresets(today);

  const go = (next: { from: string; to: string; origin?: string; group?: string }) => {
    const q = new URLSearchParams({ from: next.from, to: next.to, aplicar: '1' });
    const o = next.origin ?? orig;
    if (o === 'privado') q.set('origem', 'privado');
    const g = next.group ?? grp;
    if (o !== 'privado' && g) q.set('group', g);
    router.push(`/reports/messages?${q.toString()}`);
  };

  return (
    <div className="space-y-3 rounded-2xl border border-line bg-surface p-4 shadow-sm print:hidden">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Atalhos de período">
        {presets.map((p) => {
          const on = p.from === from && p.to === to;
          return (
            <button
              key={p.key}
              type="button"
              aria-pressed={on}
              onClick={() => {
                setStart(p.from);
                setEnd(p.to);
                go({ from: p.from, to: p.to });
              }}
              className={cn(
                'rounded-full border px-3 py-1 text-xs font-medium',
                on ? 'border-ink bg-ink text-bg' : 'border-line text-ink-2 hover:border-ink-2 hover:text-ink',
              )}
            >
              {p.label}
            </button>
          );
        })}
      </div>
      <form
        className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))_auto] lg:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          go({ from: start || from, to: end || to });
        }}
      >
        <Field label="De">
          <Input type="date" value={start} max={end || today} onChange={(e) => setStart(e.target.value)} aria-label="Data inicial" />
        </Field>
        <Field label="Até">
          <Input type="date" value={end} min={start} max={today} onChange={(e) => setEnd(e.target.value)} aria-label="Data final" />
        </Field>
        {privateAllowed ? (
          <Field label="Mensagens de">
            <Select
              value={orig}
              onChange={(e) => {
                const v = e.target.value as 'grupos' | 'privado';
                setOrig(v);
                if (v === 'privado') setGrp('');
              }}
              aria-label="Grupos ou conversas privadas"
            >
              <option value="grupos">Grupos</option>
              <option value="privado">Conversas privadas</option>
            </Select>
          </Field>
        ) : (
          <div />
        )}
        {orig === 'grupos' ? (
          <Field label="Grupo">
            <Select value={grp} onChange={(e) => setGrp(e.target.value)} aria-label="Filtrar por grupo">
              <option value="">Todos os grupos</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </Select>
          </Field>
        ) : (
          <div />
        )}
        <Button type="submit" className="w-full lg:w-auto">
          <CalendarRange className="h-4 w-4" aria-hidden /> Ver período
        </Button>
      </form>
      <p className="flex items-center gap-1.5 text-xs text-muted">
        {orig === 'privado' ? <MessagesSquare className="h-3.5 w-3.5" aria-hidden /> : <Users className="h-3.5 w-3.5" aria-hidden />}
        {orig === 'privado' ? 'Conversas privadas que você pode ver.' : 'Grupos monitorados que você pode ver.'} Um dia só mostra hora a hora; mais de um dia, dia a dia.
      </p>
    </div>
  );
}
