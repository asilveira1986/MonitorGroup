-- =====================================================================
-- Resumo diário de pendências: volta a oferecer todos os grupos.
--
--  * A tela lista todos os grupos em que o número ainda está (não só os
--    internos, 0221), com a marca "interno" nos que só têm a equipe.
--  * O envio não confere mais se o grupo é interno: vai para os grupos
--    escolhidos (e do número de envio, quando há um).
--  * Substitui pending_daily_group_options() e pending_daily_targets().
-- =====================================================================

drop function if exists public.pending_daily_group_options();
create or replace function public.pending_daily_group_options()
returns table (id uuid, name text, instance_id uuid, internal boolean) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores configuram o resumo.' using errcode = '42501';
  end if;
  return query
    select g.id, g.name, g.instance_id, g.id in (select public.internal_group_ids(g.company_id))
      from public.groups g
     where g.company_id = public.current_company_id() and g.removed_at is null
     order by g.name;
end;
$$;
revoke all on function public.pending_daily_group_options() from public, anon;
grant execute on function public.pending_daily_group_options() to authenticated;

create or replace function public.pending_daily_targets(s public.app_settings)
returns table (kind text, phone text, group_id uuid) language sql stable security definer set search_path = public as $$
  select 'tel'::text, n.p, null::uuid
    from (select distinct public.normalize_whats_phone(x) as p from unnest(s.pending_daily_whats_phones) x) n
   where n.p is not null
  union all
  select 'grp'::text, null::text, g.id
    from public.groups g
   where g.id = any(s.pending_daily_whats_group_ids) and g.company_id = s.company_id and g.removed_at is null
     and (s.pending_daily_whats_instance_id is null or g.instance_id = s.pending_daily_whats_instance_id)
$$;
revoke all on function public.pending_daily_targets(public.app_settings) from public, anon, authenticated;
