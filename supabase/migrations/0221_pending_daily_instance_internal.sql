-- =====================================================================
-- Resumo diário de pendências: número que envia e só grupos internos.
--
--  * Número de envio: pending_daily_whats_instance_id escolhe por qual
--    número conectado o resumo sai para a equipe e para os números
--    digitados (vazio = o primeiro conectado, como antes). Com um número
--    escolhido, os grupos de destino são os dele. A fila de avisos (0106)
--    ganha instance_id; o worker envia por esse número e, se ele não está
--    conectado, o envio falha (não troca de número sozinho).
--  * Só grupos internos: um grupo é interno quando tem participantes e todos
--    são da equipe (Pessoas, pelo telefone ou identificador) ou números
--    conectados da empresa — nenhum cliente. internal_group_ids() lista;
--    pending_daily_group_options() entrega a lista à tela (administrador).
--    A conferência vale também na hora de enviar: um grupo que passou a ter
--    cliente deixa de receber o resumo.
--  * Substitui queue_pending_daily() e send_pending_daily_test() (0220); os
--    destinos (números e grupos) saem de pending_daily_targets().
-- =====================================================================

alter table public.app_settings
  add column if not exists pending_daily_whats_instance_id uuid references public.whatsapp_instances(id) on delete set null;
alter table public.team_whatsapp_queue
  add column if not exists instance_id uuid references public.whatsapp_instances(id) on delete set null;

-- grupos internos da empresa: com participantes e só gente da equipe (ou os números conectados)
create or replace function public.internal_group_ids(p_company uuid)
returns setof uuid language sql stable security definer set search_path = public as $$
  select g.id
    from public.groups g
   where g.company_id = p_company and g.removed_at is null
     and exists (select 1 from public.group_participants gp where gp.group_id = g.id and gp.left_at is null)
     and not exists (
       select 1 from public.group_participants gp
        where gp.group_id = g.id and gp.left_at is null
          and not exists (
            select 1 from public.team_members t
             where t.company_id = g.company_id and t.active
               and (t.jid in (gp.jid, gp.lid)
                    or (gp.phone is not null and regexp_replace(coalesce(t.phone, ''), '\D', '', 'g') = regexp_replace(gp.phone, '\D', '', 'g')))
          )
          and not exists (
            select 1 from public.whatsapp_instances w
             where w.company_id = g.company_id and gp.phone is not null
               and regexp_replace(coalesce(w.phone, ''), '\D', '', 'g') = regexp_replace(gp.phone, '\D', '', 'g')
          )
     )
$$;
revoke all on function public.internal_group_ids(uuid) from public, anon, authenticated;

-- a lista de grupos que a tela oferece como destino
create or replace function public.pending_daily_group_options()
returns table (id uuid, name text, instance_id uuid) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores configuram o resumo.' using errcode = '42501';
  end if;
  return query
    select g.id, g.name, g.instance_id
      from public.groups g
     where g.id in (select public.internal_group_ids(public.current_company_id()))
     order by g.name;
end;
$$;
revoke all on function public.pending_daily_group_options() from public, anon;
grant execute on function public.pending_daily_group_options() to authenticated;

-- números e grupos escolhidos (fora a equipe): só números válidos e grupos internos do número escolhido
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
     and g.id in (select public.internal_group_ids(s.company_id))
$$;
revoke all on function public.pending_daily_targets(public.app_settings) from public, anon, authenticated;

create or replace function public.queue_pending_daily()
returns int language plpgsql security definer set search_path = public as $$
declare
  s public.app_settings%rowtype;
  u record;
  t record;
  v_tz text;
  v_local timestamp;
  v_slot text;
  v_day text;
  v_body text;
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
          v_key := 'pending-daily:' || s.company_id || ':' || v_day || ':' || u.id;
          perform public.queue_team_whatsapp(s.company_id, u.id, v_body, '/pending', v_key);
          update public.team_whatsapp_queue set instance_id = s.pending_daily_whats_instance_id where dedupe_key = v_key;
          v_count := v_count + 1;
        end if;
      end loop;
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claims', '', true);
    end if;

    -- números e grupos escolhidos: todos os grupos pendentes da empresa
    v_body := public.pending_daily_body(s, array(select g.id from public.groups g where g.company_id = s.company_id), v_local);
    if v_body is not null then
      for t in select * from public.pending_daily_targets(s) loop
        insert into public.team_whatsapp_queue (company_id, user_id, phone, group_id, instance_id, body, link_path, dedupe_key)
        values (s.company_id, null, t.phone, t.group_id, case when t.kind = 'tel' then s.pending_daily_whats_instance_id end,
                left(v_body, 4000), '/pending',
                'pending-daily:' || s.company_id || ':' || v_day || ':' || t.kind || ':' || coalesce(t.phone, t.group_id::text))
        on conflict (dedupe_key) do nothing;
        if found then
          v_count := v_count + 1;
        end if;
      end loop;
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
  t record;
  v_local timestamp;
  v_body text;
  v_all text;
  v_key text;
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
    v_key := 'pending-daily-test:' || auth.uid() || ':' || v_stamp;
    perform public.queue_team_whatsapp(s.company_id, auth.uid(), E'🧪 *Teste*\n' || v_body, '/pending', v_key);
    update public.team_whatsapp_queue set instance_id = s.pending_daily_whats_instance_id where dedupe_key = v_key;
    v_queued := v_queued + 1;
  end if;

  -- os números e os grupos escolhidos
  v_all := public.pending_daily_body(s, array(select g.id from public.groups g where g.company_id = s.company_id), v_local);
  if v_all is not null then
    for t in select * from public.pending_daily_targets(s) loop
      insert into public.team_whatsapp_queue (company_id, user_id, phone, group_id, instance_id, body, link_path, dedupe_key)
      values (s.company_id, null, t.phone, t.group_id, case when t.kind = 'tel' then s.pending_daily_whats_instance_id end,
              left(E'🧪 *Teste*\n' || v_all, 4000), '/pending',
              'pending-daily-test:' || t.kind || ':' || coalesce(t.phone, t.group_id::text) || ':' || v_stamp)
      on conflict (dedupe_key) do nothing;
      v_queued := v_queued + 1;
    end loop;
  end if;
  return jsonb_build_object('queued', v_queued, 'groups', v_groups);
end;
$$;
revoke all on function public.send_pending_daily_test() from public, anon;
grant execute on function public.send_pending_daily_test() to authenticated;
