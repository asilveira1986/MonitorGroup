-- Aviso rápido das conversas privadas por Broadcast do Supabase (canal privado 'private:<empresa>').
--
-- O aviso por postgres_changes passa pela checagem de permissão do banco para cada usuário conectado e chegou a levar mais
-- de 10 s com muita gente. Aqui o próprio banco manda a linha alterada (a mesma que a tela receberia) por Broadcast, que
-- não refaz essa checagem a cada mensagem. É só o aviso rápido: a tela continua se recuperando sozinha (reconexão, busca do que
-- faltou e conferência a cada 15 s), então um aviso perdido nunca deixa mensagem sem aparecer.
--   * Mensagens antigas (importação de histórico) não geram aviso: só as dos últimos 10 minutos (atualizações, do último dia).
--   * Falha ao avisar nunca atrapalha a gravação da mensagem.

create or replace function public.private_broadcast()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_company uuid := nullif(v_row->>'company_id', '')::uuid;
begin
  if v_company is null then
    return null;
  end if;
  if tg_table_name = 'private_messages' then
    if tg_op = 'INSERT' and (v_row->>'sent_at')::timestamptz < now() - interval '10 minutes' then return null; end if;
    if tg_op = 'UPDATE' and (v_row->>'sent_at')::timestamptz < now() - interval '1 day' then return null; end if;
  end if;
  begin
    perform realtime.send(jsonb_build_object('table', tg_table_name, 'op', tg_op, 'row', v_row), 'chg', 'private:' || v_company::text, true);
  exception when others then
    null; -- o aviso é só um acelerador
  end;
  return null;
end;
$$;
revoke all on function public.private_broadcast() from public, anon, authenticated;

do $$
declare
  t text;
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then
    raise notice 'realtime.send não existe neste projeto: o aviso por Broadcast fica desligado (a tela segue funcionando).';
    return;
  end if;
  foreach t in array array['private_messages', 'private_outgoing', 'private_chats', 'private_reactions'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_broadcast', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.private_broadcast()', t || '_broadcast', t);
  end loop;
end $$;

-- quem pode ouvir o canal: usuários com as conversas privadas liberadas, só o da própria empresa
do $$
begin
  if to_regclass('realtime.messages') is null then
    return;
  end if;
  execute 'drop policy if exists private_broadcast_read on realtime.messages';
  execute $p$
    create policy private_broadcast_read on realtime.messages for select to authenticated
    using (
      realtime.messages.extension = 'broadcast'
      and (select public.can_use_private_chats())
      and (select realtime.topic()) = 'private:' || (select public.current_company_id())::text
    )
  $p$;
end $$;
