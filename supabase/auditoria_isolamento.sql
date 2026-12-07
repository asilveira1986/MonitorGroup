-- =====================================================================
-- Auditoria de isolamento por empresa (somente leitura).
-- Cole no SQL Editor do Supabase e rode. Não altera nada.
-- Cada consulta deve voltar VAZIA, salvo onde o comentário diz o contrário.
-- =====================================================================

-- 1) tabelas do schema public sem RLS (esperado: nenhuma)
select c.relname as tabela
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
order by 1;

-- 2) tabelas com RLS ligada e nenhuma política (só o service_role acessa: confira se é a intenção)
select c.relname as tabela
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
  and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)
order by 1;

-- 3) tabelas sem company_id (esperado: só as globais: companies, indicators, indicator_blocks,
--    push_config, worker_status, worker_lock, wa_auth_state e tabelas filhas ligadas por chave a uma tabela com company_id)
select c.relname as tabela
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r'
  and not exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'company_id' and not a.attisdropped)
order by 1;

-- 4) políticas abertas demais: using (true) ou sem condição, para quem não é service_role
select tablename, policyname, cmd, roles, qual, with_check
from pg_policies
where schemaname = 'public'
  and (coalesce(qual, 'true') in ('true', '(true)') and cmd in ('SELECT', 'ALL', 'UPDATE', 'DELETE')
       or cmd in ('INSERT', 'ALL', 'UPDATE') and coalesce(with_check, 'true') in ('true', '(true)') and cmd <> 'SELECT')
order by 1, 2;

-- 5) views sem security_invoker (uma view comum ignora a RLS das tabelas que lê)
select c.relname as visao, c.reloptions
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'v'
  and not coalesce(c.reloptions::text, '') like '%security_invoker=true%'
order by 1;

-- 6) funções SECURITY DEFINER que anon ou authenticated podem executar e cujo código não menciona
--    empresa/usuário/permissão (candidatas a vazar dados entre empresas: confira uma a uma)
select p.proname as funcao, pg_get_function_identity_arguments(p.oid) as argumentos,
       has_function_privilege('anon', p.oid, 'execute') as anon,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prosecdef
  and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))
  and p.prorettype <> 'trigger'::regtype
  and p.prosrc !~* '(company|auth\.uid|visible_|can_|has_|is_admin|is_active|is_platform|private_chat_visible|ctx_)'
order by 1;

-- 7) funções SECURITY DEFINER abertas para anon (esperado: nenhuma, ou só as de login)
select p.proname as funcao, pg_get_function_identity_arguments(p.oid) as argumentos
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')
order by 1;

-- 8) Storage: o bucket 'media' deve ser privado e não deve ter política aberta
select id, public from storage.buckets;
select policyname, cmd, roles, qual from pg_policies where schemaname = 'storage' and tablename = 'objects';

-- 9) dados com empresa diferente da do registro pai (esperado: 0 em todas)
select 'mensagens x grupos' as verificacao, count(*) as divergentes
from public.messages m join public.groups g on g.id = m.group_id where m.company_id <> g.company_id
union all
select 'demandas x grupos', count(*) from public.demands d join public.groups g on g.id = d.group_id where d.company_id <> g.company_id
union all
select 'alertas x grupos', count(*) from public.alerts a join public.groups g on g.id = a.group_id where a.company_id <> g.company_id
union all
select 'grupos x conexões', count(*) from public.groups g join public.whatsapp_instances i on i.id = g.instance_id where g.company_id <> i.company_id
union all
select 'participantes x grupos', count(*) from public.group_participants gp join public.groups g on g.id = gp.group_id where gp.company_id <> g.company_id
union all
select 'conversas privadas x conexões', count(*) from public.private_chats c join public.whatsapp_instances i on i.id = c.instance_id where c.company_id <> i.company_id;

-- 10) usuários sem empresa (fora administradores da plataforma): esperado nenhum
select id, email, role from public.profiles where company_id is null and not platform_admin;
