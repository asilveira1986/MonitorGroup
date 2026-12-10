-- =====================================================================
-- Encaminhar a conversa de um grupo para outro setor.
--
-- Caso: o cliente fala com o Cível, mas tem um assunto trabalhista. Alguém do Cível encaminha a conversa
-- para o setor Trabalhista, com um recado. O setor de destino:
--   * recebe um aviso (push) e vê a conversa em "Aguardando resposta › Encaminhadas para o meu setor";
--   * passa a ENXERGAR o grupo e a RESPONDER pelo grupo enquanto o encaminhamento estiver aberto;
--   * o grupo some da lista de pendências do setor de origem enquanto isso (a pendência fica só com o destino).
-- O encaminhamento fecha quando alguém do setor de destino conclui, ou quando responde o cliente pelo grupo.
-- O grupo continua no setor de origem (groups.sector_id não muda); a permissão do destino só vale com o encaminhamento aberto.
-- =====================================================================

create table if not exists public.group_handoffs (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.companies(id) on delete cascade,
  group_id          uuid not null references public.groups(id) on delete cascade,
  from_sector_id    uuid references public.sectors(id) on delete set null,
  to_sector_id      uuid not null references public.sectors(id) on delete cascade,
  requested_by      uuid references public.profiles(id) on delete set null,
  requested_by_name text,
  message_id        uuid references public.messages(id) on delete set null,
  note              text not null check (length(btrim(note)) between 1 and 1000),
  status            text not null default 'open' check (status in ('open', 'done')),
  created_at        timestamptz not null default now(),
  done_at           timestamptz,
  done_by           uuid references public.profiles(id) on delete set null
);
create index if not exists group_handoffs_group_idx on public.group_handoffs (group_id, created_at desc);
create index if not exists group_handoffs_open_to_idx on public.group_handoffs (to_sector_id) where status = 'open';
create unique index if not exists group_handoffs_one_open_idx on public.group_handoffs (group_id, to_sector_id) where status = 'open';

-- grupos com encaminhamento aberto para algum setor do usuário
create or replace function public.my_handoff_group_ids()
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct h.group_id), '{}')
    from public.group_handoffs h
    join public.sector_members sm on sm.sector_id = h.to_sector_id and sm.user_id = auth.uid()
   where h.status = 'open' and h.company_id = public.current_company_id()
$$;
revoke all on function public.my_handoff_group_ids() from public, anon;
grant execute on function public.my_handoff_group_ids() to authenticated;

alter table public.group_handoffs enable row level security;
drop policy if exists group_handoffs_read on public.group_handoffs;
create policy group_handoffs_read on public.group_handoffs for select to authenticated
  using (company_id = public.current_company_id() and (group_id = any(public.visible_group_ids())));
revoke all on public.group_handoffs from anon, authenticated;
grant select on public.group_handoffs to authenticated;

-- ------------------------------------------------ visibilidade e permissões (base: 0129)
create or replace function public.visible_group_ids()
returns uuid[] language sql stable security definer set search_path = public as $$
  select case
    when not public.is_active_user() then '{}'::uuid[]
    when exists (select 1 from public.profiles where id = auth.uid() and role = 'agenda' and not platform_admin) then '{}'::uuid[]
    when public.is_admin() or public.in_general_sector() then
      coalesce((select array_agg(g.id) from public.groups g where g.company_id = public.current_company_id()), '{}')
    else coalesce((
      select array_agg(distinct x.id) from (
        select g.id
        from public.groups g
        join public.sector_members sm on sm.sector_id = g.sector_id and sm.user_id = auth.uid()
        where g.company_id = public.current_company_id()
        union all
        select unnest(public.my_responsible_group_ids())
        union all
        select unnest(public.my_handoff_group_ids())   -- encaminhados para o meu setor
      ) x), '{}')
  end
$$;

create or replace function public.has_group_permission(p_group_id uuid, p_permission text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.groups where id = p_group_id and company_id = public.current_company_id())
     and public.is_active_user()
     and (p_permission = 'view' or public.can_write())
     and (public.is_admin()
          -- responsável pelo grupo: vê, responde, cuida das demandas e dos alertas
          or (p_permission in ('view', 'reply', 'demands', 'alerts') and p_group_id = any(public.my_responsible_group_ids()))
          -- encaminhado para o meu setor: vê e responde (0236)
          or (p_permission in ('view', 'reply') and p_group_id = any(public.my_handoff_group_ids()))
          or exists (
       select 1
       from public.groups g
       join public.sectors s on s.id = g.sector_id
                             or s.id = public.general_sector_id(g.company_id)   -- setor padrão: todos os grupos (0129)
       join public.sector_members sm on sm.sector_id = s.id and sm.user_id = auth.uid()
       where g.id = p_group_id
         and case p_permission
               when 'view' then true
               when 'reply' then true  -- todos respondem nos grupos que veem (0094)
               when 'demands' then s.can_manage_demands
               when 'alerts' then s.can_handle_alerts
               else false
             end
     ))
$$;

