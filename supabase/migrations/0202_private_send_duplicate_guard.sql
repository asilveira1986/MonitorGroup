-- Envio privado: trava contra a mesma mensagem enviada duas vezes em 8 segundos (p_allow_duplicate libera).
-- A função antiga (4 parâmetros) sai para não haver duas versões com o mesmo nome.
drop function if exists public.send_private_message(uuid, text, uuid, jsonb);

create or replace function public.send_private_message(
  p_chat_id uuid, p_body text default null, p_quoted_message_id uuid default null, p_media jsonb default null,
  p_allow_duplicate boolean default false
)
returns public.private_outgoing
language plpgsql security definer set search_path = public
as $$
declare
  v_chat public.private_chats%rowtype;
  v_body text := nullif(btrim(coalesce(p_body, '')), '');
  v_type text := 'text';
  v_path text;
  v_row  public.private_outgoing;
begin
  if not public.can_use_private_chats() then
    raise exception 'As conversas privadas não estão liberadas para você nesta empresa.' using errcode = '42501';
  end if;
  select * into v_chat from public.private_chats where id = p_chat_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Conversa não encontrada.';
  end if;
  if p_media is not null then
    v_path := p_media->>'path';
    v_type := coalesce(p_media->>'type', 'document');
    if v_type not in ('image', 'video', 'audio', 'document') then
      raise exception 'Tipo de arquivo inválido.';
    end if;
    -- o arquivo precisa estar na pasta desta conversa
    if v_path is null or v_path not like v_chat.company_id::text || '/private/' || v_chat.id::text || '/%' then
      raise exception 'Arquivo inválido.';
    end if;
    if coalesce((p_media->>'size')::bigint, 0) > 50 * 1024 * 1024 then
      raise exception 'O arquivo passa de 50 MB.';
    end if;
  elsif v_body is null then
    raise exception 'Escreva a mensagem.';
  end if;
  if length(coalesce(v_body, '')) > 4000 then
    raise exception 'A mensagem passa de 4000 caracteres.';
  end if;
  if p_quoted_message_id is not null
     and not exists (select 1 from public.private_messages where id = p_quoted_message_id and chat_id = v_chat.id) then
    raise exception 'A mensagem citada não é desta conversa.';
  end if;

  -- trava contra envio repetido: a mesma mensagem de texto, da mesma pessoa, na mesma conversa, nos últimos 8 segundos
  -- (clique duplo, duas abas, reenvio por achar que não foi). Quem quer repetir de propósito confirma na tela.
  if not p_allow_duplicate and p_media is null and v_body is not null and exists (
       select 1 from public.private_outgoing o
        where o.chat_id = v_chat.id and o.created_by = auth.uid() and o.body = v_body
          and o.message_type = 'text' and o.created_at > now() - interval '8 seconds') then
    raise exception 'Você acabou de enviar esta mesma mensagem.' using errcode = 'P0001', hint = 'duplicate';
  end if;

  insert into public.private_outgoing
    (chat_id, company_id, instance_id, body, created_by, message_type, media_path, media_mime, media_name, media_size,
     quoted_message_id, voice)
  values
    (v_chat.id, v_chat.company_id, v_chat.instance_id, case when v_type = 'audio' then null else v_body end, auth.uid(),
     v_type, v_path, p_media->>'mime', left(p_media->>'name', 200), (p_media->>'size')::bigint, p_quoted_message_id,
     v_type = 'audio' and coalesce((p_media->>'voice')::boolean, false))
  returning * into v_row;
  return v_row;
end;
$$;
revoke all on function public.send_private_message(uuid, text, uuid, jsonb, boolean) from public, anon;
grant execute on function public.send_private_message(uuid, text, uuid, jsonb, boolean) to authenticated;
