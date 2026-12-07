-- =====================================================================
-- Entradas e saídas no grupo, na conversa do painel.
--
--  * group_events: o worker grava quando alguém é adicionado ao grupo, entra
--    (por link ou convite), é removido ou sai. A conversa do grupo mostra uma
--    linha no horário do acontecimento ("João adicionou Maria", "Pedro saiu
--    do grupo"), como no WhatsApp.
--  * people e actor guardam o nome e o telefone da época (o nome pode mudar
--    depois); actor.is_me marca o número conectado como autor.
--  * Cada pessoa vê só os eventos dos grupos que já vê (as mesmas regras
--    dos membros do grupo). Só o worker grava.
-- =====================================================================

create table if not exists public.group_events (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  group_id   uuid not null references public.groups(id) on delete cascade,
  type       text not null check (type in ('added', 'joined', 'removed', 'left')),
  people     jsonb not null default '[]'::jsonb,
  actor      jsonb,
  created_at timestamptz not null default now()
);
create index if not exists group_events_group_idx on public.group_events (group_id, created_at desc);
alter table public.group_events enable row level security;
drop policy if exists group_events_read on public.group_events;
create policy group_events_read on public.group_events for select
  using (group_id in (select unnest(public.visible_group_ids())));
revoke all on public.group_events from anon, authenticated;
grant select on public.group_events to authenticated;
grant select, insert, update, delete on public.group_events to service_role;
do $$ begin
  begin alter publication supabase_realtime add table public.group_events; exception when others then null; end;
end $$;

notify pgrst, 'reload schema';
