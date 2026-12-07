-- =====================================================================
-- Resumo diário de pendências: lista de grupos da tela mais rápida.
--
--  * pending_daily_group_options() (0223) chamava internal_group_ids() uma
--    vez por grupo; com muitos grupos o banco passava do tempo limite e a
--    lista chegava vazia. Agora a lista de grupos internos é calculada uma
--    vez só e a ordem é estável (nome e id), para a tela buscar em páginas.
-- =====================================================================

create or replace function public.pending_daily_group_options()
returns table (id uuid, name text, instance_id uuid, internal boolean, jid text) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores configuram o resumo.' using errcode = '42501';
  end if;
  return query
    with internal_ids as materialized (
      select i as gid from public.internal_group_ids(public.current_company_id()) i
    )
    select g.id, g.name, g.instance_id, ii.gid is not null, g.jid
      from public.groups g
      left join internal_ids ii on ii.gid = g.id
     where g.company_id = public.current_company_id() and g.removed_at is null
     order by g.name, g.id;
end;
$$;
revoke all on function public.pending_daily_group_options() from public, anon;
grant execute on function public.pending_daily_group_options() to authenticated;
