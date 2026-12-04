-- Aviso rápido das telas (contadores, alertas, configurações) por Broadcast do Supabase, no canal privado 'app:<empresa>'.
--
-- O canal 'app-realtime' de todas as telas ouvia sete tabelas por postgres_changes. Esse aviso passa pela checagem de permissão
-- do banco para cada pessoa conectada a cada mudança (a 0205 já registra que chegou a levar mais de 10 s com muita gente), e a
-- tabela groups muda o tempo todo por causa do worker. Aqui o próprio banco manda um aviso mínimo por Broadcast: só a tabela e a
-- operação, sem nenhum dado da linha (a tela só precisa saber que algo mudou para atualizar os contadores).
--   * Atualização que não muda nada (o worker regrava a mesma linha) não avisa.
--   * Falha ao avisar nunca atrapalha a gravação.
--   * Só quem é usuário ativo da empresa ouve o canal da própria empresa.

create or replace function public.app_broadcast()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_company uuid;
begin
  if tg_op = 'DELETE' then
    v_company := old.company_id;
  else
    v_company := new.company_id;
  end if;
  if v_company is null then
    return null;
  end if;
  begin
    perform realtime.send(jsonb_build_object('table', tg_table_name, 'op', tg_op), 'chg', 'app:' || v_company::text, true);
  exception when others then
    null; -- o aviso é só um acelerador
  end;
  return null;
end;
$$;
revoke all on function public.app_broadcast() from public, anon, authenticated;

do $$
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then
    raise notice 'realtime.send não existe neste projeto: o aviso por Broadcast fica desligado (as telas se atualizam a cada minuto).';
    return;
  end if;
  -- as mesmas mudanças que o canal ouvia por postgres_changes
  drop trigger if exists alerts_app_broadcast on public.alerts;
  create trigger alerts_app_broadcast after insert on public.alerts
    for each row execute function public.app_broadcast();
  drop trigger if exists groups_app_broadcast on public.groups;
  create trigger groups_app_broadcast after update on public.groups
    for each row when (old.* is distinct from new.*) execute function public.app_broadcast();
  drop trigger if exists app_settings_app_broadcast on public.app_settings;
  create trigger app_settings_app_broadcast after update on public.app_settings
    for each row when (old.* is distinct from new.*) execute function public.app_broadcast();
  drop trigger if exists company_indicators_app_broadcast on public.company_indicators;
  create trigger company_indicators_app_broadcast after insert or update or delete on public.company_indicators
    for each row execute function public.app_broadcast();
  drop trigger if exists company_indicator_blocks_app_broadcast on public.company_indicator_blocks;
  create trigger company_indicator_blocks_app_broadcast after insert or update or delete on public.company_indicator_blocks
    for each row execute function public.app_broadcast();
  drop trigger if exists holidays_app_broadcast on public.holidays;
  create trigger holidays_app_broadcast after insert or update or delete on public.holidays
    for each row execute function public.app_broadcast();
  drop trigger if exists demands_app_broadcast on public.demands;
  create trigger demands_app_broadcast after insert or update or delete on public.demands
    for each row execute function public.app_broadcast();
end $$;

-- quem pode ouvir o canal: usuário ativo, só o da própria empresa
do $$
begin
  if to_regclass('realtime.messages') is null then
    return;
  end if;
  execute 'drop policy if exists app_broadcast_read on realtime.messages';
  execute $p$
    create policy app_broadcast_read on realtime.messages for select to authenticated
    using (
      realtime.messages.extension = 'broadcast'
      and (select public.is_active_user())
      and (select realtime.topic()) = 'app:' || (select public.current_company_id())::text
    )
  $p$;
end $$;
