-- "Marcar como respondida" (mark_group_answered): corrige para valer de verdade e nunca falhar por causa do registro.
--
--  * Antes só zerava as colunas do grupo; as mensagens do cliente continuavam contando como "pedem resposta" e qualquer
--    recálculo do grupo (rebuild_group_state) trazia o "Sem resposta há N horas" de volta. Agora as mensagens que sustentam o
--    "sem resposta" (a partir de pending_since) deixam de pedir resposta.
--  * O registro para a revisão/aprendizado (0207) fica num bloco à parte: se falhar por qualquer motivo, a marcação segue.

create or replace function public.mark_group_answered(p_group_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_since timestamptz;
  v_msg   public.messages;
  v_name  text;
begin
  if not public.is_active_user() then
    raise exception 'not authorized';
  end if;
  select pending_since into v_since from public.groups where id = p_group_id;

  -- guarda o texto da mensagem que estava sem resposta (revisão e aprendizado); nunca impede a marcação
  begin
    select m.* into v_msg from public.groups g join public.messages m on m.id = g.pending_message_id
     where g.id = p_group_id and not m.from_team;
    if v_msg.id is not null and nullif(btrim(v_msg.body), '') is not null and v_msg.company_id is not null then
      select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();
      insert into public.followup_feedback (company_id, group_id, message_id, kind, body, norm, created_by, created_by_name)
      values (v_msg.company_id, p_group_id, v_msg.id, 'no_reply', btrim(v_msg.body), public.followup_norm(v_msg.body), auth.uid(), v_name);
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
