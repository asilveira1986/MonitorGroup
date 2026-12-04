-- =====================================================================
-- Diagnóstico do dashboard lento: mede quanto o banco leva para montar o dashboard e quanto cada indicador pesa.
-- Só consulta (não altera dados). Rode no SQL Editor do Supabase, tudo de uma vez, e mande os resultados.
--
-- Resultados (abas): 1) tempo total, 2) indicadores do mais lento ao mais rápido, 3) maiores tabelas, 4) limite de tempo.
-- Observação: cálculos compartilhados (a lista de conversas do período, por exemplo) são feitos uma vez e aproveitados, então o
-- primeiro indicador que precisa deles "paga" a conta; leia a lista como ordem de grandeza, não como soma exata.
-- =====================================================================

-- entra como o primeiro administrador ativo: no SQL Editor não há usuário logado e as funções do dashboard pedem um
select set_config('request.jwt.claim.sub', (select id::text from public.profiles where role = 'admin' and active order by created_at limit 1), false);
select set_config('request.jwt.claims',
                  json_build_object('sub', (select id from public.profiles where role = 'admin' and active order by created_at limit 1), 'role', 'authenticated')::text,
                  false);

drop table if exists pg_temp.diag_tempos;
create temp table diag_tempos (periodo text, item text, ms integer);

do $$
declare
  v_p record;
  v_f jsonb;
  v_ind record;
  t0 timestamptz;
begin
  for v_p in
    select * from (values
      ('hoje', date_trunc('day', now()), now()),
      ('últimos 30 dias', now() - interval '30 days', now())
    ) as x(nome, de, ate)
  loop
    -- o dashboard inteiro, como o painel pede (indicadores + visão da gestão), a frio
    t0 := clock_timestamp();
    perform public.dashboard_bundle(v_p.de, v_p.ate + interval '1 second', null, null, false);
    insert into diag_tempos values (v_p.nome, '== dashboard inteiro ==', round(extract(epoch from clock_timestamp() - t0) * 1000));

    -- cada indicador ligado (filtro igual ao do painel; já fora do cache do passo acima)
    v_f := public.indicator_filters(v_p.de, v_p.ate, null, null);
    for v_ind in select i.key, i.params from public.my_indicators i where i.enabled order by i.key loop
      t0 := clock_timestamp();
      begin
        perform public.ind_cached(v_ind.key, v_f, v_ind.params);
      exception when others then
        null; -- o painel também mostra erro no cartão e segue
      end;
      insert into diag_tempos values (v_p.nome, v_ind.key, round(extract(epoch from clock_timestamp() - t0) * 1000));
    end loop;
  end loop;
end $$;

-- 1) tempo do dashboard inteiro (o painel faz esta chamada duas vezes: o período e a comparação)
select periodo, ms as dashboard_ms from diag_tempos where item = '== dashboard inteiro ==' order by periodo;

-- 2) indicadores, do mais lento ao mais rápido
select periodo, item as indicador, ms from diag_tempos where item <> '== dashboard inteiro ==' order by ms desc limit 25;

-- 3) maiores tabelas (muitas linhas sem índice adequado é o que mais pesa)
select relname as tabela, n_live_tup as linhas, pg_size_pretty(pg_total_relation_size(relid)) as tamanho
from pg_stat_user_tables where schemaname = 'public' order by pg_total_relation_size(relid) desc limit 12;

-- 4) limite de tempo das consultas desta conexão (consulta que passa dele é cancelada e o dashboard fica vazio)
show statement_timeout;
