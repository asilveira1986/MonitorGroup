-- =====================================================================
-- Resumo diário de pendências: cada grupo uma vez só.
--
--  * O mesmo grupo do WhatsApp aparece uma vez por número conectado que
--    participa dele (cópias com o mesmo jid, veja a 0166). A lista da tela
--    ganha o jid para mostrar cada grupo uma vez.
--  * No envio, duas cópias do mesmo grupo escolhidas juntas (ou uma de cada
--    número) viram uma só mensagem: fica a cópia do número de envio, quando
--    há um, ou a primeira.
--  * Substitui pending_daily_group_options() e pending_daily_targets() (0222).
-- =====================================================================

drop function if exists public.pending_daily_group_options();
create or replace function public.pending_daily_group_options()
returns table (id uuid, name text, instance_id uuid, internal boolean, jid text) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores configuram o resumo.' using errcode = '42501';
  end if;
  return query
    select g.id, g.name, g.instance_id, g.id in (select public.internal_group_ids(g.company_id)), g.jid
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
  select 'grp'::text, null::text, x.id
    from (
      select distinct on (coalesce(g.jid, g.id::text)) g.id
        from public.groups g
       where g.id = any(s.pending_daily_whats_group_ids) and g.company_id = s.company_id and g.removed_at is null
         and (s.pending_daily_whats_instance_id is null or g.instance_id = s.pending_daily_whats_instance_id)
       order by coalesce(g.jid, g.id::text), (g.instance_id is not distinct from s.pending_daily_whats_instance_id) desc, g.id
    ) x
$$;
revoke all on function public.pending_daily_targets(public.app_settings) from public, anon, authenticated;
