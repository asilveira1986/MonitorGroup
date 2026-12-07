-- =====================================================================
-- Análise de documentos: quando um cliente manda um documento num grupo monitorado, o sistema lê o arquivo (por regras
-- ou com IA), diz o que é (intimação, citação, notificação, comprovante...), tira os dados principais e diz se pede ação
-- da equipe; pode abrir alerta e demanda. DESLIGADA por padrão.
--
--  * app_settings.document_ai_mode: 'rules' (padrão) = só regras, sem IA e sem custo (lê o texto de PDFs, .txt e .csv:
--    processo, tipo, prazo, datas, audiência, partes e a providência por palavra-chave; worker/src/document-rules.ts);
--    'ai' = o Claude lê o arquivo (precisa de ANTHROPIC_API_KEY no worker).
--  * app_settings.document_ai_enabled: liga a análise (precisa de o arquivo ser guardado em "Imagens e arquivos no
--    sistema").
--  * app_settings.document_ai_types: tipos de mensagem analisados ('document', 'image' só no modo IA); padrão só documentos.
--  * app_settings.document_ai_alert_kinds: tipos de documento que abrem um alerta no painel (ex.: 'atestado'), mais
--    'ilegivel' para avisar quando o arquivo veio ilegível.
--  * app_settings.document_ai_demand_kinds: tipos de documento que abrem uma DEMANDA quando pedem ação (padrão: intimação,
--    citação, decisão judicial e notificação). A demanda traz a ação, o processo e o prazo (data escrita no documento ou
--    contada em dias úteis pelo worker, worker/src/legal-deadline.ts) e tem a origem 'document'.
--  * app_settings.document_ai_monthly_limit: teto de análises por mês e por empresa (0 = sem limite).
--  * messages.doc_ai: o resultado, mostrado embaixo do arquivo na conversa. Sai junto com o arquivo (prazo de guarda) e
--    com o conteúdo da mensagem (LGPD, 0096).
--  * document_ai_usage + document_ai_summary: chamadas e tokens por empresa e mês (custo), para administradores.
-- =====================================================================

alter table public.app_settings
  add column if not exists document_ai_enabled boolean not null default false,
  add column if not exists document_ai_types text[] not null default '{document}',
  add column if not exists document_ai_alert_kinds text[] not null default '{}',
  add column if not exists document_ai_monthly_limit integer not null default 3000 check (document_ai_monthly_limit >= 0),
  add column if not exists document_ai_demand_kinds text[] not null default '{intimacao,citacao,decisao_judicial,notificacao}',
  add column if not exists document_ai_mode text not null default 'rules' check (document_ai_mode in ('rules', 'ai'));

-- nova origem de demanda: aberta pela IA a partir de um documento
alter table public.demands drop constraint if exists demands_source_check;
alter table public.demands add constraint demands_source_check
  check (source in ('manual', 'keyword', 'ai', 'commitment', 'document'));

alter table public.messages
  add column if not exists doc_ai jsonb;

-- o resultado da IA tem dados do documento (nome, CPF, valores): sai quando o arquivo é apagado pelo prazo ou quando o
-- conteúdo da mensagem é apagado (prazo de guarda / pedido do titular)
create or replace function public.messages_clear_doc_ai()
returns trigger language plpgsql as $$
begin
  if new.doc_ai is not null
     and ((new.anonymized_at is not null and old.anonymized_at is null)
          or (old.media_path is not null and new.media_path is null)) then
    new.doc_ai := null;
  end if;
  return new;
end;
$$;
drop trigger if exists messages_clear_doc_ai on public.messages;
create trigger messages_clear_doc_ai before update of anonymized_at, media_path on public.messages
  for each row execute function public.messages_clear_doc_ai();

-- ---------------------------------------------------------------------
-- Consumo por empresa e mês
-- ---------------------------------------------------------------------
create table if not exists public.document_ai_usage (
  company_id    uuid not null references public.companies(id) on delete cascade,
  month         date not null,
  calls         integer not null default 0,
  input_tokens  bigint not null default 0,
  output_tokens bigint not null default 0,
  primary key (company_id, month)
);
alter table public.document_ai_usage enable row level security;
drop policy if exists document_ai_usage_read on public.document_ai_usage;
create policy document_ai_usage_read on public.document_ai_usage for select
  using (company_id = (select public.current_company_id()) and (select public.is_admin()));

-- só o worker (chave de serviço) soma o consumo
create or replace function public.document_ai_usage_add(p_company uuid, p_input integer, p_output integer)
returns void language sql security definer set search_path = public as $$
  insert into public.document_ai_usage (company_id, month, calls, input_tokens, output_tokens)
  values (p_company, date_trunc('month', now())::date, 1, greatest(coalesce(p_input, 0), 0), greatest(coalesce(p_output, 0), 0))
  on conflict (company_id, month) do update
    set calls = public.document_ai_usage.calls + 1,
        input_tokens = public.document_ai_usage.input_tokens + excluded.input_tokens,
        output_tokens = public.document_ai_usage.output_tokens + excluded.output_tokens
$$;
revoke all on function public.document_ai_usage_add(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.document_ai_usage_add(uuid, integer, integer) to service_role;

-- ---------------------------------------------------------------------
-- Números para a tela de Configurações (administradores): consumo do mês e documentos por tipo nos últimos dias
-- ---------------------------------------------------------------------
create or replace function public.document_ai_summary(p_days integer default 30)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_month date := date_trunc('month', now())::date;
  v_kinds jsonb;
begin
  if not public.is_admin() then
    raise exception 'Só administradores veem a análise de documentos.' using errcode = '42501';
  end if;
  select coalesce(jsonb_object_agg(k.tipo, k.n), '{}'::jsonb) into v_kinds
  from (
    select m.doc_ai->>'tipo' as tipo, count(*) as n
      from public.messages m
      join public.groups g on g.id = m.group_id
     where g.company_id = v_company
       and m.doc_ai is not null
       and m.sent_at >= now() - make_interval(days => greatest(coalesce(p_days, 30), 1))
     group by 1
  ) k;
  return jsonb_build_object('kinds', v_kinds) || coalesce(
    (select jsonb_build_object('month_calls', u.calls, 'month_input_tokens', u.input_tokens, 'month_output_tokens', u.output_tokens)
       from public.document_ai_usage u where u.company_id = v_company and u.month = v_month),
    jsonb_build_object('month_calls', 0, 'month_input_tokens', 0, 'month_output_tokens', 0));
end;
$$;
revoke all on function public.document_ai_summary(integer) from public, anon;
grant execute on function public.document_ai_summary(integer) to authenticated;

notify pgrst, 'reload schema';
