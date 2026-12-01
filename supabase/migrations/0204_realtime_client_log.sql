-- Registro das quedas do tempo real vistas pelo navegador (a tela reconecta sozinha; aqui fica o que aconteceu).
create table if not exists public.realtime_client_log (
  id         bigserial primary key,
  company_id uuid not null default public.current_company_id(),
  user_id    uuid default auth.uid(),
  channel    text not null,
  event      text not null check (event in ('error', 'timeout', 'closed', 'stale', 'recovered', 'resync_visible', 'resync_online')),
  detail     text,
  down_ms    integer,
  created_at timestamptz not null default now()
);
create index if not exists realtime_client_log_idx on public.realtime_client_log (company_id, created_at desc);
alter table public.realtime_client_log enable row level security; -- sem políticas: só as funções abaixo mexem

create or replace function public.log_realtime_event(p_channel text, p_event text, p_detail text default null, p_down_ms integer default null)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null or p_event not in ('error', 'timeout', 'closed', 'stale', 'recovered', 'resync_visible', 'resync_online') then
    return;
  end if;
  insert into public.realtime_client_log (company_id, user_id, channel, event, detail, down_ms)
  values (public.current_company_id(), auth.uid(), left(p_channel, 80), p_event, left(p_detail, 200), least(p_down_ms, 86400000));
  -- limpeza: guarda 14 dias (de vez em quando, no próprio registro)
  if random() < 0.01 then
    delete from public.realtime_client_log where created_at < now() - interval '14 days';
  end if;
end;
$$;
revoke all on function public.log_realtime_event(text, text, text, integer) from public, anon;
grant execute on function public.log_realtime_event(text, text, text, integer) to authenticated;

-- resumo por tipo de evento e canal nas últimas p_hours horas (só administradores)
create or replace function public.realtime_client_log_stats(p_hours integer default 24)
returns table (event text, channel text, n integer, users integer, avg_down_ms integer, max_down_ms integer)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores veem o registro.' using errcode = '42501';
  end if;
  return query
  select l.event, l.channel, count(*)::integer, count(distinct l.user_id)::integer,
         round(avg(l.down_ms))::integer, max(l.down_ms)::integer
    from public.realtime_client_log l
   where l.company_id = public.current_company_id()
     and l.created_at >= now() - make_interval(hours => greatest(p_hours, 1))
   group by l.event, l.channel
   order by count(*) desc
   limit 40;
end;
$$;
revoke all on function public.realtime_client_log_stats(integer) from public, anon;
grant execute on function public.realtime_client_log_stats(integer) to authenticated;
