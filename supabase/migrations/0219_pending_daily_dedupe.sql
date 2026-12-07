-- =====================================================================
-- Resumo diário de pendências: sem a quantidade de mensagens e sem repetir
-- o mesmo grupo.
--
--  * A linha de cada grupo traz só o tempo sem resposta ("há 5h 20min").
--  * O mesmo grupo do WhatsApp aparece uma vez por número conectado que
--    participa dele (ex.: Cível e Trabalhista, veja a 0166). No resumo ele
--    entra uma vez só, com o maior tempo de espera entre as cópias, e conta
--    uma vez no total.
--  * Substitui pending_daily_body() da 0217.
-- =====================================================================

create or replace function public.pending_daily_body(s public.app_settings, p_ids uuid[], p_local timestamp)
returns text language plpgsql stable security definer set search_path = public as $$
declare
  v_total int;
  v_overdue int;
  v_list text;
  c_max constant int := 15;
begin
  -- uma linha por grupo do WhatsApp (mesmo jid = cópias em números diferentes): a espera mais antiga
  with p as (
    select x.name, x.pending_since as since,
           (now() - x.pending_since) > make_interval(mins => coalesce(x.sla_minutes, s.default_sla_minutes)) as late
      from (
        select distinct on (coalesce(g.jid, g.id::text)) g.name, g.pending_since, g.sla_minutes
          from public.groups g
         where g.id = any(p_ids) and g.company_id = s.company_id
           and g.monitored and g.removed_at is null and g.pending_since is not null
         order by coalesce(g.jid, g.id::text), g.pending_since
      ) x
  )
  select count(*), count(*) filter (where late),
         (select string_agg(l.line, E'\n' order by l.since)
            from (select r.since, '• *' || r.name || '* — há ' || public.pending_wait_label(r.since) || case when r.late then ' 🔴' else '' end as line
                    from p r order by r.since limit c_max) l)
    into v_total, v_overdue, v_list
    from p;
  if v_total = 0 then
    return null;
  end if;
  if v_total > c_max then
    v_list := v_list || E'\n… e mais ' || (v_total - c_max) || ' grupo(s)';
  end if;

  return replace(replace(replace(replace(
    coalesce(nullif(btrim(s.pending_daily_whats_template), ''),
             E'🌙 *Pendências do dia*\n{total} grupo(s) ainda aguardando resposta{fora_sla}:\n\n{grupos}\n\nVer no painel: {link}'),
    '{total}', v_total::text),
    '{fora_sla}', case when v_overdue > 0 then ' (' || v_overdue || ' fora do SLA)' else '' end),
    '{grupos}', v_list),
    '{data}', to_char(p_local, 'DD/MM/YYYY'));
end;
$$;
revoke all on function public.pending_daily_body(public.app_settings, uuid[], timestamp) from public, anon, authenticated;
