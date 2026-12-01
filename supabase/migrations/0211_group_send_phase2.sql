-- Envio no grupo como no privado (fase 2).
--
--  * send_group_message: trava contra a mesma mensagem de texto da mesma pessoa em 8 segundos (p_allow_duplicate libera). A
--    versão antiga (6 parâmetros) sai para não haver duas com o mesmo nome.
--  * resend_group_message: "Reenviar" numa mensagem do grupo que o WhatsApp recusou (tique de erro, p_message_id) ou num envio que
--    nunca voltou do WhatsApp (mais de 5 minutos na fila como enviado, p_outgoing_id): cria um novo envio igual (mesmo texto, arquivo,
--    citação e assinatura) e esconde a mensagem antiga (ou tira o envio antigo da fila).
--  * Aviso rápido por Broadcast (canal privado `group:<id do grupo>`): o banco manda a linha alterada de mensagens e da fila de envio
--    para quem está com o grupo aberto, sem a checagem de permissão por usuário do postgres_changes. É só o aviso rápido: a tela
--    segue se recuperando sozinha. Mensagens antigas (importação de histórico) não avisam; falha ao avisar nunca atrapalha a gravação.

drop function if exists public.send_group_message(uuid, text, uuid, boolean, jsonb, text[]);

create or replace function public.send_group_message(
  p_group_id uuid, p_body text, p_quoted_message_id uuid default null, p_closes boolean default false, p_media jsonb default null,
  p_mentions text[] default null, p_allow_duplicate boolean default false
)
returns public.outgoing_messages
language plpgsql security definer set search_path = public
as $$
declare
  v_settings public.app_settings%rowtype;
  v_group    public.groups%rowtype;
  v_name     text;
  v_body     text := btrim(coalesce(p_body, ''));
  v_path     text;
  v_type     text := 'text';
  v_row      public.outgoing_messages;
  v_mentions text[] := coalesce(p_mentions, '{}');
begin
  if not public.is_active_user() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select * into v_settings from public.app_settings
   where company_id = (select company_id from public.groups where id = p_group_id);
  if not v_settings.reply_enabled then
    raise exception 'Responder pelo sistema está desligado. Um administrador pode ativar em Configurações › Geral.';
  end if;
  if v_settings.reply_allowed = 'admin' and not public.is_admin() then
    raise exception 'Só administradores podem responder pelo sistema.' using errcode = '42501';
  end if;

  select * into v_group from public.groups where id = p_group_id;
  if not found then
    raise exception 'Grupo não encontrado.';
  end if;
  if p_media is not null then
    v_path := p_media->>'path';
    v_type := coalesce(nullif(p_media->>'type', ''),
                       case when coalesce(p_media->>'mime', '') like 'audio/%' then 'audio' else 'document' end);
    if v_type not in ('image', 'video', 'audio', 'document', 'sticker') then
      raise exception 'Tipo de arquivo inválido.';
    end if;
    -- o arquivo precisa estar na pasta deste grupo (figurinha: ou na biblioteca de figurinhas da empresa)
    if v_path is null or not (v_path like v_group.company_id::text || '/' || v_group.id::text || '/%'
                              or (v_type = 'sticker' and v_path like v_group.company_id::text || '/stickers/%')) then
      raise exception 'Arquivo inválido.';
    end if;
    if v_type = 'sticker' then
      if coalesce((p_media->>'size')::bigint, 0) > 1024 * 1024 then
        raise exception 'A figurinha passa de 1 MB.';
      end if;
      v_body := '';
    elsif v_type = 'audio' then
      if coalesce((p_media->>'size')::bigint, 0) > 16 * 1024 * 1024 then
        raise exception 'O áudio passa de 16 MB.';
      end if;
      v_body := '';
    elsif coalesce((p_media->>'size')::bigint, 0) > 50 * 1024 * 1024 then
      raise exception 'O arquivo passa de 50 MB.';
    end if;
  elsif v_body = '' then
    raise exception 'Escreva a mensagem.';
  end if;
  if length(v_body) > 4000 then
    raise exception 'A mensagem passa de 4000 caracteres.';
  end if;
  if cardinality(v_mentions) > 50 then
    raise exception 'Marque no máximo 50 pessoas numa mensagem.';
  end if;
  if exists (select 1 from unnest(v_mentions) j where j !~ '^[0-9]{5,20}@(s\.whatsapp\.net|lid)$') then
    raise exception 'Menção inválida.';
  end if;
  if v_group.removed_at is not null then
    raise exception 'O número conectado não participa mais deste grupo.';
  end if;
  if not v_group.monitored then
    raise exception 'Ative o monitoramento do grupo para responder por aqui.';
  end if;
  if p_quoted_message_id is not null
     and not exists (select 1 from public.messages where id = p_quoted_message_id and group_id = p_group_id) then
    raise exception 'Mensagem citada não pertence a este grupo.';
  end if;

  -- trava contra envio repetido: a mesma mensagem de texto, da mesma pessoa, no mesmo grupo, nos últimos 8 segundos (clique duplo,
  -- duas abas, reenvio por achar que não foi). Quem quer repetir de propósito confirma na tela.
  if not coalesce(p_allow_duplicate, false) and p_media is null and v_body <> '' and exists (
       select 1 from public.outgoing_messages o
        where o.group_id = p_group_id and o.created_by = auth.uid() and o.body = v_body
          and coalesce(o.message_type, 'text') = 'text' and o.created_at > now() - interval '8 seconds') then
    raise exception 'Você acabou de enviar esta mesma mensagem.' using errcode = 'P0001', hint = 'duplicate';
  end if;

  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name
  from public.profiles where id = auth.uid();

  insert into public.outgoing_messages
    (group_id, instance_id, body, text_to_send, quoted_message_id, sender_name, created_by, closes_conversation,
     message_type, media_path, media_mime, media_size, media_name, voice, mentions)
  values
    (p_group_id, v_group.instance_id, v_body,
     case when v_type = 'audio' or (v_path is not null and v_body = '') then ''
          when v_settings.reply_sign_name then '*' || v_name || ':*' || E'\n' || v_body
          else v_body end,
     p_quoted_message_id, v_name, auth.uid(), coalesce(p_closes, false),
     v_type, v_path, p_media->>'mime', (p_media->>'size')::bigint, left(p_media->>'name', 200),
     v_type = 'audio' and coalesce((p_media->>'voice')::boolean, false), v_mentions)
  returning * into v_row;
  return v_row;
