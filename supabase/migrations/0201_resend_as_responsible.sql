-- O reenvio sai com o nome (e a assinatura) de quem é responsável pela conversa, não de quem clicou.
-- Sem responsável, mantém o autor da mensagem original.
-- Aceita a mensagem da fila que falhou (p_outgoing_id) ou a mensagem que o WhatsApp recusou (p_message_id).
-- No segundo caso cria um novo envio igual ao anterior e esconde a mensagem recusada da conversa.
create or replace function public.resend_private_message(p_outgoing_id uuid default null, p_message_id uuid default null)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_out public.private_outgoing;
  v_msg public.private_messages;
  v_new uuid;
  v_user uuid;
begin
  if not public.can_use_private_chats() then
    raise exception 'As conversas privadas não estão liberadas para você nesta empresa.' using errcode = '42501';
  end if;
  if p_outgoing_id is not null then
    select * into v_out from public.private_outgoing
      where id = p_outgoing_id and company_id = public.current_company_id() and status = 'failed' for update;
    if not found then
      raise exception 'Esta mensagem não está mais com falha.';
    end if;
    select coalesce((select assigned_to from public.private_chats where id = v_out.chat_id), v_out.created_by, auth.uid()) into v_user;
    update public.private_outgoing set status = 'pending', error = null, wa_message_id = null, sent_at = null,
        created_by = v_user,
        text_to_send = case when v_out.text_to_send is not null and not coalesce(v_out.forwarded, false) and coalesce(v_out.message_type, 'text') <> 'audio'
                            then coalesce(public.private_sign_text(v_out.company_id, v_user, v_out.body), v_out.text_to_send)
                            else v_out.text_to_send end
      where id = v_out.id;
    return v_out.id;
  end if;
  select * into v_msg from public.private_messages
    where id = p_message_id and company_id = public.current_company_id() and from_me and coalesce(wa_status, 0) < 2 and hidden_at is null and deleted_at is null;
  if not found then
    raise exception 'Esta mensagem não está sem confirmação de entrega.';
  end if;
  select * into v_out from public.private_outgoing
    where wa_message_id = v_msg.wa_message_id and company_id = v_msg.company_id and chat_id = v_msg.chat_id
    order by created_at desc limit 1;
  if not found then
    raise exception 'Esta mensagem foi enviada pelo celular; envie de novo por lá.';
  end if;
  select coalesce((select assigned_to from public.private_chats where id = v_out.chat_id), v_out.created_by, auth.uid()) into v_user;
  insert into public.private_outgoing
    (chat_id, company_id, instance_id, body, created_by, message_type, media_path, media_mime, media_name, media_size,
     quoted_message_id, voice, text_to_send, forwarded, quoted_group_message_id)
  values
    (v_out.chat_id, v_out.company_id, v_out.instance_id, v_out.body, v_user, v_out.message_type, v_out.media_path,
     v_out.media_mime, v_out.media_name, v_out.media_size, v_out.quoted_message_id, v_out.voice, v_out.text_to_send, v_out.forwarded, v_out.quoted_group_message_id)
  returning id into v_new;
  update public.private_messages set hidden_at = now() where id = v_msg.id;
  return v_new;
end;
$$;
revoke all on function public.resend_private_message(uuid, uuid) from public, anon;
grant execute on function public.resend_private_message(uuid, uuid) to authenticated;
