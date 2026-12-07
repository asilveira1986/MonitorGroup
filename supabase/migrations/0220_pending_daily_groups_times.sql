-- =====================================================================
-- Resumo diário de pendências: vários horários e grupos de destino.
--
--  * Horários: em vez de um só, até 6 por dia (pending_daily_whats_times,
--    "HH:MM"). Cada horário vale da hora marcada até 2 horas depois ou até
--    o próximo horário, o que vier antes; cada destinatário recebe um
--    resumo por horário. A coluna antiga pending_daily_whats_time fica,
--    espelhando o primeiro horário.
--  * Grupos: o resumo também pode ir para um ou mais grupos do WhatsApp
--    (pending_daily_whats_group_ids), com todos os grupos pendentes da
--    empresa. Sai pelo número conectado que participa do grupo escolhido,
--    como o aviso de alertas fora do expediente (0139).
--  * A fila de avisos da equipe (0106) ganha group_id; o worker envia ao
--    grupo quando ele está preenchido (phone fica vazio).
--  * Substitui queue_pending_daily() (0217) e send_pending_daily_test()
--    (0218): o "Testar agora" também vai para os grupos escolhidos.
-- =====================================================================

create or replace function public.pending_daily_times_ok(p text[])
returns boolean language sql immutable as $$
  select cardinality(p) between 1 and 6 and not exists (select 1 from unnest(p) t where t is null or t !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
$$;

alter table public.app_settings
  add column if not exists pending_daily_whats_times text[] not null default array['18:00'],
  add column if not exists pending_daily_whats_group_ids uuid[] not null default '{}';
update public.app_settings set pending_daily_whats_times = array[pending_daily_whats_time]
 where pending_daily_whats_times = array['18:00'] and pending_daily_whats_time <> '18:00';
alter table public.app_settings drop constraint if exists app_settings_pending_daily_times_chk;
alter table public.app_settings add constraint app_settings_pending_daily_times_chk
  check (public.pending_daily_times_ok(pending_daily_whats_times));

alter table public.team_whatsapp_queue
  add column if not exists group_id uuid references public.groups(id) on delete cascade;
alter table public.team_whatsapp_queue alter column phone drop not null;

-- o horário em vigor agora (o início, "HH:MM"), ou nulo
create or replace function public.pending_daily_slot(p_times text[], p_local timestamp)
returns text language sql immutable set search_path = public as $$
  select x.t
    from (select t, lead(t) over (order by t) as nxt from (select distinct unnest(p_times) as t) d) x
   where p_local >= p_local::date + x.t::time
     and p_local < least(p_local::date + x.t::time + interval '2 hours',
                         coalesce(p_local::date + x.nxt::time, 'infinity'::timestamp))
   limit 1
$$;

create or replace function public.queue_pending_daily()
returns int language plpgsql security definer set search_path = public as $$
declare
  s public.app_settings%rowtype;
  u record;
  v_gid uuid;
  v_tz text;
  v_local timestamp;
  v_slot text;
  v_day text;
  v_body text;
  v_phone text;
  v_key text;
  v_count int := 0;
begin
  for s in select * from public.app_settings where pending_daily_whats loop
    v_tz := coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo');
    v_local := now() at time zone v_tz;
    v_slot := public.pending_daily_slot(s.pending_daily_whats_times, v_local);
    continue when v_slot is null;
    v_day := to_char(v_local, 'YYYY-MM-DD') || ':' || v_slot;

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

    -- números e grupos escolhidos: todos os grupos pendentes da empresa
    if coalesce(array_length(s.pending_daily_whats_phones, 1), 0) > 0 or coalesce(array_length(s.pending_daily_whats_group_ids, 1), 0) > 0 then
      v_body := public.pending_daily_body(s, array(select g.id from public.groups g where g.company_id = s.company_id), v_local);
      if v_body is not null then
        for v_phone in select distinct public.normalize_whats_phone(x) from unnest(s.pending_daily_whats_phones) x loop
          continue when v_phone is null;
          insert into public.team_whatsapp_queue (company_id, user_id, phone, body, link_path, dedupe_key)
          values (s.company_id, null, v_phone, left(v_body, 4000), '/pending', 'pending-daily:' || s.company_id || ':' || v_day || ':tel:' || v_phone)
          on conflict (dedupe_key) do nothing;
          if found then
            v_count := v_count + 1;
          end if;
        end loop;
        for v_gid in
          select g.id from public.groups g
           where g.id = any(s.pending_daily_whats_group_ids) and g.company_id = s.company_id and g.removed_at is null
        loop
          insert into public.team_whatsapp_queue (company_id, user_id, phone, group_id, body, link_path, dedupe_key)
          values (s.company_id, null, null, v_gid, left(v_body, 4000), '/pending', 'pending-daily:' || s.company_id || ':' || v_day || ':grp:' || v_gid)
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

create or replace function public.send_pending_daily_test()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.app_settings%rowtype;
  v_local timestamp;
  v_body text;
  v_all text;
  v_phone text;
  v_gid uuid;
  v_stamp text := floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text;
  v_queued int := 0;
  v_groups int;
begin
  if not public.is_admin() then
    raise exception 'Só administradores testam o resumo.' using errcode = '42501';
  end if;
  select * into s from public.app_settings where company_id = public.current_company_id();
  if s.company_id is null then
    raise exception 'Configurações não encontradas.';
  end if;
  v_local := now() at time zone coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo');

  select count(*) into v_groups from public.groups g
   where g.company_id = s.company_id and g.monitored and g.removed_at is null and g.pending_since is not null;
  if v_groups = 0 then
    return jsonb_build_object('queued', 0, 'groups', 0);
  end if;

  -- quem clicou (precisa de telefone no perfil ou na equipe)
  v_body := public.pending_daily_body(s, public.visible_group_ids(), v_local);
  if v_body is not null and public.user_whatsapp_phone(auth.uid()) is not null then
    perform public.queue_team_whatsapp(s.company_id, auth.uid(), E'🧪 *Teste*\n' || v_body, '/pending', 'pending-daily-test:' || auth.uid() || ':' || v_stamp);
    v_queued := v_queued + 1;
  end if;

  -- os números e os grupos escolhidos
  v_all := public.pending_daily_body(s, array(select g.id from public.groups g where g.company_id = s.company_id), v_local);
  if v_all is not null then
    for v_phone in select distinct public.normalize_whats_phone(x) from unnest(s.pending_daily_whats_phones) x loop
      continue when v_phone is null;
      insert into public.team_whatsapp_queue (company_id, user_id, phone, body, link_path, dedupe_key)
      values (s.company_id, null, v_phone, left(E'🧪 *Teste*\n' || v_all, 4000), '/pending', 'pending-daily-test:tel:' || v_phone || ':' || v_stamp)
      on conflict (dedupe_key) do nothing;
      v_queued := v_queued + 1;
    end loop;
    for v_gid in
      select g.id from public.groups g
       where g.id = any(s.pending_daily_whats_group_ids) and g.company_id = s.company_id and g.removed_at is null
    loop
      insert into public.team_whatsapp_queue (company_id, user_id, phone, group_id, body, link_path, dedupe_key)
      values (s.company_id, null, null, v_gid, left(E'🧪 *Teste*\n' || v_all, 4000), '/pending', 'pending-daily-test:grp:' || v_gid || ':' || v_stamp)
      on conflict (dedupe_key) do nothing;
      v_queued := v_queued + 1;
    end loop;
  end if;
  return jsonb_build_object('queued', v_queued, 'groups', v_groups);
end;
$$;
revoke all on function public.send_pending_daily_test() from public, anon;
grant execute on function public.send_pending_daily_test() to authenticated;
