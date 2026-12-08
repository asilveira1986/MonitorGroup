-- =====================================================================
-- Diagnóstico de desempenho do banco (somente leitura).
-- Cole no SQL Editor do Supabase e rode UMA consulta por vez (selecione o trecho e execute):
-- o editor só mostra o resultado da última. Não altera nada.
-- Mande o resultado das consultas 1, 2, 3, 6 e 7 (as outras só se algo chamar a atenção).
-- =====================================================================

-- 1) as consultas que mais consomem tempo do banco (total acumulado desde a última reinicialização das estatísticas)
select round(total_exec_time::numeric / 1000) as segundos_total, calls, round(mean_exec_time::numeric, 1) as ms_media,
       round(max_exec_time::numeric) as ms_max, rows, left(regexp_replace(query, '\s+', ' ', 'g'), 220) as consulta
from pg_stat_statements
order by total_exec_time desc
limit 15;

-- 2) as consultas mais lentas por chamada (com pelo menos 20 chamadas)
select calls, round(mean_exec_time::numeric) as ms_media, round(max_exec_time::numeric) as ms_max,
       left(regexp_replace(query, '\s+', ' ', 'g'), 220) as consulta
from pg_stat_statements
where calls >= 20
order by mean_exec_time desc
limit 15;

-- 3) maiores tabelas, linhas mortas e última limpeza (tabela inchada ou sem autovacuum deixa tudo lento)
select c.relname as tabela, pg_size_pretty(pg_total_relation_size(c.oid)) as tamanho, s.n_live_tup as linhas, s.n_dead_tup as mortas,
       s.last_autovacuum, s.last_autoanalyze
from pg_class c
join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
left join pg_stat_user_tables s on s.relid = c.oid
where c.relkind = 'r'
order by pg_total_relation_size(c.oid) desc
limit 20;

-- 4) tabelas lidas por varredura completa (falta de índice ou consulta sem filtro)
select relname as tabela, seq_scan, seq_tup_read, idx_scan, n_live_tup as linhas
from pg_stat_user_tables
where schemaname = 'public' and seq_scan > 100 and n_live_tup > 5000
order by seq_tup_read desc
limit 15;

-- 5) índices grandes que nunca foram usados (só pesam nas gravações)
select s.relname as tabela, s.indexrelname as indice, pg_size_pretty(pg_relation_size(s.indexrelid)) as tamanho, s.idx_scan
from pg_stat_user_indexes s
join pg_index i on i.indexrelid = s.indexrelid and not i.indisunique
where s.schemaname = 'public' and s.idx_scan = 0 and pg_relation_size(s.indexrelid) > 5 * 1024 * 1024
order by pg_relation_size(s.indexrelid) desc
limit 15;

-- 6) agora: conexões por estado e consultas rodando há mais de 3 segundos
select state, count(*) as conexoes, max(now() - query_start) as mais_antiga
from pg_stat_activity
where datname = current_database()
group by state
order by conexoes desc;

select pid, state, now() - query_start as rodando_ha, wait_event_type, wait_event, left(regexp_replace(query, '\s+', ' ', 'g'), 200) as consulta
from pg_stat_activity
where datname = current_database() and state <> 'idle' and now() - query_start > interval '3 seconds' and pid <> pg_backend_pid()
order by query_start;

-- 7) taxa de acerto do cache (abaixo de 99% indica falta de memória para o tamanho dos dados)
select round(100.0 * sum(heap_blks_hit) / nullif(sum(heap_blks_hit) + sum(heap_blks_read), 0), 2) as cache_tabelas_pct,
       (select round(100.0 * sum(idx_blks_hit) / nullif(sum(idx_blks_hit) + sum(idx_blks_read), 0), 2) from pg_statio_user_indexes) as cache_indices_pct
from pg_statio_user_tables;

-- 8) filas e tabelas de apoio que podem estar acumulando
select 'team_whatsapp_queue pendentes' as item, count(*) from public.team_whatsapp_queue where status = 'pending'
union all select 'outgoing_messages pendentes', count(*) from public.outgoing_messages where status in ('pending', 'sending')
union all select 'push_events', count(*) from public.push_events
union all select 'broadcast_trigger_log', count(*) from public.broadcast_trigger_log
union all select 'realtime_client_log', count(*) from public.realtime_client_log
union all select 'messages', count(*) from public.messages
union all select 'private_messages', count(*) from public.private_messages
union all select 'group_events', count(*) from public.group_events;