create or replace function public.my_permissions()
returns jsonb language sql stable security definer set search_path = public as $$
  with grants as (
    -- cada grupo com as permissões dos meus setores (o setor padrão vale para todos os grupos, 0129)
    select g.id, s.can_reply, s.can_manage_demands, s.can_handle_alerts
      from public.groups g
      join public.sectors s on s.id = g.sector_id or s.id = public.general_sector_id(g.company_id)
      join public.sector_members sm on sm.sector_id = s.id and sm.user_id = auth.uid()
     where g.company_id = public.current_company_id()
  )
  select jsonb_build_object(
    'admin', public.is_admin(),
    'platform_admin', public.is_platform_admin(),
    'company_id', public.current_company_id(),
    'sectors', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'can_reply', s.can_reply,
                                          'can_manage_demands', s.can_manage_demands,
                                          'can_handle_alerts', s.can_handle_alerts) order by s.name)
      from public.sectors s join public.sector_members sm on sm.sector_id = s.id
      where sm.user_id = auth.uid() and s.company_id = public.current_company_id()), '[]'::jsonb),
    -- grupos encaminhados para o meu setor também aceitam resposta (0236)
    'reply_groups', coalesce((
      select jsonb_agg(distinct x.id)
        from (select id from grants where can_reply union select unnest(public.my_handoff_group_ids())) x), '[]'::jsonb),
    'demand_groups', coalesce((select jsonb_agg(distinct id) from grants where can_manage_demands), '[]'::jsonb),
    'alert_groups', coalesce((select jsonb_agg(distinct id) from grants where can_handle_alerts), '[]'::jsonb)
  )
  where public.is_active_user()
$$;

-- ------------------------------------------------ encaminhar / concluir
create or replace function public.create_group_handoff(p_group uuid, p_to_sector uuid, p_note text, p_message uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_group   public.groups%rowtype;
  v_sector  public.sectors%rowtype;
  v_note    text := btrim(coalesce(p_note, ''));
  v_name    text;
  v_id      uuid;
begin
  if not public.is_active_user() or not public.can_write() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select * into v_group from public.groups where id = p_group and company_id = v_company;
  if not found or not public.has_group_permission(p_group, 'view') then
    raise exception 'Grupo não encontrado.';
  end if;
  select * into v_sector from public.sectors where id = p_to_sector and company_id = v_company;
  if not found then
    raise exception 'Setor não encontrado.';
  end if;
  if v_sector.id is not distinct from v_group.sector_id then
    raise exception 'O grupo já é do setor %.', v_sector.name;
  end if;
  if v_note = '' then
    raise exception 'Escreva o recado para o setor.';
  end if;
  if length(v_note) > 1000 then
    raise exception 'O recado passa de 1000 caracteres.';
  end if;
  if p_message is not null and not exists (select 1 from public.messages where id = p_message and group_id = p_group) then
    p_message := null;
  end if;
  if exists (select 1 from public.group_handoffs where group_id = p_group and to_sector_id = p_to_sector and status = 'open') then
    raise exception 'Esta conversa já está encaminhada para o setor %.', v_sector.name;
  end if;

  select coalesce(nullif(btrim(full_name), ''), email) into v_name from public.profiles where id = auth.uid();
  insert into public.group_handoffs (company_id, group_id, from_sector_id, to_sector_id, requested_by, requested_by_name, message_id, note)
  values (v_company, p_group, v_group.sector_id, p_to_sector, auth.uid(), v_name, p_message, v_note)
  returning id into v_id;

  -- aviso (push) para o setor de destino, menos quem encaminhou
  perform public.queue_push(
    v_company, 'alert', 'users',
    '↪️ Conversa encaminhada para ' || v_sector.name,
    concat_ws(' · ', v_group.name, left(v_note, 160)),
    '/groups/' || p_group,
    p_group,
    coalesce((select array_agg(sm.user_id) from public.sector_members sm
               join public.profiles p on p.id = sm.user_id and p.active
              where sm.sector_id = p_to_sector and sm.user_id is distinct from auth.uid()), '{}'),
    'handoff:' || p_group, 'handoff:' || v_id);
  return v_id;
end;
$$;
revoke all on function public.create_group_handoff(uuid, uuid, text, uuid) from public, anon;
grant execute on function public.create_group_handoff(uuid, uuid, text, uuid) to authenticated;

create or replace function public.resolve_group_handoff(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_h public.group_handoffs%rowtype;
begin
  select * into v_h from public.group_handoffs where id = p_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Encaminhamento não encontrado.';
  end if;
  if not (public.is_admin()
          or v_h.requested_by = auth.uid()
          or exists (select 1 from public.sector_members where sector_id = v_h.to_sector_id and user_id = auth.uid())) then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update public.group_handoffs set status = 'done', done_at = now(), done_by = auth.uid()
   where id = p_id and status = 'open';
end;
$$;
revoke all on function public.resolve_group_handoff(uuid) from public, anon;
grant execute on function public.resolve_group_handoff(uuid) to authenticated;

-- quem é do setor de destino respondeu o cliente pelo grupo: encaminhamento concluído
create or replace function public.handoff_done_on_reply()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.created_by is not null then
    update public.group_handoffs h
       set status = 'done', done_at = now(), done_by = new.created_by
     where h.group_id = new.group_id and h.status = 'open'
       and exists (select 1 from public.sector_members sm where sm.sector_id = h.to_sector_id and sm.user_id = new.created_by);
  end if;
  return new;
end;
$$;
drop trigger if exists handoff_done_on_reply on public.outgoing_messages;
create trigger handoff_done_on_reply after insert on public.outgoing_messages
  for each row execute function public.handoff_done_on_reply();
