-- =====================================================================
-- Conversas paradas: grupos que continuam EM ABERTO no sistema
-- ("Aguardando resposta" / "Pendente empresa" / "Pendente cliente")
-- e em que o CLIENTE não escreve há mais de 3 dias.
-- Só consulta (não altera nada). Rode no SQL Editor do Supabase; o editor
-- mostra o resultado do último comando, então rode um bloco por vez
-- (selecione e clique em Run). Para mudar o prazo, troque '3 days'.
-- =====================================================================

-- 1) Quantas são (total e por situação) ----------------------------------
with abertas as (
  select g.*,
         case when g.followup_status = 'company' then 'Pendente empresa'
              when g.followup_status = 'client'  then 'Pendente cliente'
              when g.pending_since is not null   then 'Aguardando resposta (SLA)'
         end as situacao
  from public.groups g
  where g.removed_at is null
    and g.monitored
    and (g.followup_status in ('company', 'client') or g.pending_since is not null)
    and coalesce(g.last_client_message_at, '-infinity') < now() - interval '3 days'
)
select coalesce(situacao, 'TOTAL') as situacao, count(*) as conversas
from abertas
group by rollup (situacao)
order by (situacao is null), conversas desc;

-- 2) Lista, mais paradas primeiro ----------------------------------------
select c.name                                                        as empresa,
       g.name                                                        as grupo,
       case when g.followup_status = 'company' then 'Pendente empresa'
            when g.followup_status = 'client'  then 'Pendente cliente'
            else 'Aguardando resposta (SLA)' end                     as situacao,
       g.last_client_message_at                                      as ultima_msg_cliente,
       floor(extract(epoch from now() - g.last_client_message_at) / 86400)::int as dias_sem_cliente,
       g.last_team_message_at                                        as ultima_msg_equipe,
       floor(extract(epoch from now() - g.last_team_message_at) / 86400)::int   as dias_sem_equipe,
       coalesce(g.followup_since, g.pending_since)                   as em_aberto_desde,
       g.followup_reason                                             as motivo,
       left(g.last_message_preview, 120)                             as ultima_mensagem
from public.groups g
join public.companies c on c.id = g.company_id
where g.removed_at is null
  and g.monitored
  and (g.followup_status in ('company', 'client') or g.pending_since is not null)
  and coalesce(g.last_client_message_at, '-infinity') < now() - interval '3 days'
order by g.last_client_message_at nulls first;
