-- (0212) Registro das quedas do tempo real (0204): corrige o tempo fora do ar das quedas sem tempo informado.
-- O least() do Postgres ignora NULL, então "sem tempo" virava o teto (86400000 ms = 24 h) e o quadro mostrava "86400 s".
-- Agora sem tempo fica em branco, e as linhas já gravadas com o teto nesses tipos de evento voltam a ficar em branco
-- (só "voltou sozinho" e "voltou à aba" trazem tempo de verdade).

create or replace function public.log_realtime_event(p_channel text, p_event text, p_detail text default null, p_down_ms integer default null)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null or p_event not in ('error', 'timeout', 'closed', 'stale', 'recovered', 'resync_visible', 'resync_online') then
    return;
  end if;
  insert into public.realtime_client_log (company_id, user_id, channel, event, detail, down_ms)
  values (public.current_company_id(), auth.uid(), left(p_channel, 80), p_event, left(p_detail, 200),
          case when p_down_ms is null then null else least(greatest(p_down_ms, 0), 86400000) end);
  if random() < 0.01 then
    delete from public.realtime_client_log where created_at < now() - interval '14 days';
  end if;
end;
$$;
grant execute on function public.log_realtime_event(text, text, text, integer) to authenticated;

update public.realtime_client_log set down_ms = null
 where down_ms = 86400000 and event in ('error', 'timeout', 'closed', 'stale', 'resync_online');
