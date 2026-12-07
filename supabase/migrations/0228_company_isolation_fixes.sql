-- =====================================================================
-- Isolamento por empresa: correções da auditoria (docs/AUDITORIA_ISOLAMENTO.md)
--
--  1) worker_status: qualquer usuário ativo de qualquer empresa lia o sinal de vida do worker, cuja lista
--     de sessões traz o número de WhatsApp conectado de TODAS as empresas. A leitura direta da tabela sai
--     para os usuários; o painel passa a usar worker_status_view(), que não devolve as sessões.
--  2) update_demand, register_demand_followup e retry_group_message (SECURITY DEFINER, ignoram a RLS) só
--     conferiam o papel de quem chamava. Agora só alcançam registros da empresa de quem chama; o worker
--     (service_role) continua alcançando todas.
-- =====================================================================

-- o registro é da empresa de quem chama, ou quem chama é o worker
create or replace function public.same_company_or_service(p_company uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(auth.role(), '') = 'service_role' or p_company = public.current_company_id()
$$;
revoke all on function public.same_company_or_service(uuid) from public, anon;
grant execute on function public.same_company_or_service(uuid) to authenticated, service_role;

-- ---------------------------------------------------------- 1) worker_status
drop policy if exists worker_status_read on public.worker_status;
revoke select on public.worker_status from anon, authenticated;

-- sinal de vida do worker para a tela de conexões, sem a lista de sessões (números de todas as empresas)
create or replace function public.worker_status_view()
returns table (id text, last_seen_at timestamptz, whatsapp_version text, version text, info jsonb)
language sql stable security definer set search_path = public as $$
  select w.id, w.last_seen_at, w.whatsapp_version, w.version, coalesce(w.info, '{}'::jsonb) - 'sessions'
    from public.worker_status w
   where public.is_active_user() and w.id in ('main', 'standby')
$$;
revoke all on function public.worker_status_view() from public, anon;
grant execute on function public.worker_status_view() to authenticated, service_role;

-- ---------------------------------------- 2) funções que ignoram a RLS, por empresa
create or replace function public.update_demand(
  p_id uuid, p_changes jsonb, p_message_id uuid default null, p_actor text default null
)
returns public.demands
language plpgsql security definer set search_path = public
as $$
declare
  v_old public.demands%rowtype;
  v_new public.demands%rowtype;
  v_key text;
begin
  if not public.can_manage_demands() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  for v_key in select jsonb_object_keys(p_changes) loop
    if v_key not in ('status', 'assignee_id', 'promised_at', 'description', 'type', 'confirmed') then
      raise exception 'Campo % não pode ser alterado', v_key;
    end if;
  end loop;

  select * into v_old from public.demands where id = p_id and public.same_company_or_service(company_id) for update;
  if not found then raise exception 'Demanda não encontrada'; end if;
  v_new := v_old;

  if p_changes ? 'status' and (p_changes->>'status') is distinct from v_old.status then
    v_new.status := p_changes->>'status';
    if v_new.status = 'entregue' then
      v_new.delivered_at := now();
    elsif v_old.status = 'entregue' and v_new.status in ('aberta', 'em_andamento') then
      -- entregue e reaberta = retrabalho
      v_new.reopened_count := v_old.reopened_count + 1;
      v_new.delivered_at := null;
      v_new.confirmed_at := null;
      v_new.confirmation_message_id := null;
      perform public.demand_event(p_id, 'reopened', v_old.status, v_new.status, p_message_id, p_actor);
    end if;
    perform public.demand_event(p_id, 'status', v_old.status, v_new.status, p_message_id, p_actor);
  end if;

  if p_changes ? 'assignee_id' and (p_changes->>'assignee_id')::uuid is distinct from v_old.assignee_id then
    v_new.assignee_id := (p_changes->>'assignee_id')::uuid;
    perform public.demand_event(p_id, 'assigned',
      (select name from public.team_members where id = v_old.assignee_id),
      (select name from public.team_members where id = v_new.assignee_id), p_message_id, p_actor);
  end if;

  if p_changes ? 'promised_at' and (p_changes->>'promised_at')::timestamptz is distinct from v_old.promised_at then
    v_new.promised_at := (p_changes->>'promised_at')::timestamptz;
    perform public.demand_event(p_id, 'promised', v_old.promised_at::text, v_new.promised_at::text, p_message_id, p_actor);
  end if;

  if p_changes ? 'description' and coalesce(trim(p_changes->>'description'), '') <> ''
     and p_changes->>'description' is distinct from v_old.description then
    v_new.description := left(trim(p_changes->>'description'), 1000);
    perform public.demand_event(p_id, 'edited', 'descrição', null, p_message_id, p_actor);
  end if;

  if p_changes ? 'type' and nullif(trim(p_changes->>'type'), '') is distinct from v_old.type then
    v_new.type := nullif(trim(p_changes->>'type'), '');
    perform public.demand_event(p_id, 'edited', v_old.type, v_new.type, p_message_id, p_actor);
  end if;

  if p_changes ? 'confirmed' then
    if (p_changes->>'confirmed')::boolean and v_old.confirmed_at is null then
      v_new.confirmed_at := now();
      v_new.confirmation_message_id := p_message_id;
      perform public.demand_event(p_id, 'confirmed', null, null, p_message_id, p_actor);
    elsif not (p_changes->>'confirmed')::boolean and v_old.confirmed_at is not null then
      v_new.confirmed_at := null;
      v_new.confirmation_message_id := null;
      perform public.demand_event(p_id, 'unconfirmed', null, null, p_message_id, p_actor);
    end if;
  end if;

  update public.demands set
    status = v_new.status, assignee_id = v_new.assignee_id, promised_at = v_new.promised_at,
    description = v_new.description, type = v_new.type, delivered_at = v_new.delivered_at,
    confirmed_at = v_new.confirmed_at, confirmation_message_id = v_new.confirmation_message_id,
    reopened_count = v_new.reopened_count, updated_at = now()
  where id = p_id and company_id = v_old.company_id
  returning * into v_new;

  if p_message_id is not null then
    update public.messages set demand_id = p_id where id = p_message_id and demand_id is null
      and group_id in (select g.id from public.groups g where g.company_id = v_old.company_id);
  end if;
  return v_new;
end;
$$;
create or replace function public.register_demand_followup(
  p_id uuid, p_message_id uuid default null, p_actor text default null
)
returns public.demands
language plpgsql security definer set search_path = public
as $$
declare v_d public.demands%rowtype;
begin
  if not public.can_manage_demands() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update public.demands set followups_count = followups_count + 1, updated_at = now()
  where id = p_id and public.same_company_or_service(company_id) returning * into v_d;
  if not found then raise exception 'Demanda não encontrada'; end if;
  perform public.demand_event(p_id, 'followup', null, v_d.followups_count::text, p_message_id, p_actor);
  if p_message_id is not null then
    update public.messages set demand_id = p_id where id = p_message_id and demand_id is null
      and group_id in (select g.id from public.groups g where g.company_id = v_d.company_id);
  end if;
  return v_d;
end;
$$;
create or replace function public.retry_group_message(p_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.can_reply() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update public.outgoing_messages
  set status = 'pending', error = null, created_at = now()
  where id = p_id and status = 'failed' and public.same_company_or_service(company_id);
end;
$$;
grant execute on function public.update_demand(uuid, jsonb, uuid, text) to authenticated, service_role;
grant execute on function public.register_demand_followup(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.retry_group_message(uuid) to authenticated;

notify pgrst, 'reload schema';
