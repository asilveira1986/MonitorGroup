-- =====================================================================
-- Mensagem do cliente apagada não deixa o grupo pendente.
--
--  * Antes, o cliente que escrevia depois da resposta da equipe e apagava a mensagem deixava o grupo em
--    "aguardando resposta" (a mensagem apagada continuava contando na pendência).
--  * rebuild_group_state() agora ignora as mensagens apagadas do cliente (e na regra das últimas 24 h).
--  * Um gatilho refaz o estado do grupo no momento em que uma mensagem do cliente é apagada, de qualquer
--    origem (WhatsApp, painel), sem descartar pendências antigas que continuam valendo.
--  * Conserta os grupos que já estão pendentes por causa de uma mensagem apagada.
-- =====================================================================

create or replace function public.rebuild_group_state(p_group_id uuid, p_live_since timestamptz default now())
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_msg             record;
  v_pending_since   timestamptz;
  v_pending_msg     uuid;
  v_pending_count   int := 0;
  v_last            record;
  v_last_client     timestamptz;
  v_last_team       timestamptz;
  v_resp            int;
  v_answered        uuid;
  v_last_pending_at  timestamptz;
  v_last_pending_msg uuid;
  v_closed_at        timestamptz;
  v_started_at       timestamptz;
begin
  perform 1 from public.groups where id = p_group_id for update;

  for v_msg in
    select id, from_team, opens_pending, sent_at, response_time_seconds, answered_message_id, closes_conversation
    from public.messages
    where group_id = p_group_id and not ignored_as_last
      -- mensagem do cliente apagada não pede resposta (0231); a da equipe apagada continua valendo como resposta dada
      and not (not from_team and deleted_at is not null)
    order by sent_at, created_at
  loop
    if v_msg.from_team then
      v_last_team := v_msg.sent_at;
      if v_pending_since is not null then
        v_resp := greatest(0, extract(epoch from (v_msg.sent_at - v_last_pending_at))::int);
        v_answered := v_last_pending_msg;
      else
        v_resp := null;
        v_answered := null;
      end if;
      if v_msg.response_time_seconds is distinct from v_resp or v_msg.answered_message_id is distinct from v_answered then
        update public.messages set response_time_seconds = v_resp, answered_message_id = v_answered where id = v_msg.id;
      end if;
      v_pending_since := null;
      v_pending_msg := null;
      v_pending_count := 0;
      if v_msg.closes_conversation then
        v_closed_at := v_msg.sent_at;
      end if;
    else
      v_last_client := v_msg.sent_at;
      if v_msg.opens_pending or v_pending_since is not null then
        if v_pending_since is null then
          v_started_at := v_msg.sent_at;  -- nova conversa (inclusive depois do fechamento)
          v_closed_at := null;
        end if;
        v_last_pending_at := v_msg.sent_at;
        v_last_pending_msg := v_msg.id;
        v_pending_since := coalesce(v_pending_since, v_msg.sent_at);
        v_pending_msg := coalesce(v_pending_msg, v_msg.id);
        v_pending_count := v_pending_count + 1;
      end if;
    end if;
  end loop;

  -- pendências antigas vindas do histórico (anteriores à conexão) provavelmente
  -- foram resolvidas por outro canal: só ficam na fila as das últimas 24 horas
  if v_pending_since is not null
     and v_pending_since < p_live_since
     and v_pending_since < now() - interval '24 hours' then
    select min(sent_at), (array_agg(id order by sent_at))[1], count(*)
      into v_pending_since, v_pending_msg, v_pending_count
    from public.messages
    where group_id = p_group_id and not from_team and opens_pending and not ignored_as_last and deleted_at is null
      and sent_at >= now() - interval '24 hours'
      and sent_at > coalesce(v_last_team, '-infinity'::timestamptz);
    if v_pending_count = 0 then
      v_pending_since := null;
      v_pending_msg := null;
    end if;
  end if;

  select sent_at, sender_name, body, message_type into v_last
  from public.messages where group_id = p_group_id and not ignored_as_last
  order by sent_at desc, created_at desc limit 1;

  update public.groups set
    pending_since = v_pending_since,
    pending_message_id = v_pending_msg,
    pending_count = v_pending_count,
    last_message_at = v_last.sent_at,
    last_client_message_at = v_last_client,
    last_team_message_at = v_last_team,
    closed_at = v_closed_at,
    conversation_started_at = v_started_at,
    last_message_preview = case when v_last.sent_at is null then null
      else left(coalesce(v_last.sender_name || ': ', '') || coalesce(v_last.body, '[' || v_last.message_type || ']'), 160) end
  where id = p_group_id;
end;
$$;
revoke all on function public.rebuild_group_state(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.rebuild_group_state(uuid, timestamptz) to service_role;

create or replace function public.messages_deleted_rebuild()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.rebuild_group_state(new.group_id, '1970-01-01T00:00:00Z');
  return null;
end;
$$;
revoke all on function public.messages_deleted_rebuild() from public, anon, authenticated;

drop trigger if exists messages_deleted_rebuild on public.messages;
create trigger messages_deleted_rebuild after update of deleted_at on public.messages
  for each row when (old.deleted_at is null and new.deleted_at is not null and not new.from_team)
  execute function public.messages_deleted_rebuild();

-- grupos que já estão pendentes por causa de uma mensagem do cliente apagada
do $$
declare v_g record;
begin
  for v_g in
    select g.id from public.groups g
     where g.pending_since is not null
       and exists (select 1 from public.messages m
                    where m.group_id = g.id and not m.from_team and m.deleted_at is not null and m.sent_at >= g.pending_since)
  loop
    perform public.rebuild_group_state(v_g.id, '1970-01-01T00:00:00Z');
  end loop;
end $$;

notify pgrst, 'reload schema';
