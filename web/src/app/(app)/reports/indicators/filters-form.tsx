import { Button, Field, Select } from '@/components/ui';

const PERIODS = [
  { value: 'today', label: 'Hoje' },
  { value: 'yesterday', label: 'Ontem' },
  { value: '7d', label: 'Últimos 7 dias' },
  { value: '30d', label: 'Últimos 30 dias' },
  { value: '90d', label: 'Últimos 90 dias' },
];

/** Filtros do relatório de indicadores: o botão Aplicar põe aplicar=1 na URL e só então os dados carregam. */
export function IndicatorFiltersForm({
  period,
  groupId,
  memberId,
  groups,
  members,
}: {
  period: string;
  groupId: string | null;
  memberId: string | null;
  groups: { id: string; name: string }[];
  members: { id: string; name: string }[];
}) {
  return (
    <form method="get" className="grid gap-3 rounded-2xl border border-line bg-surface p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-[repeat(3,minmax(0,1fr))_auto] lg:items-end print:hidden">
      <input type="hidden" name="aplicar" value="1" />
      <Field label="Período">
        <Select name="period" defaultValue={PERIODS.some((p) => p.value === period) ? period : '7d'} aria-label="Período">
          {PERIODS.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Grupo">
        <Select name="group" defaultValue={groupId ?? ''} aria-label="Filtrar por grupo">
          <option value="">Todos os grupos</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Atendente">
        <Select name="member" defaultValue={memberId ?? ''} aria-label="Filtrar por atendente">
          <option value="">Todos os atendentes</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </Select>
      </Field>
      <Button type="submit" className="w-full lg:w-auto">
        Aplicar
      </Button>
    </form>
  );
}
