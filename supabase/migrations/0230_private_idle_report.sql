-- =====================================================================
-- Relatório "Conversas privadas sem interação" (Gestão › Relatórios).
--
--  * private_idle_report(p_days): as conversas privadas em aberto (não finalizadas) cuja última mensagem,
--    de qualquer lado, é mais antiga que p_days dias; a mais parada primeiro. Conversa nova sem mensagem
--    conta pela data de criação.
--  * Roda com as permissões de quem chama (sem SECURITY DEFINER): a RLS das conversas decide o que cada
--    pessoa vê (as suas e as sem responsável; administradores veem todas).
--  * last_from_me: quem falou por último (true = equipe, false = cliente).
-- =====================================================================

create or replace function public.private_idle_report(p_days int default 7, p_limit int default 2000)
returns table (
  id uuid, name text, phone text, jid text, instance_id uuid, assigned_to uuid,
  last_at timestamptz, last_from_me boolean, last_preview text, tags uuid[], created_at timestamptz
) language sql stable set search_path = public as $$
  select c.id, c.name, c.phone, c.jid, c.instance_id, c.assigned_to,
         coalesce(m.sent_at, c.last_message_at, c.created_at), m.from_me, c.last_message_preview, c.tags, c.created_at
    from public.private_chats c
    left join lateral (
      select pm.sent_at, pm.from_me from public.private_messages pm where pm.chat_id = c.id order by pm.sent_at desc limit 1
    ) m on true
   where c.closed_at is null
     and public.can_use_private_chats()
     and coalesce(m.sent_at, c.last_message_at, c.created_at) < now() - make_interval(days => greatest(coalesce(p_days, 0), 0))
   order by coalesce(m.sent_at, c.last_message_at, c.created_at), c.id
   limit least(greatest(coalesce(p_limit, 2000), 1), 5000)
$$;
revoke all on function public.private_idle_report(int, int) from public, anon;
grant execute on function public.private_idle_report(int, int) to authenticated;

notify pgrst, 'reload schema';