end;
$$;
revoke all on function public.send_group_message(uuid, text, uuid, boolean, jsonb, text[], boolean) from public, anon;
grant execute on function public.send_group_message(uuid, text, uuid, boolean, jsonb, text[], boolean) to authenticated;

create or replace function public.resend_group_message(p_message_id uuid default null, p_outgoing_id uuid default null)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_msg public.messages;
  v_out public.outgoing_messages;
  v_new uuid;
  v_group uuid;
begin
  if not public.is_active_user() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  if p_outgoing_id is not null then
    -- envio que o worker diz ter feito, mas a mensagem nunca voltou do WhatsApp (mais de 5 minutos): vai de novo e o antigo sai da fila
    select * into v_out from public.outgoing_messages o
     where o.id = p_outgoing_id and o.status = 'sent' and o.sent_at < now() - interval '5 minutes'
       and not exists (select 1 from public.messages m where m.group_id = o.group_id and m.wa_message_id = o.wa_message_id);
    if not found then
      raise exception 'Este envio não está sem confirmação.';
    end if;
  else
    select * into v_msg from public.messages where id = p_message_id and from_me and hidden_at is null and deleted_at is null
       and coalesce(wa_status, 0) < 2;
    if not found then
      raise exception 'Esta mensagem não está sem confirmação de entrega.';
    end if;
    if not (v_msg.group_id = any(public.visible_group_ids())) or not public.has_group_permission(v_msg.group_id, 'reply') then
      raise exception 'Você não pode responder neste grupo.' using errcode = '42501';
    end if;
    select * into v_out from public.outgoing_messages
     where group_id = v_msg.group_id and wa_message_id = v_msg.wa_message_id order by created_at desc limit 1;
    if not found then
      raise exception 'Esta mensagem foi enviada pelo celular; envie de novo por lá.';
    end if;
  end if;
  v_group := v_out.group_id;
  if not (v_group = any(public.visible_group_ids())) or not public.has_group_permission(v_group, 'reply') then
    raise exception 'Você não pode responder neste grupo.' using errcode = '42501';
  end if;

  insert into public.outgoing_messages
    (group_id, instance_id, body, text_to_send, quoted_message_id, sender_name, created_by, closes_conversation,
     message_type, media_path, media_mime, media_size, media_name, voice, mentions, forwarded, quoted_private_message_id)
  values
    (v_out.group_id, v_out.instance_id, v_out.body, v_out.text_to_send, v_out.quoted_message_id, v_out.sender_name, auth.uid(), false,
     v_out.message_type, v_out.media_path, v_out.media_mime, v_out.media_size, v_out.media_name, v_out.voice, v_out.mentions,
     v_out.forwarded, v_out.quoted_private_message_id)
  returning id into v_new;
  if p_outgoing_id is not null then
    delete from public.outgoing_messages where id = p_outgoing_id;
  else
    update public.messages set hidden_at = now() where id = v_msg.id;
  end if;
  return v_new;
end;
$$;
revoke all on function public.resend_group_message(uuid, uuid) from public, anon;
grant execute on function public.resend_group_message(uuid, uuid) to authenticated;

-- aviso rápido por Broadcast
create or replace function public.group_broadcast()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_group text := v_row->>'group_id';
begin
  if v_group is null then
    return null;
  end if;
  if tg_table_name = 'messages' then
    if tg_op = 'INSERT' and (v_row->>'sent_at')::timestamptz < now() - interval '10 minutes' then return null; end if;
    if tg_op = 'UPDATE' and (v_row->>'sent_at')::timestamptz < now() - interval '1 day' then return null; end if;
  end if;
  begin
    perform realtime.send(jsonb_build_object('table', tg_table_name, 'op', tg_op, 'row', v_row), 'chg', 'group:' || v_group, true);
  exception when others then
    null; -- o aviso é só um acelerador
  end;
  return null;
end;
$$;
revoke all on function public.group_broadcast() from public, anon, authenticated;

do $$
declare
  t text;
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then
    raise notice 'realtime.send não existe neste projeto: o aviso por Broadcast dos grupos fica desligado (a tela segue funcionando).';
    return;
  end if;
  foreach t in array array['messages', 'outgoing_messages'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_group_broadcast', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.group_broadcast()', t || '_group_broadcast', t);
  end loop;
end $$;

-- quem pode ouvir o canal de um grupo: quem vê esse grupo
do $$
begin
  if to_regclass('realtime.messages') is null then
    return;
  end if;
  execute 'drop policy if exists group_broadcast_read on realtime.messages';
  execute $p$
    create policy group_broadcast_read on realtime.messages for select to authenticated
    using (
      realtime.messages.extension = 'broadcast'
      and (select realtime.topic()) in (select 'group:' || g::text from unnest((select public.visible_group_ids())) g)
    )
  $p$;
end $$;
