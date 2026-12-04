-- Quadro "Conexão do tempo real": o motivo das quedas.
-- O navegador já grava o texto do erro (detail) em realtime_client_log, mas o resumo só mostrava contagens. Esta função resume
-- as quedas (erro, canal que não respondeu, fechado, parado) pelo motivo, para dar para ver o que mais derruba a conexão.
-- O detalhe traz a mensagem do erro e o contexto do navegador (aba oculta ou visível, sem internet, token vencido).
create or replace function public.realtime_client_log_details(p_hours integer default 24)
returns table (event text, detail text, n integer, users integer, channels text)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores veem o registro.' using errcode = '42501';
  end if;
  return query
  select l.event, coalesce(nullif(btrim(l.detail), ''), '(sem detalhe)'), count(*)::integer, count(distinct l.user_id)::integer,
         (array_agg(distinct l.channel order by l.channel))[1:4]::text
    from public.realtime_client_log l
   where l.company_id = public.current_company_id()
     and l.created_at >= now() - make_interval(hours => greatest(p_hours, 1))
     and l.event in ('error', 'timeout', 'closed', 'stale')
   group by l.event, coalesce(nullif(btrim(l.detail), ''), '(sem detalhe)')
   order by count(*) desc
   limit 20;
end;
$$;
revoke all on function public.realtime_client_log_details(integer) from public, anon;
grant execute on function public.realtime_client_log_details(integer) to authenticated;
