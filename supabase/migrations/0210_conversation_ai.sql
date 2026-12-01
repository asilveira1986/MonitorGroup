-- =====================================================================
-- Análise da conversa por IA (Claude Haiku): decide se o grupo está aguardando resposta (da empresa ou do cliente) ou
-- se o assunto está encerrado. DESLIGADA por padrão.
--
--  * app_settings.conversation_ai_enabled: com a IA ligada (e a chave ANTHROPIC_API_KEY no worker), a análise SUBSTITUI a
--    pendência por regras ("Pendente empresa" / "Pendente cliente", colunas groups.followup_*). Desligada, ou quando a IA
--    não tem certeza, falha ou o limite do mês acaba, vale a pendência por regras de sempre.
--  * app_settings.conversation_ai_monthly_limit: teto de análises por mês e por empresa (0 = sem limite).
--  * conversation_analyses: a última análise de cada grupo, com o que as regras diziam na hora (para medir a concordância
--    e revisar as divergências antes de confiar na IA) e o texto-chave que evita analisar de novo a mesma conversa.
--  * conversation_ai_usage: chamadas e tokens por empresa e mês (custo).
--  * conversation_ai_summary / conversation_ai_divergences: os números e a lista de divergências, para administradores.
--  * reanalyze_group_followup: "Reanalisar" na conversa: o worker analisa de novo em poucos minutos.
-- =====================================================================

alter table public.app_settings
  add column if not exists conversation_ai_enabled boolean not null default false,
  add column if not exists conversation_ai_monthly_limit integer not null default 30000 check (conversation_ai_monthly_limit >= 0);

-- ---------------------------------------------------------------------
-- Última análise de cada grupo
-- ---------------------------------------------------------------------
create table if not exists public.conversation_analyses (
  group_id      uuid primary key references public.groups(id) on delete cascade,
  company_id    uuid not null references public.companies(id) on delete cascade,
  -- última mensagem analisada (mais as reações da equipe): igual ao que está na conversa = não analisa de novo
  cache_key     text,
  -- resposta da IA: situacao, aguardando_de, resumo, motivo, mensagem_ref, confianca
  result        jsonb,
  -- 'company' | 'client' | 'resolved' (a situação da IA, no mesmo vocabulário das regras); null = IA em dúvida ou com erro
  ai_status     text check (ai_status in ('company', 'client', 'resolved')),
  -- o que a pendência por regras dizia na mesma hora ('resolved' = sem pendência)
  rules_status  text check (rules_status in ('company', 'client', 'resolved')),
  -- true = a IA valeu no lugar das regras; false = ficou a regra (dúvida, erro, limite)
  used          boolean not null default false,
  -- true = IA e regras disseram o mesmo
  agreed        boolean,
  model         text,
  input_tokens  integer,
  output_tokens integer,
  error         text,
  analyzed_at   timestamptz not null default now()
);
create index if not exists conversation_analyses_company_idx on public.conversation_analyses (company_id, analyzed_at desc);
alter table public.conversation_analyses enable row level security;
drop policy if exists conversation_analyses_read on public.conversation_analyses;
create policy conversation_analyses_read on public.conversation_analyses for select
  using (company_id = (select public.current_company_id()) and (select public.is_admin()));

-- ---------------------------------------------------------------------
-- Consumo por empresa e mês
-- ---------------------------------------------------------------------
create table if not exists public.conversation_ai_usage (
  company_id    uuid not null references public.companies(id) on delete cascade,
  month         date not null,
  calls         integer not null default 0,
  input_tokens  bigint not null default 0,
  output_tokens bigint not null default 0,
  primary key (company_id, month)
);
alter table public.conversation_ai_usage enable row level security;
drop policy if exists conversation_ai_usage_read on public.conversation_ai_usage;
create policy conversation_ai_usage_read on public.conversation_ai_usage for select
  using (company_id = (select public.current_company_id()) and (select public.is_admin()));

