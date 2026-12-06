-- =====================================================================
-- Resumo diário dos grupos pendentes no WhatsApp da equipe.
--
--  * No fim do dia (horário escolhido em Configurações › Avisos
--    automáticos) cada pessoa recebe, no WhatsApp dela, a lista dos grupos
--    que ainda aguardam resposta e o link da tela "Aguardando resposta".
--  * Cada pessoa recebe só os grupos que ela enxerga (os mesmos da tela:
--    administrador e setor Geral veem todos; os demais, os do setor e os
--    em que são responsáveis). Quem não tem pendência não recebe nada.
--  * Usa a mesma fila dos outros avisos da equipe (0106); o worker chama
--    queue_pending_daily() a cada minuto. Um resumo por pessoa por dia, só
--    na janela de 2 horas a partir do horário escolhido.
--  * Começa desligado.
-- =====================================================================

alter table public.app_settings
  add column if not exists pending_daily_whats boolean not null default false,
  add column if not exists pending_daily_whats_template text,
  add column if not exists pending_daily_whats_time text not null default '18:00';
alter table public.app_settings drop constraint if exists app_settings_pending_daily_time_chk;
alter table public.app_settings add constraint app_settings_pending_daily_time_chk
  check (pending_daily_whats_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

-- "5h 20min", "45min"
create or replace function public.pending_wait_label(p_since timestamptz)
returns text language sql stable set search_path = public as $$
  select case
    when m >= 60 then (m / 60)::text || 'h' || case when m % 60 > 0 then ' ' || (m % 60)::text || 'min' else '' end
    else m::text || 'min'
  end
  from (select greatest(0, floor(extract(epoch from (now() - p_since)) / 60))::int as m) x
$$;
revoke all on function public.pending_wait_label(timestamptz) from public, anon, authenticated;

-- o worker chama a cada minuto; devolve quantos resumos entraram na fila
create or replace function public.queue_pending_daily()
returns int language plpgsql security definer set search_path = public as $$
declare
  s record;
  u record;
  v_tz text;
  v_local timestamp;
  v_start timestamp;
  v_day text;
  v_ids uuid[];
  v_total int;
  v_overdue int;
  v_list text;
  v_body text;
  v_count int := 0;
  c_max constant int := 15;
begin
  for s in select * from public.app_settings where pending_daily_whats loop
    v_tz := coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo');
    v_local := now() at time zone v_tz;
    v_start := v_local::date + s.pending_daily_whats_time::time;
    continue when v_local < v_start or v_local >= v_start + interval '2 hours';
    v_day := to_char(v_local, 'YYYY-MM-DD');

    for u in
      select p.id from public.profiles p
       where p.company_id = s.company_id and p.active
         and public.user_whatsapp_phone(p.id) is not null
         and not exists (select 1 from public.team_whatsapp_queue q
                          where q.dedupe_key = 'pending-daily:' || s.company_id || ':' || v_day || ':' || p.id)
    loop
      -- os grupos que esta pessoa enxerga: as regras de visible_group_ids() usam o usuário da sessão
      perform set_config('request.jwt.claim.sub', u.id::text, true);
      perform set_config('request.jwt.claims', json_build_object('sub', u.id)::text, true);
      v_ids := public.visible_group_ids();

      select count(*), count(*) filter (where (now() - g.pending_since) > make_interval(mins => coalesce(g.sla_minutes, s.default_sla_minutes)))
        into v_total, v_overdue
        from public.groups g
       where g.id = any(v_ids) and g.company_id = s.company_id
         and g.monitored and g.removed_at is null and g.pending_since is not null;
      continue when v_total = 0;

      select string_agg(x.line, E'\n' order by x.since)
        into v_list
        from (
          select g.pending_since as since,
                 '• *' || g.name || '* — ' || g.pending_count || ' msg, há ' || public.pending_wait_label(g.pending_since)
                   || case when (now() - g.pending_since) > make_interval(mins => coalesce(g.sla_minutes, s.default_sla_minutes)) then ' 🔴' else '' end as line
            from public.groups g
           where g.id = any(v_ids) and g.company_id = s.company_id
             and g.monitored and g.removed_at is null and g.pending_since is not null
           order by g.pending_since
           limit c_max
        ) x;
      if v_total > c_max then
        v_list := v_list || E'\n… e mais ' || (v_total - c_max) || ' grupo(s)';
      end if;

      v_body := replace(replace(replace(replace(
        coalesce(nullif(btrim(s.pending_daily_whats_template), ''),
                 E'🌙 *Pendências do dia*\n{total} grupo(s) ainda aguardando resposta{fora_sla}:\n\n{grupos}\n\nVer no painel: {link}'),
        '{total}', v_total::text),
        '{fora_sla}', case when v_overdue > 0 then ' (' || v_overdue || ' fora do SLA)' else '' end),
        '{grupos}', v_list),
        '{data}', to_char(v_local, 'DD/MM/YYYY'));

      perform public.queue_team_whatsapp(s.company_id, u.id, v_body, '/pending', 'pending-daily:' || s.company_id || ':' || v_day || ':' || u.id);
      v_count := v_count + 1;
    end loop;
  end loop;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v_count;
end;
$$;
revoke all on function public.queue_pending_daily() from public, anon, authenticated;
grant execute on function public.queue_pending_daily() to service_role;
