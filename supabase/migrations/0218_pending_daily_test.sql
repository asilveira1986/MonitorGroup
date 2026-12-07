-- =====================================================================
-- Resumo diário de pendências: botão "Testar agora".
--
--  * Só administrador. Manda agora, sem esperar o horário e sem a trava de
--    um por dia, o resumo (com o texto e os números já salvos) para quem
--    clicou — com os grupos que ele enxerga — e para os números digitados
--    (todos os grupos pendentes). A equipe não recebe o teste.
--  * Entra na mesma fila dos outros avisos (0106); o texto começa com
--    "🧪 Teste". Devolve quantos foram para a fila e quantos grupos há.
-- =====================================================================

create or replace function public.send_pending_daily_test()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.app_settings%rowtype;
  v_local timestamp;
  v_body text;
  v_all text;
  v_phone text;
  v_stamp text := floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text;
  v_queued int := 0;
  v_groups int;
begin
  if not public.is_admin() then
    raise exception 'Só administradores testam o resumo.' using errcode = '42501';
  end if;
  select * into s from public.app_settings where company_id = public.current_company_id();
  if s.company_id is null then
    raise exception 'Configurações não encontradas.';
  end if;
  v_local := now() at time zone coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo');

  select count(*) into v_groups from public.groups g
   where g.company_id = s.company_id and g.monitored and g.removed_at is null and g.pending_since is not null;
  if v_groups = 0 then
    return jsonb_build_object('queued', 0, 'groups', 0);
  end if;

  -- quem clicou (precisa de telefone no perfil ou na equipe)
  v_body := public.pending_daily_body(s, public.visible_group_ids(), v_local);
  if v_body is not null and public.user_whatsapp_phone(auth.uid()) is not null then
    perform public.queue_team_whatsapp(s.company_id, auth.uid(), E'🧪 *Teste*\n' || v_body, '/pending', 'pending-daily-test:' || auth.uid() || ':' || v_stamp);
    v_queued := v_queued + 1;
  end if;

  -- os números digitados
  v_all := public.pending_daily_body(s, array(select g.id from public.groups g where g.company_id = s.company_id), v_local);
  if v_all is not null then
    for v_phone in select distinct public.normalize_whats_phone(x) from unnest(s.pending_daily_whats_phones) x loop
      continue when v_phone is null;
      insert into public.team_whatsapp_queue (company_id, user_id, phone, body, link_path, dedupe_key)
      values (s.company_id, null, v_phone, left(E'🧪 *Teste*\n' || v_all, 4000), '/pending', 'pending-daily-test:tel:' || v_phone || ':' || v_stamp)
      on conflict (dedupe_key) do nothing;
      v_queued := v_queued + 1;
    end loop;
  end if;
  return jsonb_build_object('queued', v_queued, 'groups', v_groups);
end;
$$;
revoke all on function public.send_pending_daily_test() from public, anon;
grant execute on function public.send_pending_daily_test() to authenticated;