-- só o worker (chave de serviço) soma o consumo
create or replace function public.conversation_ai_usage_add(p_company uuid, p_input integer, p_output integer)
returns void language sql security definer set search_path = public as $$
  insert into public.conversation_ai_usage (company_id, month, calls, input_tokens, output_tokens)
  values (p_company, date_trunc('month', now())::date, 1, greatest(coalesce(p_input, 0), 0), greatest(coalesce(p_output, 0), 0))
  on conflict (company_id, month) do update
    set calls = public.conversation_ai_usage.calls + 1,
        input_tokens = public.conversation_ai_usage.input_tokens + excluded.input_tokens,
        output_tokens = public.conversation_ai_usage.output_tokens + excluded.output_tokens
$$;
revoke all on function public.conversation_ai_usage_add(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.conversation_ai_usage_add(uuid, integer, integer) to service_role;

-- ---------------------------------------------------------------------
-- Números para a tela de Configurações (administradores)
-- ---------------------------------------------------------------------
create or replace function public.conversation_ai_summary(p_days integer default 14)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_from timestamptz := now() - make_interval(days => greatest(coalesce(p_days, 14), 1));
  v_month date := date_trunc('month', now())::date;
  v_result jsonb;
begin
  if not public.is_admin() then
    raise exception 'Só administradores veem a análise por IA.' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'analyzed',  count(*) filter (where a.result is not null),
    'used',      count(*) filter (where a.used),
    'agreed',    count(*) filter (where a.used and a.agreed),
    'diverged',  count(*) filter (where a.used and a.agreed is false),
    'uncertain', count(*) filter (where a.result is not null and not a.used),
    'errors',    count(*) filter (where a.error is not null)
  ) into v_result
  from public.conversation_analyses a
  where a.company_id = v_company and a.analyzed_at >= v_from;
  return v_result || coalesce(
    (select jsonb_build_object('month_calls', u.calls, 'month_input_tokens', u.input_tokens, 'month_output_tokens', u.output_tokens)
       from public.conversation_ai_usage u where u.company_id = v_company and u.month = v_month),
    jsonb_build_object('month_calls', 0, 'month_input_tokens', 0, 'month_output_tokens', 0));
end;
$$;
revoke all on function public.conversation_ai_summary(integer) from public, anon;
grant execute on function public.conversation_ai_summary(integer) to authenticated;

-- onde a IA e as regras discordaram (a IA valeu no lugar da regra): para conferir quem estava certo
create or replace function public.conversation_ai_divergences(p_days integer default 14, p_limit integer default 50)
returns table (
  group_id uuid, group_name text, rules_status text, ai_status text,
  summary text, reason text, confidence text, analyzed_at timestamptz
) language plpgsql stable security invoker set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores veem a análise por IA.' using errcode = '42501';
  end if;
  return query
  select a.group_id, g.name::text, a.rules_status, a.ai_status,
         a.result->>'resumo', a.result->>'motivo', a.result->>'confianca', a.analyzed_at
    from public.conversation_analyses a
    join public.groups g on g.id = a.group_id
   where a.company_id = public.current_company_id()
     and a.used and a.agreed is false
     and a.analyzed_at >= now() - make_interval(days => greatest(coalesce(p_days, 14), 1))
   order by a.analyzed_at desc
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
end;
$$;
revoke all on function public.conversation_ai_divergences(integer, integer) from public, anon;
grant execute on function public.conversation_ai_divergences(integer, integer) to authenticated;

-- ---------------------------------------------------------------------
-- "Reanalisar": quem pode ver o grupo e escrever pede uma análise nova (o worker refaz em poucos minutos)
-- ---------------------------------------------------------------------
create or replace function public.reanalyze_group_followup(p_group_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_write() then
    raise exception 'Seu perfil é somente para ver os painéis.' using errcode = '42501';
  end if;
  if not (p_group_id = any(public.visible_group_ids())) then
    raise exception 'Grupo não encontrado.' using errcode = 'P0002';
  end if;
  update public.conversation_analyses set cache_key = null where group_id = p_group_id;
  perform set_config('app.activity_skip', 'on', true);
  update public.groups set followup_updated_at = null where id = p_group_id;
  perform set_config('app.activity_skip', 'off', true);
end;
$$;
revoke all on function public.reanalyze_group_followup(uuid) from public, anon;
grant execute on function public.reanalyze_group_followup(uuid) to authenticated;

notify pgrst, 'reload schema';
