-- =====================================================================
-- Quantidade de mensagens por período (Dashboard › "Mensagens por período").
--
-- messages_by_period(): mensagens recebidas (do cliente) e enviadas (da equipe) agrupadas por dia ou por hora, no fuso da
-- empresa, dos grupos monitorados ('grupos') ou das conversas privadas ('privado'). Só as de quem pode ver (as permissões das
-- tabelas valem: a função roda com as permissões de quem pede). Não conta mensagem apagada, oculta nem técnica (reação,
-- protocolo...). Devolve só os períodos com mensagem; a tela preenche os vazios com zero.
-- =====================================================================

create or replace function public.messages_by_period(
  p_from timestamptz,
  p_to timestamptz,
  p_group_id uuid default null,
  p_origin text default 'grupos',
  p_bucket text default 'day',
  p_user uuid default null
)
returns jsonb
language plpgsql stable set search_path = public as $$
declare
  v_tz text;
  v_unit text := case when p_bucket = 'hour' then 'hour' else 'day' end;
  v_rows jsonb;
begin
  select coalesce(nullif(timezone, ''), 'America/Sao_Paulo') into v_tz
    from public.app_settings where company_id = public.current_company_id();
  v_tz := coalesce(v_tz, 'America/Sao_Paulo');

  if p_origin = 'privado' then
    select coalesce(jsonb_agg(jsonb_build_object('at', b.at, 'received', b.received, 'sent', b.sent) order by b.at), '[]'::jsonb)
      into v_rows
      from (
        select to_char(date_trunc(v_unit, m.sent_at at time zone v_tz), 'YYYY-MM-DD"T"HH24:MI') as at,
               (count(*) filter (where not m.from_me))::int as received,
               (count(*) filter (where m.from_me))::int as sent
          from public.private_messages m
          join public.private_chats c on c.id = m.chat_id
         where m.sent_at >= p_from and m.sent_at < p_to
           and m.deleted_at is null and m.hidden_at is null
           and not public.is_technical_message_type(m.message_type)
           and (p_user is null or c.assigned_to = p_user)
         group by 1
      ) b;
  else
    select coalesce(jsonb_agg(jsonb_build_object('at', b.at, 'received', b.received, 'sent', b.sent) order by b.at), '[]'::jsonb)
      into v_rows
      from (
        select to_char(date_trunc(v_unit, m.sent_at at time zone v_tz), 'YYYY-MM-DD"T"HH24:MI') as at,
               (count(*) filter (where not m.from_team))::int as received,
               (count(*) filter (where m.from_team))::int as sent
          from public.messages m
          join public.groups g on g.id = m.group_id
         where m.sent_at >= p_from and m.sent_at < p_to
           and g.monitored and g.removed_at is null
           and m.deleted_at is null and m.hidden_at is null
           and not public.is_technical_message_type(m.message_type)
           and (p_group_id is null or m.group_id = p_group_id)
         group by 1
      ) b;
  end if;

  return jsonb_build_object('bucket', v_unit, 'timezone', v_tz, 'rows', v_rows);
end;
$$;
revoke all on function public.messages_by_period(timestamptz, timestamptz, uuid, text, text, uuid) from public, anon;
grant execute on function public.messages_by_period(timestamptz, timestamptz, uuid, text, text, uuid) to authenticated;

notify pgrst, 'reload schema';
