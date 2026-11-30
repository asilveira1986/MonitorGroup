-- Medição do atraso no envio de mensagens privadas, etapa por etapa:
--   servidor  = do clique até a ação responder (Vercel + banco)             -> client_action_ms (medido no navegador)
--   fila      = do envio gravado até o worker pegar                         -> picked_at - created_at
--   whatsapp  = do worker pegar até o WhatsApp aceitar a mensagem           -> sent_at - picked_at
--   total     = do clique até a mensagem aparecer na tela como enviada      -> client_seen_ms (medido no navegador)
alter table public.private_outgoing
  add column if not exists picked_at timestamptz,
  add column if not exists client_action_ms integer,
  add column if not exists client_seen_ms integer;

-- o navegador informa os dois tempos que só ele enxerga (só para o próprio envio)
create or replace function public.report_private_send_timing(p_outgoing_id uuid, p_action_ms integer, p_seen_ms integer)
returns void
language sql security definer set search_path = public
as $$
  update public.private_outgoing
     set client_action_ms = least(greatest(p_action_ms, 0), 600000),
         client_seen_ms = least(greatest(p_seen_ms, 0), 600000)
   where id = p_outgoing_id and created_by = auth.uid() and company_id = public.current_company_id();
$$;
revoke all on function public.report_private_send_timing(uuid, integer, integer) from public, anon;
grant execute on function public.report_private_send_timing(uuid, integer, integer) to authenticated;

-- resumo por etapa nas últimas p_hours horas (só administradores)
create or replace function public.private_send_timing_stats(p_hours integer default 24)
returns table (stage text, n integer, avg_ms integer, p50_ms integer, p95_ms integer, max_ms integer)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores veem a medição.' using errcode = '42501';
  end if;
  return query
  with o as (
    select client_action_ms::numeric as servidor,
           extract(epoch from (picked_at - created_at)) * 1000 as fila,
           extract(epoch from (sent_at - picked_at)) * 1000 as whatsapp,
           client_seen_ms::numeric as total
      from public.private_outgoing
     where company_id = public.current_company_id()
       and created_at >= now() - make_interval(hours => greatest(p_hours, 1))
       and coalesce(message_type, 'text') = 'text'
  ), s as (
    select 'servidor'::text as st, servidor as v from o where servidor is not null
    union all select 'fila', fila from o where fila is not null and fila >= 0
    union all select 'whatsapp', whatsapp from o where whatsapp is not null and whatsapp >= 0
    union all select 'total', total from o where total is not null
  )
  select s.st, count(*)::integer,
         round(avg(s.v))::integer,
         round(percentile_cont(0.5) within group (order by s.v))::integer,
         round(percentile_cont(0.95) within group (order by s.v))::integer,
         round(max(s.v))::integer
    from s group by s.st
   order by array_position(array['servidor', 'fila', 'whatsapp', 'total'], s.st);
end;
$$;
revoke all on function public.private_send_timing_stats(integer) from public, anon;
grant execute on function public.private_send_timing_stats(integer) to authenticated;
