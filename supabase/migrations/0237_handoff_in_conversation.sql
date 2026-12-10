-- =====================================================================
-- O recado do encaminhamento para outro setor (0236) entra na conversa do grupo, na mesma linha das entradas e saídas de
-- participantes: "Ana encaminhou a conversa para Comercial: “recado”".
--  * group_events ganha o tipo 'handoff' e a coluna detail ({to_sector, note}).
--  * create_group_handoff grava a linha junto com o encaminhamento.
-- =====================================================================

alter table public.group_events add column if not exists detail jsonb;
alter table public.group_events drop constraint if exists group_events_type_check;
alter table public.group_events add constraint group_events_type_check check (type in ('added', 'joined', 'removed', 'left', 'handoff'));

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

  -- linha na conversa do grupo, como as de entrada e saída de participantes (0237)
  insert into public.group_events (company_id, group_id, type, people, actor, detail)
  values (v_company, p_group, 'handoff', '[]'::jsonb, jsonb_build_object('name', coalesce(v_name, 'Alguém')),
          jsonb_build_object('to_sector', v_sector.name, 'note', v_note));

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

notify pgrst, 'reload schema';
