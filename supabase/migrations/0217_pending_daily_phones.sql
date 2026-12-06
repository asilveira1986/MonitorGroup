-- =====================================================================
-- Resumo diário de pendências: números escolhidos.
--
--  * Além da equipe (cada pessoa com os grupos que enxerga), o resumo pode ir
--    para números digitados em Configurações › Avisos automáticos — um ou
--    vários, mesmo de quem não usa o sistema. Esses números recebem o resumo
--    com todos os grupos pendentes da empresa.
--  * "Enviar para a equipe" liga/desliga o envio individual (padrão: ligado,
--    como já era).
--  * Substitui queue_pending_daily() da 0216 (mesmas regras de janela e de
--    um resumo por destinatário por dia).
-- =====================================================================

alter table public.app_settings
  add column if not exists pending_daily_whats_phones text[] not null default '{}',
  add column if not exists pending_daily_whats_team boolean not null default true;

-- número só com dígitos, com 55 no Brasil; nulo se não parecer um telefone
create or replace function public.normalize_whats_phone(p text)
returns text language sql immutable set search_path = public as $$
  select case when length(d) between 10 and 11 then '55' || d
              when length(d) between 12 and 15 then d end
    from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
$$;
revoke all on function public.normalize_whats_phone(text) from public, anon, authenticated;

-- texto do resumo para um conjunto de grupos; nulo se não há pendência
create or replace function public.pending_daily_body(s public.app_settings, p_ids uuid[], p_local timestamp)
returns text language plpgsql stable security definer set search_path = public as $$
declare
  v_total int;
  v_overdue int;
  v_list text;
  c_max constant int := 15;
begin
  select count(*), count(*) filter (where (now() - g.pending_since) > make_interval(mins => coalesce(g.sla_minutes, s.default_sla_minutes)))
    into v_total, v_overdue
    from public.groups g
   where g.id = any(p_ids) and g.company_id = s.company_id
     and g.monitored and g.removed_at is null and g.pending_since is not null;
  if v_total = 0 then
    return null;
  end if;

  select string_agg(x.line, E'\n' order by x.since)
    into v_list
    from (
      select g.pending_since as since,
             '• *' || g.name || '* — ' || g.pending_count || ' msg, há ' || public.pending_wait_label(g.pending_since)
               || case when (now() - g.pending_since) > make_interval(mins => coalesce(g.sla_minutes, s.default_sla_minutes)) then ' 🔴' else '' end as line
        from public.groups g
       where g.id = any(p_ids) and g.company_id = s.company_id
         and g.monitored and g.removed_at is null and g.pending_since is not null
       order by g.pending_since
       limit c_max
    ) x;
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

-- o worker chama a cada minuto; devolve quantos resumos entraram na fila
create or replace function public.queue_pending_daily()
returns int language plpgsql security definer set search_path = public as $$
declare
  s public.app_settings%rowtype;
  u record;
  v_tz text;
  v_local timestamp;
  v_start timestamp;
  v_day text;
  v_body text;
  v_phone text;
  v_key text;
  v_count int := 0;
begin
  for s in select * from public.app_settings where pending_daily_whats loop
    v_tz := coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo');
    v_local := now() at time zone v_tz;
    v_start := v_local::date + s.pending_daily_whats_time::time;
    continue when v_local < v_start or v_local >= v_start + interval '2 hours';
    v_day := to_char(v_local, 'YYYY-MM-DD');

    -- a equipe: cada pessoa com os grupos que enxerga (visible_group_ids() usa o usuário da sessão)
    if s.pending_daily_whats_team then
      for u in
        select p.id from public.profiles p
         where p.company_id = s.company_id and p.active
           and public.user_whatsapp_phone(p.id) is not null
           and not exists (select 1 from public.team_whatsapp_queue q
                            where q.dedupe_key = 'pending-daily:' || s.company_id || ':' || v_day || ':' || p.id)
      loop
        perform set_config('request.jwt.claim.sub', u.id::text, true);
        perform set_config('request.jwt.claims', json_build_object('sub', u.id)::text, true);
        v_body := public.pending_daily_body(s, public.visible_group_ids(), v_local);
        if v_body is not null then
          perform public.queue_team_whatsapp(s.company_id, u.id, v_body, '/pending', 'pending-daily:' || s.company_id || ':' || v_day || ':' || u.id);
          v_count := v_count + 1;
        end if;
      end loop;
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claims', '', true);
    end if;

    -- os números escolhidos: todos os grupos pendentes da empresa
    if coalesce(array_length(s.pending_daily_whats_phones, 1), 0) > 0 then
      v_body := public.pending_daily_body(s, array(select g.id from public.groups g where g.company_id = s.company_id), v_local);
      if v_body is not null then
        for v_phone in select distinct public.normalize_whats_phone(x) from unnest(s.pending_daily_whats_phones) x loop
          continue when v_phone is null;
          v_key := 'pending-daily:' || s.company_id || ':' || v_day || ':tel:' || v_phone;
          insert into public.team_whatsapp_queue (company_id, user_id, phone, body, link_path, dedupe_key)
          values (s.company_id, null, v_phone, left(v_body, 4000), '/pending', v_key)
          on conflict (dedupe_key) do nothing;
          if found then
            v_count := v_count + 1;
          end if;
        end loop;
      end if;
    end if;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.queue_pending_daily() from public, anon, authenticated;
grant execute on function public.queue_pending_daily() to service_role;
