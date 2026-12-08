-- =====================================================================
-- Resumo diário de pendências: grupos de destino de qualquer número conectado.
--
--  * Antes, com um número de envio escolhido, só entravam os grupos desse número (0221/0223). O número
--    de envio vale para a equipe e para os telefones digitados; cada grupo do WhatsApp recebe o resumo
--    pelo número que participa dele (worker: sendToGroup usa a conexão do próprio grupo).
--  * pending_daily_targets() deixa de filtrar os grupos pelo número escolhido. Se o mesmo grupo existe em
--    mais de um número (mesmo jid), fica uma cópia só: a do número escolhido, senão a de um número conectado.
-- =====================================================================

create or replace function public.pending_daily_targets(s public.app_settings)
returns table (kind text, phone text, group_id uuid) language sql stable security definer set search_path = public as $$
  select 'tel'::text, n.p, null::uuid
    from (select distinct public.normalize_whats_phone(x) as p from unnest(s.pending_daily_whats_phones) x) n
   where n.p is not null
  union all
  select 'grp'::text, null::text, x.id
    from (
      select distinct on (coalesce(g.jid, g.id::text)) g.id
        from public.groups g
        left join public.whatsapp_instances i on i.id = g.instance_id
       where g.id = any(s.pending_daily_whats_group_ids) and g.company_id = s.company_id and g.removed_at is null
       order by coalesce(g.jid, g.id::text),
                (g.instance_id is not distinct from s.pending_daily_whats_instance_id) desc,
                (i.status = 'connected') desc nulls last,
                g.id
    ) x
$$;
revoke all on function public.pending_daily_targets(public.app_settings) from public, anon, authenticated;

notify pgrst, 'reload schema';
