-- =====================================================================
-- 0233: permissão para "Marcar como respondida" e "Não está pendente"
--
-- Essas duas ações tiram a conversa da fila de pendências. Por padrão só administradores as fazem; o administrador libera
-- para outra pessoa em Configurações › Pessoas. profiles.action_access guarda só o que foi liberado, por exemplo
-- {"mark_answered": true, "not_pending": true}. Nulo = só administradores (a política profiles_admin_update, 0030, já cobre a coluna).
-- =====================================================================

alter table public.profiles add column if not exists action_access jsonb;

create or replace function public.has_action_access(p_key text)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_admin() or coalesce((
    select (p.action_access ->> p_key)::boolean from public.profiles p where p.id = auth.uid() and p.active
  ), false)
$$;
revoke all on function public.has_action_access(text) from public, anon;
grant execute on function public.has_action_access(text) to authenticated;

create or replace function public.mark_group_answered(p_group_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_since   timestamptz;
  v_msg     public.messages;
  v_company uuid;
  v_name    text;
begin
  if not public.is_active_user() then
    raise exception 'not authorized';
  end if;
  if not public.has_action_access('mark_answered') then
    raise exception 'Você não tem permissão para marcar como respondida.' using errcode = '42501';
  end if;
  select pending_since, company_id into v_since, v_company from public.groups where id = p_group_id;

  -- guarda o texto da mensagem que estava sem resposta (revisão e aprendizado); nunca impede a marcação
  begin
    select m.* into v_msg from public.groups g join public.messages m on m.id = g.pending_message_id
     where g.id = p_group_id and not m.from_team;
    if v_company is not null and v_msg.id is not null and nullif(btrim(v_msg.body), '') is not null then
      select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();
      insert into public.followup_feedback (company_id, group_id, message_id, kind, body, norm, created_by, created_by_name)
      values (v_company, p_group_id, v_msg.id, 'no_reply', btrim(v_msg.body), public.followup_norm(v_msg.body), auth.uid(), v_name);
    end if;
  exception when others then
    null;
  end;

  -- as mensagens que sustentam o "sem resposta" deixam de pedir resposta (senão um recálculo do grupo o traz de volta)
  if v_since is not null then
    update public.messages set opens_pending = false
     where group_id = p_group_id and not from_team and opens_pending and sent_at >= v_since;
  end if;

  update public.groups set pending_since = null, pending_message_id = null, pending_count = 0
   where id = p_group_id;
  update public.alerts set status = 'resolved', resolved_at = now()
   where group_id = p_group_id and type = 'no_response' and status <> 'resolved';
end;
$$;

grant execute on function public.mark_group_answered(uuid) to authenticated;

create or replace function public.dismiss_group_followup(p_group_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_name text;
  v_msg public.messages;
  v_company uuid;
begin
  if not public.can_write() then
    raise exception 'Seu perfil é somente para ver os painéis.' using errcode = '42501';
  end if;
  if not public.has_action_access('not_pending') then
    raise exception 'Você não tem permissão para marcar como sem pendência.' using errcode = '42501';
  end if;
  if not (p_group_id = any(public.visible_group_ids())) then
    raise exception 'Grupo não encontrado.' using errcode = 'P0002';
  end if;
  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();
  -- a mensagem que estava marcada como pendente: guarda o texto para a revisão e para o sistema aprender as cortesias (0206).
  -- Nunca impede a marcação: se o registro falhar por qualquer motivo, segue sem ele.
  begin
    select g.company_id into v_company from public.groups g where g.id = p_group_id;
    select m.* into v_msg from public.groups g join public.messages m on m.id = g.followup_message_id where g.id = p_group_id and not m.from_team;
    if v_company is not null and v_msg.id is not null and nullif(btrim(v_msg.body), '') is not null then
      insert into public.followup_feedback (company_id, group_id, message_id, kind, body, norm, created_by, created_by_name)
      values (v_company, p_group_id, v_msg.id, 'not_pending', btrim(v_msg.body), public.followup_norm(v_msg.body), auth.uid(), v_name);
    end if;
  exception when others then
    null;
  end;
  -- no log, uma linha clara em vez de "alterou o grupo: followup_..."
  perform set_config('app.activity_skip', 'on', true);
  update public.groups
     set followup_status = 'resolved', followup_kind = 'manual',
         followup_reason = 'Marcado como sem pendência', followup_excerpt = null, followup_trigger = null,
         followup_message_id = null, followup_since = null, followup_due_at = null,
         followup_actor = v_name, followup_updated_at = now(),
         followup_dismissed_at = now(), followup_dismissed_by = v_name
   where id = p_group_id;
  perform set_config('app.activity_skip', 'off', true);
  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary)
  select g.company_id, p.id, p.email, v_name, 'atendimento', 'alterou', 'groups', g.id::text,
         'Marcou a conversa do grupo ' || g.name || ' como sem pendência'
    from public.groups g, public.profiles p
   where g.id = p_group_id and p.id = auth.uid();
end;
$$;

grant execute on function public.dismiss_group_followup(uuid) to authenticated;

notify pgrst, 'reload schema';
