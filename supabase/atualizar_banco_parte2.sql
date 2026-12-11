-- =====================================================================
-- ATUALIZAÇÃO DO BANCO, PARTE 2 DE 2 (gerado por supabase/build-updates.sh)
-- Rode as partes na ordem (1, 2...). Cada uma pode ser repetida.
-- Junta os scripts 0002 em diante, na ordem. Pode ser executado quantas
-- vezes quiser.
-- Pré-requisito: 0001_schema.sql já executado (instalação inicial).
--
-- O banco guarda quais scripts já foram aplicados (schema_migrations):
-- só os que faltam rodam, então quase nada é travado. Se mesmo assim o
-- banco acusar "deadlock detected" (o worker e o painel usando as tabelas),
-- a parte é repetida sozinha, até 5 vezes. Se ainda assim falhar, o que já
-- foi aplicado fica e basta executar de novo.
-- =====================================================================

-- confere o banco antes de qualquer coisa: precisa ter a instalação inicial (0001_schema.sql)
do $$
begin
  if to_regclass('public.whatsapp_instances') is null or to_regclass('public.groups') is null then
    raise exception 'ESTE BANCO NÃO TEM A INSTALAÇÃO INICIAL (0001_schema.sql). Banco: %. Você está no projeto certo do Supabase? Compare o código no endereço da página (supabase.com/dashboard/project/CÓDIGO/...) com o SUPABASE_URL do app. Se for um projeto novo, rode antes supabase/migrations/0001_schema.sql e depois esta parte 1 e a parte 2.', current_database();
  end if;
end $$;

-- controle dos scripts aplicados
create table if not exists public.schema_migrations (
  version    text primary key,
  applied_at timestamptz not null default now()
);
alter table public.schema_migrations enable row level security;

-- aplica um script uma vez só; deadlock ou trava demorada: espera e tenta de novo
create or replace function public._apply_migration(p_version text, p_sql text)
returns text
language plpgsql
as $fn$
declare
  i int;
begin
  if exists (select 1 from public.schema_migrations where version = p_version) then
    return p_version || ': já aplicado';
  end if;
  for i in 1..5 loop
    begin
      perform set_config('lock_timeout', '15s', true);
      execute p_sql;
      insert into public.schema_migrations (version) values (p_version) on conflict do nothing;
      return p_version || ': aplicado';
    exception when deadlock_detected or lock_not_available then
      if i = 5 then
        raise;
      end if;
      raise notice '%: tabela ocupada (tentativa %), tentando de novo...', p_version, i;
      perform pg_sleep(2 * i);
    end;
  end loop;
  return p_version;
end;
$fn$;

-- primeira vez com o controle: marca como aplicados os scripts que o banco já
-- tem (todos antes do primeiro item da conferência que falta), para não refazer tudo
do $seed$
declare
  v_fail text;
begin
  if exists (select 1 from public.schema_migrations) then
    return;
  end if;
  begin
    execute $q$
      select coalesce(min(substring(item from '\((\d{4})\)')), '9999')
      from (values
  (1, 'Indicadores e configurações (0008)', to_regclass('public.indicators') is not null),
  (2, 'Horário comercial nos indicadores (0009)', to_regprocedure('public.business_seconds(timestamptz,timestamptz,jsonb)') is not null),
  (3, 'Demandas (0010)', to_regclass('public.demands') is not null),
  (4, 'Blocos 3 e 4 de indicadores (0011)', to_regprocedure('public.ind_grupos_silenciosos(jsonb,jsonb)') is not null),
  (5, 'Responder pelo sistema (0012)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'reply_allowed')),
  (6, 'Um worker por vez (0013)', to_regclass('public.worker_lock') is not null),
  (7, 'Reincidência de falta de resposta (0014)', to_regprocedure('public.ind_reincidencia_sem_resposta(jsonb,jsonb)') is not null),
  (8, 'Alerta de reincidência (0015)', exists (select 1 from public.alert_rules where type = 'recurrence')),
  (9, 'Horários de pico com resumo (0016)', (select description like 'Quando os clientes mais escrevem%' from public.indicators where key = 'horarios_pico')),
  (10, 'Pendentes por grupo e arquivos recebidos (0017)', to_regprocedure('public.ind_arquivos_recebidos(jsonb,jsonb)') is not null),
  (11, 'Tempo de resposta desde a última mensagem do cliente (0018)',
      exists (select 1 from pg_proc where proname = 'ingest_message' and pronamespace = 'public'::regnamespace
              and obj_description(oid, 'pg_proc') ~ '00(18|37|43)')),
  (12, 'Análise "Precisa de resposta?" (0019)', to_regprocedure('public.ind_analise_sem_resposta(jsonb,jsonb)') is not null),
  (13, 'Arquivos sem visualização (0020)', to_regprocedure('public.mark_media_seen(uuid,uuid)') is not null),
  (14, 'Início e fechamento das conversas (0021)', to_regprocedure('public.ind_conversas_ciclo(jsonb,jsonb)') is not null),
  (15, 'Acompanhamento do dia (0022)', to_regprocedure('public.ind_dia_hora_a_hora(jsonb,jsonb)') is not null),
  (16, 'Painel de grupos (0023)', to_regprocedure('public.groups_panel()') is not null),
  (17, 'Configuração do alerta de nova mensagem (0024)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'msg_alert_auto_close')),
  (18, 'Alertas em tela e SLA excedido (0025)', to_regprocedure('public.sla_breaches()') is not null),
  (19, 'Demandas pelo compromisso da equipe (0026)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'demand_commitment_enabled')),
  (20, 'Setores e permissões por setor (0027)', to_regclass('public.sectors') is not null
      and (select not prosecdef from pg_proc where oid = 'public.indicator_values(timestamptz,timestamptz,uuid,uuid)'::regprocedure)),
  (21, 'Gatilhos de compromisso para demandas (0028)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'demand_commitment_verbs')),
  (22, 'Visão da gestão no dashboard (0029)', to_regprocedure('public.management_summary(timestamptz,timestamptz,uuid,uuid)') is not null),
  (23, 'Multiempresa (0030)', to_regclass('public.companies') is not null
      and to_regprocedure('public.create_company(text,text,text,text,text,integer,integer,text)') is not null),
  (24, 'Menus liberados por empresa (0031)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'menu_access')),
  (25, 'Aviso por voz (0032)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'msg_alert_voice')),
  (26, 'Aviso por voz nas regras de alerta (0033)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'alert_rules' and column_name = 'voice')),
  (27, 'Opções do aviso por voz (0034)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'msg_alert_voice_templates')),
  (28, 'Perfil somente ver painéis (0035)', to_regprocedure('public.can_write()') is not null),
  (29, 'Membros dos grupos (0036)', to_regclass('public.group_participants') is not null),
  (30, 'Desconsiderar figurinha/emoji (0037)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'messages' and column_name = 'ignored_as_last')),
  (31, 'Imagens e áudios no sistema (0038)', to_regprocedure('public.media_usage()') is not null
      and exists (select 1 from storage.buckets where id = 'media' and not public)),
  (32, 'Responsável pelo grupo (0039)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'groups' and column_name = 'responsible_member_id')),
  (33, 'Recalcular grupos pela equipe (0040)', to_regprocedure('public.recalc_company_groups(uuid)') is not null),
  (34, 'Frases a ignorar (0041)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'ignore_phrases')),
  (35, 'Mensagens rápidas (0042)', to_regclass('public.quick_replies') is not null),
  (36, 'Fechamento da conversa (0043)', (to_regprocedure('public.send_group_message(uuid,text,uuid,boolean)') is not null
       or to_regprocedure('public.send_group_message(uuid,text,uuid,boolean,jsonb)') is not null
       or to_regprocedure('public.send_group_message(uuid,text,uuid,boolean,jsonb,text[])') is not null
       or to_regprocedure('public.send_group_message(uuid,text,uuid,boolean,jsonb,text[],boolean)') is not null)
      and exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'groups' and column_name = 'closed_at')),
  (37, 'Fotos de perfil (0044)', to_regclass('public.contact_avatars') is not null),
  (38, 'Foto de perfil ampliada (0045)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'contact_avatars' and column_name = 'full_path')),
  (39, 'Busca de palavras-chave mais rápida (0046)',
      coalesce(obj_description('public.match_keyword(text,jsonb)'::regprocedure, 'pg_proc'), '') like '%0046%'
      or exists (select 1 from pg_proc where proname = 'match_keyword' and prolang = (select oid from pg_language where lanname = 'plpgsql'))
      -- 0115 refez a busca (padrão das palavras guardado no carregamento)
      or to_regprocedure('public.kw_pattern(jsonb)') is not null),
  (40, 'Nome e telefone do cliente na conversa (0047)', coalesce(pg_get_functiondef('public.group_members(uuid)'::regprocedure) like '%p.lid,%', false)),
  (41, 'Sem mensagens técnicas do WhatsApp (0048)', not exists (select 1 from public.messages
      where message_type in ('secretEncrypted', 'encEventResponse', 'encComment', 'pollResultSnapshot', 'placeholder', 'statusMention'))),
  (42, 'Arquivos e vídeos + equipe com acesso (0049)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'team_members' and column_name = 'user_email')),
  (43, 'Log de atividades (0050)', to_regprocedure('public.platform_activity_log(timestamptz,timestamptz,uuid,text,text,integer,integer)') is not null),
  (44, 'Equipe reconhecida pelo LID (0051)', exists (select 1 from pg_proc where proname in ('recalc_company_groups', 'recalc_company_groups_core', 'recalc_company_reclassify')
      and pronamespace = 'public'::regnamespace and prosrc like '%gp.lid = m.sender_jid%')),
  (45, 'Silenciar grupo retirado (0053)', to_regclass('public.group_mutes') is null and not exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'sectors' and column_name = 'can_mute')),
  (46, 'Silenciar alertas retirado (0055)', to_regclass('public.alert_type_mutes') is null and not exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'sectors' and column_name = 'can_mute_alerts')),
  (47, 'Vários responsáveis por grupo (0056)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'groups' and column_name = 'responsible_member_ids')
      and to_regprocedure('public.my_alert_groups()') is not null),
  (48, 'Grupo sem responsável avisa todos (0057)', coalesce(pg_get_functiondef('public.my_alert_groups()'::regprocedure) like '%cardinality(g.responsible_member_ids) = 0%', false)),
  (49, 'Meus alertas (0058)', to_regprocedure('public.set_my_alerts_off(boolean)') is not null),
  (50, 'Entrega pelo responsável e agenda (0059)', to_regprocedure('public.my_due_demands()') is not null
      and exists (select 1 from pg_trigger where tgname = 'demands_check_delivery')),
  (51, 'Compromissos na agenda (0060)', to_regclass('public.agenda_events') is not null),
  (52, 'Tipos de demanda (0061)', to_regprocedure('public.rename_demand_type(text,text)') is not null),
  (53, 'Reações nas mensagens (0062)', to_regclass('public.message_reactions') is not null),
  (54, 'Responsável vê as próprias demandas (0063)', exists (select 1 from pg_policies where tablename = 'demands' and policyname = 'demands_read'
      and qual like '%my_team_member_ids%')),
  (55, 'Pacotes técnicos barrados no banco (0064)', exists (select 1 from pg_trigger where tgname = 'messages_skip_technical')),
  (56, 'Envio de mensagem sem erro de assignee_id (0065)', coalesce(pg_get_functiondef('public.guard_group_write()'::regprocedure) like '%só são lidos em gravações de demandas%', false)),
  (57, 'Editar e apagar mensagens (0066)', to_regprocedure('public.request_message_action(uuid,text,text)') is not null),
  (58, 'Apagar para mim (0067)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'messages' and column_name = 'hidden_at')),
  (59, 'Entregue e lida (0068)', to_regclass('public.message_receipts') is not null),
  (60, 'Conversas privadas (0069)', to_regclass('public.private_chats') is not null and to_regprocedure('public.start_private_chat(text,text,text)') is not null),
  (61, 'Conversas privadas: arquivos, reações, editar e apagar (0070)', to_regprocedure('public.request_private_action(uuid,text,text,text)') is not null),
  (62, 'Conversas privadas: enviar arquivos e citar (0071)', exists (select 1 from pg_proc where proname = 'send_private_message' and pronamespace = 'public'::regnamespace)),
  (63, 'Sincronizar contatos (0072)', to_regprocedure('public.request_contacts_sync()') is not null),
  (64, 'Contatos com o nome salvo (0073)', to_regprocedure('public.save_wa_contacts(uuid,jsonb)') is not null),
  (65, 'Enviar áudio (0074)', to_regprocedure('public.send_group_message(uuid,text,uuid,boolean,jsonb)') is not null
       or to_regprocedure('public.send_group_message(uuid,text,uuid,boolean,jsonb,text[])') is not null
       or to_regprocedure('public.send_group_message(uuid,text,uuid,boolean,jsonb,text[],boolean)') is not null),
  (66, 'Nome salvo pelo número (0075)', to_regprocedure('public.phone_key(text)') is not null),
  (67, 'Verificação completa cliente × equipe (0076)', to_regclass('public.group_participants_lid_idx') is not null),
  (68, 'Número do LID pela sessão (0077)', to_regprocedure('public.lid_phone(uuid,text)') is not null),
  (69, 'Mensagens sem remetente (0078)', to_regprocedure('public.set_message_sender(uuid,uuid)') is not null),
  (70, 'Membros × atendentes e agenda (0079)', exists (select 1 from pg_proc where proname = 'group_members' and prosrc like '%phone_key%')),
  (71, 'Remetente pela citação (0080)', to_regprocedure('public.identify_message_sender(uuid,text,text,text,uuid,boolean)') is not null),
  (72, 'Remetente pelos membros do grupo (0081)', exists (select 1 from pg_proc where proname in ('recalc_company_groups', 'recalc_company_groups_core', 'recalc_company_reclassify') and prosrc like '%0081%')),
  (73, 'Log do quem enviou? (0082)', exists (select 1 from pg_proc where proname = 'set_message_sender' and prosrc like '%activity_log%')),
  (74, 'Logo da empresa e foto dos atendentes (0083)', to_regprocedure('public.set_company_logo(text)') is not null),
  (75, 'Revisão só dos grupos que mudaram (0084)', to_regprocedure('public.recalc_company_senders(uuid)') is not null),
  (76, 'Meu perfil (0085)', to_regprocedure('public.update_my_profile(text,text)') is not null),
  (77, 'Responsável na lista de membros (0086)', exists (select 1 from pg_proc where proname = 'group_members' and prosrc like '%team_member_id%')),
  (78, 'Responsável vê os seus grupos (0087)', to_regprocedure('public.my_responsible_group_ids()') is not null),
  (79, 'Duração dos áudios (0088)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'messages' and column_name = 'media_seconds')),
  (80, 'Agradecimento depois da equipe (0089)', to_regprocedure('public.is_thanks_after_team(text)') is not null),
  (81, 'Citações nas respostas (0090)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'messages' and column_name = 'quoted_wa_id')),
  (82, 'Aviso ao cliente da demanda (0091)', to_regprocedure('public.demands_notify_client()') is not null),
  (83, 'Aviso de demanda concluída (0092)', to_regprocedure('public.deliver_demand(uuid,text,text)') is not null),
  (84, 'Avisos do sistema sempre vão (0093)', exists (select 1 from pg_proc where proname = 'guard_group_write' and prosrc like '%system_notice%')),
  (85, 'Todos respondem nos grupos (0094)', exists (select 1 from pg_proc where proname = 'has_group_permission' and prosrc like '%(0094)%')),
  (86, 'Sem acesso sem login (0095)', not has_function_privilege('anon', 'public.company_indicator_params(uuid,text)', 'execute')),
  (87, 'LGPD: prazo de guarda e pedidos dos titulares (0096)', to_regprocedure('public.lgpd_person_erase(text)') is not null),
  (88, 'Agenda por usuário (0097)', to_regclass('public.agenda_event_people') is not null),
  (89, 'Notificações push (0098)', to_regprocedure('public.claim_push_deliveries(integer)') is not null),
  (90, 'Push sem avisos atrasados (0099)', coalesce(position('30 minutes' in pg_get_functiondef(to_regprocedure('public.claim_push_deliveries(integer)'))), 0) > 0),
  (91, 'Push: permissões do worker (0100)', coalesce(has_table_privilege('service_role', to_regclass('public.push_events'), 'update'), false)),
  (92, 'Lembretes dos compromissos (0101)', to_regprocedure('public.agenda_reminder_label(integer,boolean)') is not null),
  (93, 'Tipos e repetição dos compromissos (0102)', to_regprocedure('public.delete_agenda_event(uuid,text)') is not null
        and exists (select 1 from pg_trigger where tgname = 'agenda_people_push' and tgrelid = to_regclass('public.agenda_event_people'))),
  (94, 'Etiquetas de clientes (0103)', to_regprocedure('public.set_group_tags(uuid,uuid[])') is not null),
  (95, 'LGPD só para o administrador geral (0104)', exists (select 1 from pg_trigger where tgname = 'app_settings_guard_retention')),
  (96, 'Encaminhar e responder entre conversas (0105)', to_regprocedure('public.forward_message(text,uuid,text,uuid)') is not null),
  (97, 'Avisos no WhatsApp da equipe (0106)', to_regprocedure('public.claim_team_whatsapp(integer)') is not null),
  (98, 'Pessoas e setores sem cadastro duplicado (0107)', to_regprocedure('public.agenda_sectors()') is not null),
  (99, 'Limpeza do que fica sem uso (0108)', to_regprocedure('public.cleanup_old_data()') is not null),
  (100, 'Lista de contatos completa (0109)', to_regprocedure('public.contact_directory(text,integer)') is not null),
  (101, 'Agradecimento respondendo a equipe (0110)', exists (select 1 from public.schema_migrations where version = '0110')),
  (102, 'Reação da equipe conta como resposta (0111)', to_regprocedure('public.answer_by_reaction(uuid)') is not null),
  (103, 'Contatos (0112)', to_regprocedure('public.save_contact(uuid,text,text,text,text,text,uuid[])') is not null),
  (104, 'Contatos com nome e foto (0113)', exists (select 1 from pg_proc where proname = 'contact_directory' and prosrc like '%photo_jid%')),
  (105, 'Conversas privadas por usuário (0114)', coalesce(to_regprocedure('public.assign_private_chat(uuid,uuid)'), to_regprocedure('public.assign_private_chat(uuid,uuid,text)')) is not null),
  (106, 'Dashboard mais rápido (0115)', to_regprocedure('public.dashboard_bundle(timestamptz,timestamptz,uuid,uuid,boolean)') is not null),
  (107, 'Assinatura no privado (0116)', to_regprocedure('public.private_sign_text(uuid,uuid,text)') is not null),
  (108, 'Nome dos contatos sem número mascarado (0117)', to_regprocedure('public.contact_real_name(text)') is not null),
  (109, 'Marcar conversa como não lida (0118)', to_regprocedure('public.mark_private_chat_unread(uuid)') is not null),
  (110, 'Finalizar e transferir atendimento no privado (0119)', to_regprocedure('public.finish_private_chat(uuid)') is not null),
  (111, 'Avisos das conversas privadas (0120)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'app_settings' and column_name = 'private_alert_mine')),
  (112, 'Setor do número de WhatsApp (0121)', to_regprocedure('public.set_instance_sector(uuid,uuid)') is not null),
  (113, 'Grupos no setor do número (0122)', exists (select 1 from pg_proc where proname = 'groups_default_sector' and prosrc like '%whatsapp_instances%')),
  (114, 'Troca de senha no primeiro acesso (0123)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'must_change_password')),
  (115, 'Conversas aguardando para todos (0124)', exists (select 1 from pg_proc where proname = 'private_instance_ok' and (prosrc not like '%sector%' or prosrc like '%in_general_sector%'))),
  (116, 'Conversa assinada pelo WhatsApp fica com o usuário (0125)', exists (select 1 from pg_trigger where tgname = 'private_messages_signer_owner')),
  (117, 'Assinatura sem diferenciar acentos (0126)', to_regprocedure('public.private_name_key(text)') is not null),
  (118, 'Assinatura em qualquer formato (0127)', to_regprocedure('public.private_signature(text)') is not null),
  (119, 'Assinatura para todos os usuários (0128)', to_regprocedure('public.private_signer_names(uuid)') is not null),
  (120, 'Setor padrão vê tudo (0129)', to_regprocedure('public.private_sees_team()') is not null),
  (121, 'Dashboard do privado (0130)', to_regprocedure('public.private_dashboard(timestamptz,timestamptz,uuid,boolean)') is not null),
  (122, 'Dashboard mais rápido (0131)', to_regprocedure('public.ind_responses_calc(jsonb)') is not null),
  (123, 'Recalcular grupos em etapas (0132)', to_regprocedure('public.recalc_company_rebuild(uuid,uuid[])') is not null),
  (124, 'Outro número da empresa conta como empresa (0133)', coalesce(pg_get_functiondef('public.recalc_company_reclassify(uuid)'::regprocedure) like '%0133%', false)),
  (125, 'Privado por setor de novo (0134)', exists (select 1 from pg_proc where proname = 'private_instance_ok' and prosrc like '%in_general_sector%')),
  (126, 'Acompanhamento da plataforma (0135)', to_regprocedure('public.platform_monitor()') is not null),
  (127, 'Anexar arquivos nos grupos (0136)', exists (select 1 from pg_proc where proname = 'send_group_message' and prosrc like '%O arquivo passa de 50 MB%')),
  (128, 'Contato compartilhado clicável (0137)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'messages' and column_name = 'contact_cards')),
  (129, 'Mensagem apagada sem o texto (0138)', to_regprocedure('public.messages_deleted_scrub()') is not null),
  (130, 'Grupo de alertas fora do expediente (0139)', to_regprocedure('public.after_hours_sla_candidates(uuid)') is not null),
  (131, 'Minutos para avisar fora do expediente (0140)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'after_hours_alert_minutes')),
  (132, 'Aviso fora do expediente também das pendências da noite (0141)', coalesce(pg_get_functiondef('public.after_hours_sla_candidates(uuid)'::regprocedure) like '%2 days%', false)),
  (133, 'Um só aviso por grupo fora do expediente (0142)', coalesce(pg_get_functiondef('public.after_hours_sla_candidates(uuid)'::regprocedure) like '%group_jid%', false)),
  (134, 'Liga/desliga do aviso fora do expediente (0143)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'after_hours_alert_enabled')),
  (135, 'Automação de atendimento: acuse, alerta, aviso e cobrança (0144)', to_regclass('public.automation_rules') is not null
      and to_regprocedure('public.resolve_automation_pending(uuid)') is not null),
  (136, 'Chave geral da automação de atendimento (0145)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'automation_enabled')),
  (137, 'Excluir regra encerra a demanda aberta (0146)', to_regprocedure('public.automation_rule_deleted()') is not null),
  (138, 'Mencionar pessoas nas respostas do grupo (0147)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'outgoing_messages' and column_name = 'mentions')),
  (139, 'Índice dos alertas em aberto por grupo (0148)', exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'alerts_group_open_idx')),
  (140, 'Mensagem de encerramento: regras e respostas (0149)', to_regclass('public.closing_flows') is not null and to_regclass('public.closing_surveys') is not null),
  (141, 'Disparos em massa (0150)', to_regclass('public.broadcast_campaigns') is not null and to_regprocedure('public.can_use_broadcasts()') is not null),
  (142, 'Disparos: mídia, variações, públicos salvos, janela, reenvio e opt-out (0151)', to_regclass('public.broadcast_optouts') is not null and to_regclass('public.broadcast_audiences') is not null
      and to_regprocedure('public.broadcast_retry_failed(uuid)') is not null),
  (143, 'Disparos: recorrência, relatório e inatividade (0152)', to_regprocedure('public.broadcast_spawn_due()') is not null and to_regprocedure('public.broadcast_report(uuid)') is not null),
  (144, 'Disparos: gatilhos de etiqueta e aniversário (0153)', to_regclass('public.broadcast_triggers') is not null and to_regprocedure('public.broadcast_triggers_run()') is not null
      and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contacts' and column_name = 'birthday')),
  (145, 'Gatilhos de disparo: arquivo, variações e janela (0154)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'broadcast_triggers' and column_name = 'media_path')),
  (146, 'Log de atividades ignora o aviso de presença (0155)', 'last_seen_at' = any(public.activity_noise())),
  (147, 'Monitoramento do grupo só para administradores (0156)', exists (select 1 from pg_trigger where tgname = 'groups_monitoring_guard' and not tgisinternal)),
  (148, 'Grupo sem monitoramento guarda as mensagens (0157)', exists (select 1 from pg_proc where proname = 'ingest_message' and pronamespace = 'public'::regnamespace and prosrc like '%untracked%')),
  (149, 'Automação: cobranças em etapas e responsável do setor (0158)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sectors' and column_name = 'responsible_member_ids')
      and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'automation_rules' and column_name = 'escalation_steps')),
  (150, 'Automação: espera antes do acuse (0159)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'automation_rules' and column_name = 'ack_delay_sec')),
  (151, 'Figurinhas: biblioteca da empresa e envio pelo painel (0160)', to_regclass('public.stickers') is not null
      and exists (select 1 from pg_proc where proname = 'send_group_message' and pronamespace = 'public'::regnamespace and prosrc like '%''sticker''%')),
  (152, 'Recuperar mensagens antigas de um grupo, experimental (0161)', to_regclass('public.history_requests') is not null and to_regprocedure('public.request_history_recovery(uuid,integer)') is not null
      and to_regprocedure('public.request_history_recovery_all(integer,boolean)') is not null),
  (153, 'Administradores como responsáveis de todos os grupos (0162)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'app_settings' and column_name = 'admins_responsible_all')
      and to_regprocedure('public.admin_team_member_ids()') is not null),
  (154, 'Administradores como responsáveis: chave desligada por padrão (0163)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'app_settings' and column_name = 'admins_responsible_all' and column_default = 'false')),
  (155, 'Liberar conversa privada e histórico do atendimento (0164)', to_regclass('public.private_chat_events') is not null
      and to_regprocedure('public.release_private_chat(uuid,text)') is not null),
  (156, 'Diagnóstico de recebimento do grupo e mensagens não abertas (0165)', to_regprocedure('public.group_receive_diagnosis(uuid)') is not null
      and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'groups' and column_name = 'undecrypted_count')),
  (157, 'Cópias do mesmo grupo sincronizadas entre os números (0166)', to_regprocedure('public.sync_group_copies(uuid,integer)') is not null
      and to_regprocedure('public.sync_all_group_copies(integer)') is not null),
  (158, 'Pendência da conversa por regras: empresa ou cliente (0167)', to_regprocedure('public.dismiss_group_followup(uuid)') is not null
      and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'groups' and column_name = 'followup_status')),
  (159, 'Agenda: compromisso particular ou profissional, obrigatório (0168)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'agenda_events' and column_name = 'nature')
      and (to_regprocedure('public.save_agenda_event(uuid,text,text,timestamptz,boolean,uuid[],integer[],uuid,jsonb,text,text)') is not null
           or to_regprocedure('public.save_agenda_event(uuid,text,text,timestamptz,boolean,uuid[],integer[],uuid,jsonb,text,text,timestamptz)') is not null)),
  (160, 'Agenda: compromisso particular aparece só como Ocupado para os outros (0169)', to_regprocedure('public.agenda_busy(timestamptz,timestamptz,uuid[])') is not null),
  (161, 'Agenda: alerta em tela na hora do lembrete (0170)', to_regprocedure('public.my_agenda_reminders()') is not null),
  (162, 'Agenda: aviso em tela ao ser incluído em um compromisso (0171)', exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'agenda_event_people')),
  (163, 'Agenda: hora de término do compromisso (0172)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'agenda_events' and column_name = 'ends_at')
      and to_regprocedure('public.save_agenda_event(uuid,text,text,timestamptz,boolean,uuid[],integer[],uuid,jsonb,text,text,timestamptz)') is not null),
  (164, 'SLA do grupo só para administradores (0173)', coalesce(pg_get_functiondef('public.guard_group_monitoring()'::regprocedure) like '%SLA dos grupos%', false)),
  (165, 'Acompanhamento liberado para os administradores da empresa (0174)', coalesce(pg_get_functiondef('public.platform_monitor()'::regprocedure) like '%veem o acompanhamento%', false)),
  (166, 'Agenda: compromisso de vários dias, término em outro dia (0175)', coalesce(pg_get_functiondef('public.save_agenda_event(uuid,text,text,timestamptz,boolean,uuid[],integer[],uuid,jsonb,text,text,timestamptz)'::regprocedure) like '%até 31 dias%', false)),
  (167, 'Agenda: só quem criou o compromisso pode excluí-lo (0176)', to_regprocedure('public.can_delete_agenda_event(uuid)') is not null),
  (168, 'Pesquisa de mensagens nos grupos e conversas privadas (0177)', to_regprocedure('public.search_group_messages(text,uuid,integer)') is not null and to_regprocedure('public.search_private_messages(text,uuid,integer)') is not null),
  (169, 'Recuperar mensagens das conversas privadas, só administrador geral (0178)', to_regclass('public.private_history_requests') is not null and to_regprocedure('public.request_private_history_recovery(uuid,integer)') is not null),
  (170, 'Conversas privadas unidas por telefone (0179)', to_regprocedure('public.private_phone_key(text)') is not null and to_regprocedure('public.merge_duplicate_private_chats()') is not null),
  (171, 'Acompanhamento: últimas atividades de um usuário (0180)', to_regprocedure('public.user_recent_activity(text,integer)') is not null),
  (172, 'Excluir conversa privada, só administrador geral (0181)', to_regprocedure('public.delete_private_chat(uuid)') is not null),
  (173, 'Enviar contato pela conversa (0182)', to_regprocedure('public.send_group_contact(uuid,text,text,uuid)') is not null and to_regprocedure('public.send_private_contact(uuid,text,text)') is not null),
  (174, 'Painel de conversas privadas (0183)', to_regprocedure('public.private_panel()') is not null),
  (175, 'Painel de privadas: só o que chegou hoje conta como pendente (0184)', coalesce(pg_get_functiondef('public.private_panel()'::regprocedure) like '%desconsidera mensagens anteriores%', false)),
  (176, 'Conversas privadas: mensagem que não pede resposta fora das pendências (0185)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'private_messages' and column_name = 'opens_pending')),
  (177, 'Transferir a conversa privada mantém o histórico e une com a do outro setor (0186)', coalesce(pg_get_functiondef('public.assign_private_chat(uuid,uuid,text)'::regprocedure) like '%passou para o número%', false)),
  (178, 'Ignorar mensagens anteriores a uma data nas pendências (0187)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'app_settings' and column_name = 'pending_ignore_before') and to_regprocedure('public.apply_pending_cutoff(uuid)') is not null),
  (179, 'Painel de privadas: do último cliente que escreveu para o primeiro (0188)', coalesce(pg_get_functiondef('public.private_panel()'::regprocedure) like '%last_client_message_at%', false)),
  (180, 'Situação das notificações dos usuários, só administrador geral (0189)', to_regprocedure('public.platform_notification_status()') is not null),
  (181, 'Contato enviado pela conversa privada sem assinatura, chega com o telefone (0190)', coalesce(pg_get_functiondef('public.private_outgoing_sign()'::regprocedure) like '%''contact''%', false)),
  (182, 'Recuperar mensagens de todas as conversas privadas (0191)', to_regprocedure('public.request_private_history_recovery_all(integer,boolean)') is not null),
  (183, 'Acesso às telas por usuário (0192)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'screen_access')),
  (184, 'Acompanhamento liberado para quem recebeu a tela (0193)', to_regprocedure('public.has_screen_access(text)') is not null),
  (185, 'Alerta em tela de mensagem privada não entregue (0194)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'alerts' and column_name = 'user_ids')),
  (186, 'Histórico de desconexões dos números (0195)', to_regclass('public.whatsapp_connection_log') is not null),
  (187, 'Nova conversa reaproveita a conversa que a pessoa já tem (0196)', coalesce(pg_get_functiondef('public.start_private_chat(text,text,text)'::regprocedure) like '%0196%', false)),
  (188, 'Limpeza das conversas privadas vazias duplicadas (0197)', to_regprocedure('public.cleanup_empty_duplicate_private_chats()') is not null),
  (189, 'Mensagens por período no dashboard (0198)', to_regprocedure('public.messages_by_period(timestamptz,timestamptz,uuid,text,text,uuid)') is not null),
  (190, 'Reenviar mensagem privada não entregue (0199)', to_regprocedure('public.resend_private_message(uuid,uuid)') is not null),
  (191, 'Reenviar mensagem privada sem tique (0200)', exists (select 1 from pg_proc where proname = 'resend_private_message' and pronamespace = 'public'::regnamespace and prosrc like '%coalesce(wa_status, 0) < 2%')),
  (192, 'Reenvio com o nome do responsável (0201)', exists (select 1 from pg_proc where proname = 'resend_private_message' and pronamespace = 'public'::regnamespace and prosrc like '%v_user%')),
  (193, 'Trava de mensagem privada repetida (0202)', exists (select 1 from pg_proc where proname = 'send_private_message' and pronamespace = 'public'::regnamespace and prosrc like '%p_allow_duplicate%')),
  (194, 'Medição do atraso no envio (0203)', to_regprocedure('public.private_send_timing_stats(integer)') is not null),
  (195, 'Registro das quedas do tempo real (0204)', to_regprocedure('public.realtime_client_log_stats(integer)') is not null),
  (196, 'Aviso das conversas privadas por Broadcast (0205)', to_regprocedure('public.private_broadcast()') is not null),
  (197, 'Pendência: motivo, versão das regras e aprendizado (0206)', to_regprocedure('public.followup_review(integer)') is not null),
  (198, 'Revisão e aprendizado do sem resposta (0207)', exists (select 1 from pg_proc where proname = 'mark_group_answered' and pronamespace = 'public'::regnamespace and prosrc like '%no_reply%')),
  (199, 'Marcar como respondida definitivo (0208)', exists (select 1 from pg_proc where proname = 'mark_group_answered' and pronamespace = 'public'::regnamespace and prosrc like '%sustentam o%')),
  (200, 'Correção do registro da revisão (0209)', exists (select 1 from pg_proc where proname = 'mark_group_answered' and pronamespace = 'public'::regnamespace and prosrc like '%v_company%')),
  (201, 'Análise da conversa por IA (0210)', to_regprocedure('public.conversation_ai_summary(integer)') is not null),
  (202, 'Registro das quedas sem tempo em branco (0212)', exists (select 1 from pg_proc where proname = 'log_realtime_event' and pronamespace = 'public'::regnamespace and prosrc like '%p_down_ms is null%')),
  (203, 'Envio no grupo como no privado: fase 2 (0211)', to_regprocedure('public.resend_group_message(uuid,uuid)') is not null),
  (204, 'Pesquisa de conversas privadas por nome ou telefone (0213)', to_regprocedure('public.search_private_chats(text,integer)') is not null),
  (205, 'Motivo das quedas do tempo real (0214)', to_regprocedure('public.realtime_client_log_details(integer)') is not null),
  (206, 'Aviso das telas por Broadcast (0215)', to_regprocedure('public.app_broadcast()') is not null),
  (207, 'Resumo diário dos grupos pendentes no WhatsApp (0216)', to_regprocedure('public.queue_pending_daily()') is not null),
  (208, 'Resumo diário para números escolhidos (0217)', to_regprocedure('public.normalize_whats_phone(text)') is not null),
  (209, 'Testar o resumo diário agora (0218)', to_regprocedure('public.send_pending_daily_test()') is not null),
  (210, 'Resumo diário: sem quantidade e sem grupo repetido (0219)', (select prosrc like '%distinct on (coalesce(g.jid%' from pg_proc where proname = 'pending_daily_body' and pronamespace = 'public'::regnamespace)),
  (211, 'Resumo diário: vários horários e grupos de destino (0220)', to_regprocedure('public.pending_daily_slot(text[],timestamp)') is not null),
  (212, 'Resumo diário: número de envio e só grupos internos (0221)', to_regprocedure('public.internal_group_ids(uuid)') is not null),
  (213, 'Resumo diário: todos os grupos como destino, com marca de interno (0222)', exists (select 1 from pg_proc where proname = 'pending_daily_group_options' and pronamespace = 'public'::regnamespace and pg_get_function_result(oid) like '%internal%')),
  (214, 'Resumo diário: cada grupo uma vez só (0223)', exists (select 1 from pg_proc where proname = 'pending_daily_group_options' and pronamespace = 'public'::regnamespace and pg_get_function_result(oid) like '%jid%')),
  (215, 'Resumo diário: lista de grupos mais rápida (0224)', exists (select 1 from pg_proc where proname = 'pending_daily_group_options' and pronamespace = 'public'::regnamespace and prosrc like '%internal_ids as materialized%')),
  (216, 'Entradas e saídas no grupo, na conversa (0225)', to_regclass('public.group_events') is not null),
  (217, 'Análise de documentos, por regras ou IA (0226)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'app_settings' and column_name = 'document_ai_mode')),
  (218, 'Excluir conexão: cascata passa pela trava dos grupos (0227)', (select prosrc like '%exclusão em cascata (0227)%' from pg_proc where proname = 'guard_group_write' and pronamespace = 'public'::regnamespace)),
  (219, 'Isolamento por empresa: correções da auditoria (0228)', to_regprocedure('public.worker_status_view()') is not null),
  (220, 'Resumo diário: grupos de qualquer número (0229)', exists (select 1 from pg_proc where proname = 'pending_daily_targets' and pronamespace = 'public'::regnamespace and prosrc like '%i.status = ''connected''%')),
  (221, 'Relatório de conversas privadas sem interação (0230)', to_regprocedure('public.private_idle_report(integer,integer)') is not null),
  (222, 'Mensagem do cliente apagada não deixa o grupo pendente (0231)', exists (select 1 from pg_trigger where tgname = 'messages_deleted_rebuild' and not tgisinternal)),
  (223, 'Conteúdo bruto das mensagens interativas (0232)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'private_messages' and column_name = 'raw_content')),
  (224, 'Permissão para marcar como respondida e não pendente (0233)', to_regprocedure('public.has_action_access(text)') is not null),
  (225, 'Importar contatos e filtro por número (0234)', to_regclass('public.contact_imports') is not null),
  (226, 'Importar contatos mais rápido (0235)', to_regclass('public.private_chats_company_phone_key_idx') is not null),
  (227, 'Encaminhar conversa para outro setor (0236)', to_regclass('public.group_handoffs') is not null),
  (228, 'Recado do encaminhamento na conversa do grupo (0237)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'group_events' and column_name = 'detail')),
  (229, 'Demanda de documento com confirmação (0238)', to_regprocedure('public.confirm_document_demand(uuid,text,timestamptz,text)') is not null),
  (230, 'Disparos liberados por pessoa (0239)', pg_get_functiondef('public.can_use_broadcasts()'::regprocedure) like '%has_screen_access%'),
  (231, 'Chatbot de atendimento, desligado por padrão (0240)', to_regclass('public.chatbot_sessions') is not null),
  (232, 'Chatbot: menu em enquete (0241)', to_regclass('public.chatbot_polls') is not null),
  (233, 'Testar o chatbot sem ativar (0242)', to_regclass('public.chatbot_tests') is not null),
  (234, 'Indicadores no catálogo: ' || (select count(*) from public.indicators), (select count(*) from public.indicators) >= 24)
      ) as t(ord, item, ok)
      where not coalesce(ok, false)
    $q$ into v_fail;
  exception when others then
    v_fail := null; -- banco antigo: aplica tudo (o que já existe é mantido)
  end;
  if v_fail is not null then
    insert into public.schema_migrations (version)
    select v from unnest(string_to_array('0002,0003,0004,0005,0006,0007,0008,0009,0010,0011,0012,0013,0014,0015,0016,0017,0018,0019,0020,0021,0022,0023,0024,0025,0026,0027,0028,0029,0030,0031,0032,0033,0034,0035,0036,0037,0038,0039,0040,0041,0042,0043,0044,0045,0046,0047,0048,0049,0050,0051,0052,0053,0054,0055,0056,0057,0058,0059,0060,0061,0062,0063,0064,0065,0066,0067,0068,0069,0070,0071,0072,0073,0074,0075,0076,0077,0078,0079,0080,0081,0082,0083,0084,0085,0086,0087,0088,0089,0090,0091,0092,0093,0094,0095,0096,0097,0098,0099,0100,0101,0102,0103,0104,0105,0106,0107,0108,0109,0110,0111,0112,0113,0114,0115,0116,0117,0118,0119,0120,0121,0122,0123,0124,0125,0126,0127,0128,0129,0130,0131,0132,0133,0134,0135,0136,0137,0138,0139,0140,0141,0142,0143,0144,0145,0146,0147,0148,0149,0150,0151,0152,0153,0154,0155,0156,0157,0158,0159,0160,0161,0162,0163,0164,0165,0166,0167,0168,0169,0170,0171,0172,0173,0174,0175,0176,0177,0178,0179,0180,0181,0182,0183,0184,0185,0186,0187,0188,0189,0190,0191,0192,0193,0194,0195,0196,0197,0198,0199,0200,0201,0202,0203,0204,0205,0206,0207,0208,0209,0210,0211,0212,0213,0214,0215,0216,0217,0218,0219,0220,0221,0222,0223,0224,0225,0226,0227,0228,0229,0230,0231,0232,0233,0234,0235,0236,0237,0238,0239,0240,0241,0242', ',')) v where v < v_fail
    on conflict do nothing;
  end if;
end $seed$;

-- >>>>>>>>>>>>>>>>>>>> 0109_contact_directory.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0109', $mig0109$
-- =====================================================================
-- Lista de contatos completa (Nova conversa no privado).
--
--  * Junta, numa lista só e sem repetir a mesma pessoa:
--    - os contatos da agenda do WhatsApp conectado (nome salvo e número);
--    - quem já tem conversa privada (inclusive números digitados no
--      sistema);
--    - as pessoas da equipe (com o WhatsApp cadastrado).
--  * A mesma pessoa vinda pelo número e pelo identificador do WhatsApp
--    (LID) aparece uma vez, com o nome salvo e o número. O número do LID
--    é descoberto pelo mapeamento guardado pelo WhatsApp conectado.
--  * Antes a lista mostrava só 50 contatos; agora mostra todos (com busca
--    por nome ou número).
-- =====================================================================

-- o telefone dos contatos que só vieram pelo LID (mapeamento do WhatsApp conectado)
create or replace function public.link_wa_contacts(p_instance_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.wa_contacts t
     set phone = public.lid_phone(p_instance_id, t.jid), updated_at = now()
   where t.instance_id = p_instance_id and t.phone is null and t.jid like '%@lid'
     and public.lid_phone(p_instance_id, t.jid) is not null;
  update public.wa_contacts t
     set phone = public.lid_phone(p_instance_id, t.lid), updated_at = now()
   where t.instance_id = p_instance_id and t.phone is null and t.lid like '%@lid'
     and public.lid_phone(p_instance_id, t.lid) is not null;
  -- telefone para a linha do LID
  update public.wa_contacts t
     set phone = s.phone, updated_at = now()
    from public.wa_contacts s
   where t.instance_id = p_instance_id and s.instance_id = p_instance_id
     and t.jid <> s.jid and t.phone is null and s.phone is not null
     and (t.jid = s.lid or (t.lid is not null and t.lid = s.lid));
  -- nome salvo para a outra linha da mesma pessoa (pelo LID ou pelo número, com ou sem o 9)
  update public.wa_contacts t
     set name = s.name, updated_at = now()
    from public.wa_contacts s
   where t.instance_id = p_instance_id and s.instance_id = p_instance_id
     and t.jid <> s.jid and t.name is null and s.name is not null
     and ((t.phone is not null and public.phone_key(t.phone) = public.phone_key(s.phone))
          or (t.lid is not null and (t.lid = s.lid or t.lid = s.jid))
          or (s.lid is not null and s.lid = t.jid));
  -- conversas: nome salvo no lugar de nenhum nome, do nome do WhatsApp ou só do número
  update public.private_chats c
     set name = w.name
    from public.wa_contacts w
   where c.instance_id = p_instance_id and w.instance_id = p_instance_id
     and w.name is not null and c.name is distinct from w.name
     and (w.jid = c.jid or (c.phone is not null and public.phone_key(w.phone) = public.phone_key(c.phone)))
     and (c.name is null or c.name = w.notify or c.name ~ '^[0-9 +()-]+$');
  -- conversas sem número que agora têm (pelo contato)
  update public.private_chats c
     set phone = w.phone
    from public.wa_contacts w
   where c.instance_id = p_instance_id and w.instance_id = p_instance_id
     and c.phone is null and w.phone is not null and (w.jid = c.jid or w.lid = c.jid);
end;
$$;
revoke all on function public.link_wa_contacts(uuid) from public, anon, authenticated;
grant execute on function public.link_wa_contacts(uuid) to service_role;

do $$
declare
  v_id uuid;
begin
  for v_id in select id from public.whatsapp_instances loop
    perform public.link_wa_contacts(v_id);
  end loop;
end $$;

-- a lista: agenda do WhatsApp + conversas + equipe, uma linha por pessoa
create or replace function public.contact_directory(p_search text default null, p_limit int default 5000)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_term text := nullif(btrim(coalesce(p_search, '')), '');
  v_digits text := nullif(regexp_replace(coalesce(p_search, ''), '\D', '', 'g'), '');
  v_out jsonb;
begin
  if not public.can_use_private_chats() then
    return '[]'::jsonb;
  end if;
  with src as (
    -- agenda do WhatsApp (nome salvo = prioridade 1)
    select w.jid, w.phone, w.name, w.notify, 'agenda'::text as origem,
           case when w.name is not null then 1 else 4 end as prio
      from public.wa_contacts w
     where w.company_id = v_company
       and w.jid not like '%@g.us' and w.jid not like '%@broadcast' and w.jid not like '%@newsletter'
    union all
    -- conversas privadas (números digitados no sistema e quem escreveu no privado)
    select c.jid, c.phone, c.name, null, 'conversa', case when c.name is not null then 2 else 5 end
      from public.private_chats c
     where c.company_id = v_company
    union all
    -- pessoas da equipe com WhatsApp
    select t.phone || '@s.whatsapp.net', t.phone, t.name, null, 'equipe', 3
      from public.team_members t
     where t.company_id = v_company and t.active and t.phone is not null
  ), keyed as (
    select s.*, coalesce('p' || public.phone_key(s.phone), 'j' || s.jid) as k from src s
  ), merged as (
    select k,
           -- o nome mais confiável (agenda > conversa > equipe), senão o nome no WhatsApp
           (array_agg(name order by prio) filter (where name is not null))[1] as name,
           (array_agg(notify) filter (where notify is not null))[1] as notify,
           (array_agg(phone order by prio) filter (where phone is not null))[1] as phone,
           -- para abrir a conversa: a que já existe, senão pelo número, senão o identificador
           coalesce((array_agg(jid) filter (where origem = 'conversa'))[1],
                    (array_agg(jid) filter (where jid like '%@s.whatsapp.net'))[1],
                    (array_agg(jid))[1]) as jid,
           bool_or(origem = 'agenda' and name is not null) as na_agenda,
           bool_or(origem = 'conversa') as tem_conversa,
           bool_or(origem = 'equipe') as equipe
      from keyed group by k
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'jid', jid, 'phone', phone, 'name', name, 'notify', notify,
           'saved', na_agenda, 'chat', tem_conversa, 'team', equipe)
           order by (name is null and notify is null), lower(coalesce(name, notify, phone, jid))), '[]'::jsonb)
    into v_out
    from (
      select * from merged m
       where (v_term is null
              or m.name ilike '%' || v_term || '%' or m.notify ilike '%' || v_term || '%'
              or (v_digits is not null and length(v_digits) >= 3 and m.phone like '%' || v_digits || '%'))
       order by (m.name is null and m.notify is null), lower(coalesce(m.name, m.notify, m.phone, m.jid))
       limit greatest(1, least(coalesce(p_limit, 5000), 20000))
    ) x;
  return v_out;
end;
$$;
grant execute on function public.contact_directory(text, int) to authenticated;
$mig0109$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0110_thanks_reply_to_team.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0110', $mig0110$
-- =====================================================================
-- Agradecimento respondendo a uma mensagem da equipe não deixa pendência.
--
-- Ex.: a atendente manda um arquivo e o cliente responde (citando) com
-- "Obrigado @Cíntia". Mesmo que outra mensagem do cliente tenha vindo no
-- meio, a resposta à mensagem da equipe que só agradece/confirma encerra o
-- assunto (a mesma regra de "logo depois da equipe": volta a pedir
-- resposta se vier pergunta, pedido, problema ou "não"). O worker já faz
-- assim nas novas; aqui valem também as mensagens já gravadas, e os grupos
-- são recalculados (pendências só diminuem).
-- =====================================================================

do $$
declare
  v_n int;
  v_c uuid;
  v_r jsonb;
begin
  update public.messages m set opens_pending = false
    from public.groups g
    join public.app_settings s on s.company_id = g.company_id and s.ignore_acknowledgements
   where g.id = m.group_id
     and m.opens_pending and not m.from_team and m.message_type = 'text'
     and m.quoted_wa_id is not null
     and public.is_thanks_after_team(m.body)
     and exists (select 1 from public.messages q
                  where q.group_id = m.group_id and q.wa_message_id = m.quoted_wa_id and q.from_team);
  get diagnostics v_n = row_count;
  raise notice '% agradecimento(s) respondendo a equipe deixaram de abrir pendência', v_n;
  if v_n > 0 then
    for v_c in select id from public.companies loop
      v_r := public.recalc_company_groups(v_c);
    end loop;
  end if;
end $$;
$mig0110$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0111_reaction_answers.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0111', $mig0111$
-- =====================================================================
-- Reação da equipe conta como resposta.
--
-- Quando a equipe (o número conectado ou alguém cadastrado em Pessoas)
-- reage a uma mensagem do cliente (👍 🙏 😂 ...), o grupo deixa de
-- aguardar resposta, desde que não haja mensagem do cliente depois da que
-- recebeu a reação. Os alertas de "sem resposta" do grupo são resolvidos.
-- Liga/desliga em Configurações › WhatsApp › Respostas e mensagens
-- (começa ligado). Os grupos que já estão aguardando e têm essa reação
-- também são acertados.
-- =====================================================================

alter table public.app_settings add column if not exists reaction_answers boolean not null default true;

-- o worker chama ao gravar a reação da equipe (p_message: a mensagem que recebeu a reação)
create or replace function public.answer_by_reaction(p_message uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  m public.messages%rowtype;
  g public.groups%rowtype;
begin
  select * into m from public.messages where id = p_message;
  if m.id is null or m.from_team then
    return false;
  end if;
  select * into g from public.groups where id = m.group_id;
  if g.id is null or g.pending_since is null
     or not coalesce((select reaction_answers from public.app_settings where company_id = g.company_id), true) then
    return false;
  end if;
  -- o cliente escreveu de novo depois da mensagem que recebeu a reação: ainda aguarda
  if exists (select 1 from public.messages x
              where x.group_id = m.group_id and not x.from_team and x.opens_pending and not x.ignored_as_last
                and x.sent_at > m.sent_at) then
    return false;
  end if;
  update public.groups set pending_since = null, pending_message_id = null, pending_count = 0 where id = g.id;
  update public.alerts set status = 'resolved', resolved_at = now()
   where group_id = g.id and type = 'no_response' and status <> 'resolved';
  return true;
end;
$$;
revoke all on function public.answer_by_reaction(uuid) from public, anon, authenticated;
grant execute on function public.answer_by_reaction(uuid) to service_role;

-- os grupos que já aguardam e têm reação da equipe na última mensagem do cliente
do $$
declare
  r record;
  v_n int := 0;
begin
  for r in
    select distinct on (m.group_id) m.id
      from public.message_reactions x
      join public.messages m on m.id = x.message_id and not m.from_team
      join public.groups g on g.id = m.group_id and g.pending_since is not null
     where x.from_team and m.sent_at >= g.pending_since
     order by m.group_id, m.sent_at desc
  loop
    if public.answer_by_reaction(r.id) then
      v_n := v_n + 1;
    end if;
  end loop;
  raise notice '% grupo(s) respondidos por reação da equipe', v_n;
end $$;
$mig0111$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0112_contacts.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0112', $mig0112$
-- =====================================================================
-- Contatos: a agenda do WhatsApp conectado e os contatos do sistema numa
-- tela só (menu Contatos).
--
--  * contacts: contatos cadastrados no sistema (nome, telefone, e-mail,
--    empresa, observações e etiquetas). Um por telefone na empresa.
--  * Editar um contato da agenda do WhatsApp cria o cadastro dele no
--    sistema: o nome do sistema passa a valer no painel (a agenda do
--    celular não muda).
--  * O nome do contato vale também nas conversas privadas com o mesmo
--    número (as que já existem e as que começarem depois), e as etiquetas
--    ficam iguais nas duas.
--  * contact_directory() passa a trazer os contatos do sistema, com o
--    e-mail, a empresa, as observações, as etiquetas e a conversa.
--  * Mesmo acesso das conversas privadas. O pedido do titular (LGPD)
--    também apaga e exporta o cadastro.
-- =====================================================================

create table if not exists public.contacts (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references public.companies(id) on delete cascade,
  name         text not null,
  phone        text,
  email        text,
  organization text,
  notes        text,
  tags         uuid[] not null default '{}',
  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create unique index if not exists contacts_company_phone_key on public.contacts (company_id, public.phone_key(phone)) where phone is not null;
create index if not exists contacts_company_name_idx on public.contacts (company_id, lower(name));
alter table public.contacts enable row level security;
drop policy if exists contacts_read on public.contacts;
create policy contacts_read on public.contacts for select
  using ((select public.can_use_private_chats()) and company_id = (select public.current_company_id()));
revoke all on public.contacts from anon;
grant select on public.contacts to authenticated;
grant select, insert, update, delete on public.contacts to service_role;

-- ------------------------------------------------ salvar (novo ou edição)
create or replace function public.save_contact(
  p_id uuid, p_name text, p_phone text, p_email text default null, p_organization text default null,
  p_notes text default null, p_tags uuid[] default '{}')
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_phone text := public.br_phone(p_phone);
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_tags uuid[] := public.clean_customer_tags(coalesce(p_tags, '{}'));
  v_old text;
  v_id uuid;
begin
  if not public.can_use_private_chats() then
    raise exception 'Os contatos não estão liberados para você nesta empresa.' using errcode = '42501';
  end if;
  if v_name is null then
    raise exception 'Informe o nome do contato.';
  end if;
  if v_phone is not null and (length(v_phone) < 12 or length(v_phone) > 15) then
    raise exception 'Informe o número com DDD (e o código do país, se não for do Brasil).';
  end if;
  if v_phone is null and v_email is null then
    raise exception 'Informe o telefone ou o e-mail do contato.';
  end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'E-mail inválido.';
  end if;

  if p_id is not null then
    select phone into v_old from public.contacts where id = p_id and company_id = v_company;
    if not found then
      raise exception 'Contato não encontrado.';
    end if;
    v_id := p_id;
  elsif v_phone is not null then
    -- o mesmo número já cadastrado: atualiza o cadastro (com ou sem o 9 do celular)
    select id, phone into v_id, v_old from public.contacts
     where company_id = v_company and public.phone_key(phone) = public.phone_key(v_phone);
  end if;
  if v_phone is not null and exists (
       select 1 from public.contacts where company_id = v_company and id is distinct from v_id
          and public.phone_key(phone) = public.phone_key(v_phone)) then
    raise exception 'Já existe outro contato com este número.';
  end if;

  if v_id is null then
    insert into public.contacts (company_id, name, phone, email, organization, notes, tags, created_by)
    values (v_company, left(v_name, 120), v_phone, left(v_email, 200), left(nullif(btrim(coalesce(p_organization, '')), ''), 120),
            left(nullif(btrim(coalesce(p_notes, '')), ''), 2000), v_tags, auth.uid())
    returning id into v_id;
  else
    update public.contacts
       set name = left(v_name, 120), phone = v_phone, email = left(v_email, 200),
           organization = left(nullif(btrim(coalesce(p_organization, '')), ''), 120),
           notes = left(nullif(btrim(coalesce(p_notes, '')), ''), 2000), tags = v_tags, updated_at = now()
     where id = v_id;
  end if;

  -- conversas com o mesmo número: o nome e as etiquetas do contato
  if v_phone is not null then
    update public.private_chats c
       set name = left(v_name, 120), tags = v_tags
     where c.company_id = v_company and public.phone_key(c.phone) = public.phone_key(v_phone)
       and (c.name is distinct from left(v_name, 120) or c.tags is distinct from v_tags);
  end if;
  return v_id;
end;
$$;
revoke all on function public.save_contact(uuid, text, text, text, text, text, uuid[]) from public, anon;
grant execute on function public.save_contact(uuid, text, text, text, text, text, uuid[]) to authenticated;

create or replace function public.delete_contact(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_use_private_chats() then
    raise exception 'Os contatos não estão liberados para você nesta empresa.' using errcode = '42501';
  end if;
  delete from public.contacts where id = p_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Contato não encontrado.';
  end if;
end;
$$;
revoke all on function public.delete_contact(uuid) from public, anon;
grant execute on function public.delete_contact(uuid) to authenticated;

-- conversa com um número cadastrado: fica com o nome do contato (o WhatsApp não troca a cada
-- mensagem); a conversa nova já entra com as etiquetas dele
create or replace function public.private_chats_contact_name()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  k public.contacts%rowtype;
begin
  if new.phone is null then
    return new;
  end if;
  select * into k from public.contacts
   where company_id = new.company_id and public.phone_key(phone) = public.phone_key(new.phone);
  if k.id is not null then
    new.name := k.name;
    if tg_op = 'INSERT' then
      new.tags := k.tags;
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists private_chats_contact_name on public.private_chats;
create trigger private_chats_contact_name before insert or update of name, phone on public.private_chats
  for each row execute function public.private_chats_contact_name();

-- etiqueta excluída: sai dos grupos, das conversas e dos contatos
create or replace function public.customer_tags_cleanup()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform set_config('app.system_notice', 'on', true);
  update public.groups set tags = array_remove(tags, old.id) where company_id = old.company_id and old.id = any(tags);
  perform set_config('app.system_notice', 'off', true);
  update public.private_chats set tags = array_remove(tags, old.id) where company_id = old.company_id and old.id = any(tags);
  update public.contacts set tags = array_remove(tags, old.id) where company_id = old.company_id and old.id = any(tags);
  return old;
end;
$$;

-- ------------------------------------------------ a lista: sistema + agenda do WhatsApp + conversas + equipe
create or replace function public.contact_directory(p_search text default null, p_limit int default 5000)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_term text := nullif(btrim(coalesce(p_search, '')), '');
  v_digits text := nullif(regexp_replace(coalesce(p_search, ''), '\D', '', 'g'), '');
  v_out jsonb;
begin
  if not public.can_use_private_chats() then
    return '[]'::jsonb;
  end if;
  with src as (
    -- cadastrados no sistema (o nome do sistema vale primeiro)
    select coalesce(k.phone || '@s.whatsapp.net', 'contact:' || k.id) as jid, k.phone, k.name, null::text as notify,
           'sistema'::text as origem, 0 as prio, k.id as contact_id, null::uuid as chat_id,
           k.email, k.organization, k.notes, k.tags
      from public.contacts k
     where k.company_id = v_company
    union all
    -- agenda do WhatsApp (nome salvo = prioridade 1)
    select w.jid, w.phone, w.name, w.notify, 'agenda', case when w.name is not null then 1 else 4 end,
           null, null, null, null, null, null
      from public.wa_contacts w
     where w.company_id = v_company
       and w.jid not like '%@g.us' and w.jid not like '%@broadcast' and w.jid not like '%@newsletter'
    union all
    -- conversas privadas (números digitados no sistema e quem escreveu no privado)
    select c.jid, c.phone, c.name, null, 'conversa', case when c.name is not null then 2 else 5 end,
           null, c.id, null, null, null, c.tags
      from public.private_chats c
     where c.company_id = v_company
    union all
    -- pessoas da equipe com WhatsApp
    select t.phone || '@s.whatsapp.net', t.phone, t.name, null, 'equipe', 3, null, null, null, null, null, null
      from public.team_members t
     where t.company_id = v_company and t.active and t.phone is not null
  ), keyed as (
    select s.*, coalesce('p' || public.phone_key(s.phone), 'j' || s.jid) as k from src s
  ), merged as (
    select k,
           (array_agg(name order by prio) filter (where name is not null))[1] as name,
           (array_agg(notify) filter (where notify is not null))[1] as notify,
           (array_agg(phone order by prio) filter (where phone is not null))[1] as phone,
           -- para abrir a conversa: a que já existe, senão pelo número, senão o identificador
           coalesce((array_agg(jid) filter (where origem = 'conversa'))[1],
                    (array_agg(jid) filter (where jid like '%@s.whatsapp.net'))[1],
                    (array_agg(jid))[1]) as jid,
           (array_agg(contact_id) filter (where contact_id is not null))[1] as contact_id,
           (array_agg(chat_id) filter (where chat_id is not null))[1] as chat_id,
           (array_agg(email) filter (where email is not null))[1] as email,
           (array_agg(organization) filter (where organization is not null))[1] as organization,
           (array_agg(notes) filter (where notes is not null))[1] as notes,
           -- etiquetas: as do cadastro; sem cadastro, as da conversa
           coalesce((array_agg(to_jsonb(tags) order by prio) filter (where tags is not null and tags <> '{}'))[1], '[]'::jsonb) as tags,
           bool_or(origem = 'agenda' and name is not null) as na_agenda,
           bool_or(origem = 'conversa') as tem_conversa,
           bool_or(origem = 'equipe') as equipe
      from keyed group by k
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'jid', jid, 'phone', phone, 'name', name, 'notify', notify,
           'saved', na_agenda, 'chat', tem_conversa, 'team', equipe,
           'id', contact_id, 'chat_id', chat_id, 'email', email, 'organization', organization, 'notes', notes,
           'tags', tags)
           order by (name is null and notify is null), lower(coalesce(name, notify, phone, jid))), '[]'::jsonb)
    into v_out
    from (
      select * from merged m
       where (v_term is null
              or m.name ilike '%' || v_term || '%' or m.notify ilike '%' || v_term || '%'
              or m.email ilike '%' || v_term || '%' or m.organization ilike '%' || v_term || '%'
              or (v_digits is not null and length(v_digits) >= 3 and m.phone like '%' || v_digits || '%'))
       order by (m.name is null and m.notify is null), lower(coalesce(m.name, m.notify, m.phone, m.jid))
       limit greatest(1, least(coalesce(p_limit, 5000), 20000))
    ) x;
  return v_out;
end;
$$;
grant execute on function public.contact_directory(text, int) to authenticated;

-- ------------------------------------------------ LGPD: o cadastro no sistema entra no pedido do titular
create or replace function public.lgpd_person_export(p_phone text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_digits text := public.lgpd_check_admin(p_phone);
  v_jids text[] := public.lgpd_person_jids(v_digits);
  v_key text := public.phone_key(v_digits);
  v_company uuid := public.current_company_id();
  v_res jsonb;
begin
  select jsonb_build_object(
    'gerado_em', now(),
    'empresa', (select name from public.companies where id = v_company),
    'telefone', v_digits,
    'identificadores', to_jsonb(v_jids),
    'participacao_em_grupos', coalesce((select jsonb_agg(jsonb_build_object(
        'grupo', g.name, 'nome', gp.name, 'telefone', gp.phone, 'papel', gp.role, 'entrou_em', gp.joined_at, 'saiu_em', gp.left_at))
        from public.group_participants gp join public.groups g on g.id = gp.group_id
       where gp.company_id = v_company and gp.jid = any(v_jids)), '[]'),
    'contato_no_whatsapp', coalesce((select jsonb_agg(jsonb_build_object('nome_salvo', w.name, 'nome_whatsapp', w.notify, 'telefone', w.phone))
        from public.wa_contacts w where w.company_id = v_company and w.jid = any(v_jids)), '[]'),
    'mensagens_em_grupos', coalesce((select jsonb_agg(jsonb_build_object(
        'grupo', g.name, 'enviada_em', m.sent_at, 'nome', m.sender_name, 'tipo', m.message_type, 'texto', m.body) order by m.sent_at)
        from public.messages m join public.groups g on g.id = m.group_id
       where g.company_id = v_company and m.anonymized_at is null and not m.from_me
         and (m.sender_jid = any(v_jids) or public.phone_key(m.sender_phone) = v_key)), '[]'),
    'conversas_privadas', coalesce((select jsonb_agg(jsonb_build_object(
        'nome', c.name, 'telefone', c.phone,
        'mensagens', coalesce((select jsonb_agg(jsonb_build_object(
            'enviada_em', pm.sent_at, 'de', case when pm.from_me then 'empresa' else 'titular' end,
            'tipo', pm.message_type, 'texto', pm.body) order by pm.sent_at)
          from public.private_messages pm where pm.chat_id = c.id and pm.anonymized_at is null), '[]')))
        from public.private_chats c where c.company_id = v_company and c.jid = any(v_jids)), '[]'),
    'reacoes', coalesce((select jsonb_agg(jsonb_build_object('emoji', r.emoji, 'em', r.reacted_at))
        from public.message_reactions r where r.company_id = v_company and r.reactor_jid = any(v_jids)), '[]'),
    'cadastro_no_sistema', coalesce((select jsonb_agg(jsonb_build_object(
        'nome', k.name, 'telefone', k.phone, 'email', k.email, 'empresa', k.organization, 'observacoes', k.notes))
        from public.contacts k where k.company_id = v_company and public.phone_key(k.phone) = v_key), '[]')
  ) into v_res;
  perform public.lgpd_log('exportou', v_digits, jsonb_build_object(
    'mensagens', jsonb_array_length(v_res->'mensagens_em_grupos'), 'conversas', jsonb_array_length(v_res->'conversas_privadas')));
  return v_res;
end;
$$;
revoke all on function public.lgpd_person_export(text) from public, anon;
grant execute on function public.lgpd_person_export(text) to authenticated;

create or replace function public.lgpd_person_erase(p_phone text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_digits text := public.lgpd_check_admin(p_phone);
  v_jids text[] := public.lgpd_person_jids(v_digits);
  v_key text := public.phone_key(v_digits);
  v_company uuid := public.current_company_id();
  v_paths text[] := '{}';
  v_part text[];
  v_msgs int := 0;
  v_chats int := 0;
  v_other int;
  v_res jsonb;
begin
  if exists (select 1 from public.team_members t where t.company_id = v_company and public.phone_key(t.phone) = v_key) then
    raise exception 'Este telefone é de um atendente: remova-o da equipe antes (Configurações › Atendentes).';
  end if;
  perform set_config('app.activity_skip', 'on', true);

  -- mensagens dela nos grupos: sai o conteúdo e quem mandou
  with alvo as (
    select m.id, m.media_path as old_path from public.messages m join public.groups g on g.id = m.group_id
     where g.company_id = v_company and not m.from_me
       and (m.sender_jid = any(v_jids) or public.phone_key(m.sender_phone) = v_key)
  ), u as (
    update public.messages m
       set body = null, original_body = null, sender_name = null, sender_phone = null, sender_jid = null,
           quoted_body = null, quoted_sender_jid = null,
           media_path = null, media_status = case when m.media_path is not null then 'expired' else m.media_status end,
           anonymized_at = now()
      from alvo
     where m.id = alvo.id
    returning alvo.old_path
  )
  select count(*), coalesce(array_agg(old_path) filter (where old_path is not null), '{}') into v_msgs, v_part from u;
  v_paths := v_paths || v_part;
  -- citações dela em respostas de outros
  update public.messages m set quoted_body = null, quoted_sender_jid = null
    from public.groups g where g.id = m.group_id and g.company_id = v_company and m.quoted_sender_jid = any(v_jids);

  -- conversas privadas (com as mensagens, reações e envios)
  select coalesce(array_agg(pm.media_path) filter (where pm.media_path is not null), '{}') into v_part
    from public.private_messages pm join public.private_chats c on c.id = pm.chat_id
   where c.company_id = v_company and c.jid = any(v_jids);
  v_paths := v_paths || v_part;
  delete from public.private_chats c where c.company_id = v_company and c.jid = any(v_jids);
  get diagnostics v_chats = row_count;

  delete from public.message_reactions r where r.company_id = v_company and r.reactor_jid = any(v_jids);
  delete from public.message_receipts r where r.company_id = v_company and r.user_jid = any(v_jids);
  delete from public.wa_contacts w where w.company_id = v_company and w.jid = any(v_jids);
  delete from public.contacts k where k.company_id = v_company and public.phone_key(k.phone) = v_key;
  select coalesce(array_agg(a.path) filter (where a.path is not null), '{}') into v_part
    from public.contact_avatars a where a.company_id = v_company and a.jid = any(v_jids);
  v_paths := v_paths || v_part;
  delete from public.contact_avatars a where a.company_id = v_company and a.jid = any(v_jids);
  -- membros: sai nome e telefone (a pessoa segue no grupo do WhatsApp; o worker volta a listá-la se
  -- continuar lá)
  delete from public.group_participants gp where gp.company_id = v_company and gp.jid = any(v_jids);
  get diagnostics v_other = row_count;

  perform set_config('app.activity_skip', 'off', true);
  v_res := jsonb_build_object('mensagens_grupos', v_msgs, 'conversas_privadas', v_chats, 'participacoes', v_other,
                              'arquivos', to_jsonb(v_paths));
  perform public.lgpd_log('apagou', v_digits, v_res - 'arquivos');
  return v_res;
end;
$$;
revoke all on function public.lgpd_person_erase(text) from public, anon;
grant execute on function public.lgpd_person_erase(text) to authenticated;
$mig0112$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0113_contacts_photos.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0113', $mig0113$
-- =====================================================================
-- Contatos com nome e foto.
--
--  * Foto: a lista de contatos traz a foto de perfil do WhatsApp que o
--    worker guarda (agora também dos contatos da agenda e das conversas
--    privadas, não só dos membros dos grupos).
--  * Nome: quem não tem nome salvo na agenda nem no sistema aparece com o
--    nome que usa no WhatsApp; se esse nome não veio com o contato, vale
--    o nome visto nos grupos de que a pessoa participa.
-- =====================================================================

create or replace function public.contact_directory(p_search text default null, p_limit int default 5000)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_term text := nullif(btrim(coalesce(p_search, '')), '');
  v_digits text := nullif(regexp_replace(coalesce(p_search, ''), '\D', '', 'g'), '');
  v_out jsonb;
begin
  if not public.can_use_private_chats() then
    return '[]'::jsonb;
  end if;
  with src as (
    -- cadastrados no sistema (o nome do sistema vale primeiro)
    select coalesce(k.phone || '@s.whatsapp.net', 'contact:' || k.id) as jid, k.phone, k.name, null::text as notify,
           'sistema'::text as origem, 0 as prio, k.id as contact_id, null::uuid as chat_id,
           k.email, k.organization, k.notes, k.tags
      from public.contacts k
     where k.company_id = v_company
    union all
    -- agenda do WhatsApp (nome salvo = prioridade 1)
    select w.jid, w.phone, w.name, w.notify, 'agenda', case when w.name is not null then 1 else 4 end,
           null, null, null, null, null, null
      from public.wa_contacts w
     where w.company_id = v_company
       and w.jid not like '%@g.us' and w.jid not like '%@broadcast' and w.jid not like '%@newsletter'
    union all
    -- conversas privadas (números digitados no sistema e quem escreveu no privado)
    select c.jid, c.phone, c.name, null, 'conversa', case when c.name is not null then 2 else 5 end,
           null, c.id, null, null, null, c.tags
      from public.private_chats c
     where c.company_id = v_company
    union all
    -- pessoas da equipe com WhatsApp
    select t.phone || '@s.whatsapp.net', t.phone, t.name, null, 'equipe', 3, null, null, null, null, null, null
      from public.team_members t
     where t.company_id = v_company and t.active and t.phone is not null
    union all
    -- membros dos grupos: só completam o nome usado no WhatsApp (não entram sozinhos na lista)
    select gp.jid, gp.phone, null, nullif(btrim(gp.name), ''), 'membro', 6, null, null, null, null, null, null
      from public.group_participants gp
     where gp.company_id = v_company and nullif(btrim(gp.name), '') is not null
       and gp.name !~ '^[0-9 +()-]+$'
  ), keyed as (
    select s.*, coalesce('p' || public.phone_key(s.phone), 'j' || s.jid) as k,
           exists (select 1 from public.contact_avatars a
                    where a.company_id = v_company and a.jid = s.jid and a.path is not null) as has_photo
      from src s
  ), merged as (
    select k,
           (array_agg(name order by prio) filter (where name is not null))[1] as name,
           (array_agg(notify order by prio) filter (where notify is not null))[1] as notify,
           (array_agg(phone order by prio) filter (where phone is not null))[1] as phone,
           -- para abrir a conversa: a que já existe, senão pelo número, senão o identificador
           coalesce((array_agg(jid) filter (where origem = 'conversa'))[1],
                    (array_agg(jid) filter (where jid like '%@s.whatsapp.net'))[1],
                    (array_agg(jid) filter (where origem <> 'membro'))[1]) as jid,
           -- a foto de perfil guardada pelo worker (de qualquer identificador da pessoa)
           (array_agg(jid order by prio) filter (where has_photo))[1] as photo_jid,
           (array_agg(contact_id) filter (where contact_id is not null))[1] as contact_id,
           (array_agg(chat_id) filter (where chat_id is not null))[1] as chat_id,
           (array_agg(email) filter (where email is not null))[1] as email,
           (array_agg(organization) filter (where organization is not null))[1] as organization,
           (array_agg(notes) filter (where notes is not null))[1] as notes,
           -- etiquetas: as do cadastro; sem cadastro, as da conversa
           coalesce((array_agg(to_jsonb(tags) order by prio) filter (where tags is not null and tags <> '{}'))[1], '[]'::jsonb) as tags,
           bool_or(origem = 'agenda' and name is not null) as na_agenda,
           bool_or(origem = 'conversa') as tem_conversa,
           bool_or(origem = 'equipe') as equipe,
           bool_or(origem <> 'membro') as listed
      from keyed group by k
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'jid', jid, 'phone', phone, 'name', name, 'notify', notify,
           'saved', na_agenda, 'chat', tem_conversa, 'team', equipe,
           'id', contact_id, 'chat_id', chat_id, 'email', email, 'organization', organization, 'notes', notes,
           'tags', tags, 'photo', photo_jid)
           order by (name is null and notify is null), lower(coalesce(name, notify, phone, jid))), '[]'::jsonb)
    into v_out
    from (
      select * from merged m
       where m.listed and (v_term is null
              or m.name ilike '%' || v_term || '%' or m.notify ilike '%' || v_term || '%'
              or m.email ilike '%' || v_term || '%' or m.organization ilike '%' || v_term || '%'
              or (v_digits is not null and length(v_digits) >= 3 and m.phone like '%' || v_digits || '%'))
       order by (m.name is null and m.notify is null), lower(coalesce(m.name, m.notify, m.phone, m.jid))
       limit greatest(1, least(coalesce(p_limit, 5000), 20000))
    ) x;
  return v_out;
end;
$$;
grant execute on function public.contact_directory(text, int) to authenticated;
$mig0113$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0114_private_chats_per_user.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0114', $mig0114$
-- =====================================================================
-- Conversas privadas por usuário.
--
--  * As conversas privadas deixam de ser só de quem administra a
--    plataforma: administradores e atendentes da empresa (com o módulo
--    ligado) usam. "Somente ver painéis" e "Só agenda" continuam sem.
--  * Cada conversa tem um responsável (assigned_to):
--    - conversa nova de cliente chega "Sem responsável": todos veem e
--      são avisados;
--    - quem responde primeiro (ou clica em Assumir) fica com ela; quem
--      inicia uma conversa já é o responsável;
--    - o responsável pode transferir ou devolver para "Sem responsável";
--      o administrador pode tudo.
--  * Cada usuário vê as suas conversas e as sem responsável; os
--    administradores veem todas.
--  * Avisos (celular e tela): da conversa sem responsável, para todos;
--    da conversa com responsável, só para ele. Transferir avisa quem
--    recebeu.
-- =====================================================================

alter table public.private_chats
  add column if not exists assigned_to uuid references public.profiles(id) on delete set null,
  add column if not exists assigned_at timestamptz;
create index if not exists private_chats_assigned_idx on public.private_chats (company_id, assigned_to);

-- quem usa: administradores e atendentes ativos, na empresa com o módulo ligado
create or replace function public.can_use_private_chats()
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_active_user()
     and coalesce((select private_chats_enabled from public.companies where id = public.current_company_id()), false)
     and exists (select 1 from public.profiles p where p.id = auth.uid() and (p.platform_admin or p.role in ('admin', 'agent')))
$$;
revoke all on function public.can_use_private_chats() from public, anon;
grant execute on function public.can_use_private_chats() to authenticated;

-- vê as conversas de todos (administradores)
create or replace function public.private_sees_all()
returns boolean language sql stable security definer set search_path = public as $$
  select public.can_use_private_chats() and public.is_admin()
$$;
revoke all on function public.private_sees_all() from public, anon;
grant execute on function public.private_sees_all() to authenticated;

create or replace function public.private_chat_visible(p_chat uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.can_use_private_chats() and exists (
    select 1 from public.private_chats c
     where c.id = p_chat and c.company_id = public.current_company_id()
       and (c.assigned_to is null or c.assigned_to = auth.uid() or public.private_sees_all()))
$$;
revoke all on function public.private_chat_visible(uuid) from public, anon;
grant execute on function public.private_chat_visible(uuid) to authenticated;

create or replace function public.user_display_name(p_user uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1), 'outro usuário') from public.profiles where id = p_user
$$;
revoke all on function public.user_display_name(uuid) from public, anon, authenticated;

-- ------------------------------------------------ leitura: as suas, as sem responsável (e todas, para administradores)
drop policy if exists private_chats_read on public.private_chats;
create policy private_chats_read on public.private_chats for select
  using ((select public.can_use_private_chats()) and company_id = (select public.current_company_id())
         and (assigned_to is null or assigned_to = (select auth.uid()) or (select public.private_sees_all())));
drop policy if exists private_messages_read on public.private_messages;
create policy private_messages_read on public.private_messages for select
  using ((select public.can_use_private_chats()) and company_id = (select public.current_company_id())
         and chat_id in (select id from public.private_chats));
drop policy if exists private_outgoing_read on public.private_outgoing;
create policy private_outgoing_read on public.private_outgoing for select
  using ((select public.can_use_private_chats()) and company_id = (select public.current_company_id())
         and chat_id in (select id from public.private_chats));
drop policy if exists private_reactions_read on public.private_reactions;
create policy private_reactions_read on public.private_reactions for select
  using ((select public.can_use_private_chats()) and company_id = (select public.current_company_id())
         and message_id in (select id from public.private_messages));
drop policy if exists private_actions_read on public.private_actions;
create policy private_actions_read on public.private_actions for select
  using ((select public.can_use_private_chats()) and company_id = (select public.current_company_id())
         and message_id in (select id from public.private_messages));

-- ------------------------------------------------ envio pelo painel: só na conversa que a pessoa vê; sem responsável, assume
create or replace function public.private_outgoing_owner()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid;
begin
  if auth.uid() is null then
    return new;                                   -- worker / sistema
  end if;
  if not public.private_chat_visible(new.chat_id) then
    select assigned_to into v_owner from public.private_chats where id = new.chat_id;
    raise exception 'Esta conversa está com %. Peça para transferir para você.', public.user_display_name(v_owner)
      using errcode = '42501';
  end if;
  update public.private_chats set assigned_to = auth.uid(), assigned_at = now()
   where id = new.chat_id and assigned_to is null;
  return new;
end;
$$;
drop trigger if exists private_outgoing_owner on public.private_outgoing;
create trigger private_outgoing_owner before insert on public.private_outgoing
  for each row execute function public.private_outgoing_owner();

-- editar, apagar e reagir: só na conversa que a pessoa vê
create or replace function public.private_actions_owner()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not exists (
       select 1 from public.private_messages m where m.id = new.message_id and public.private_chat_visible(m.chat_id)) then
    raise exception 'Mensagem não encontrada.' using errcode = '42501';
  end if;
  return new;
end;
$$;
drop trigger if exists private_actions_owner on public.private_actions;
create trigger private_actions_owner before insert on public.private_actions
  for each row execute function public.private_actions_owner();

-- ------------------------------------------------ abrir / iniciar conversa
create or replace function public.start_private_chat(p_jid text default null, p_phone text default null, p_name text default null)
returns public.private_chats language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_instance uuid;
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_jid text := nullif(btrim(coalesce(p_jid, '')), '');
  v_contact public.wa_contacts%rowtype;
  v_row public.private_chats;
begin
  if not public.can_use_private_chats() then
    raise exception 'As conversas privadas não estão liberadas para você nesta empresa.' using errcode = '42501';
  end if;
  select id into v_instance from public.whatsapp_instances
   where company_id = v_company order by (status = 'connected') desc, created_at limit 1;
  if v_instance is null then
    raise exception 'Conecte um WhatsApp em Configurações › WhatsApp.';
  end if;
  if v_jid is null then
    if length(v_phone) between 10 and 11 then
      v_phone := '55' || v_phone;              -- DDD + número: Brasil
    end if;
    if length(v_phone) < 12 or length(v_phone) > 15 then
      raise exception 'Informe o número com DDD (e o código do país, se não for do Brasil).';
    end if;
    v_jid := v_phone || '@s.whatsapp.net';
    -- número digitado: o nome salvo na agenda (com ou sem o 9 do celular)
    select * into v_contact from public.wa_contacts
     where instance_id = v_instance and public.phone_key(phone) = public.phone_key(v_phone)
     order by (name is not null) desc limit 1;
  else
    select * into v_contact from public.wa_contacts where instance_id = v_instance and jid = v_jid;
    if v_contact.name is null and v_contact.phone is not null then
      select coalesce(v_contact.name, w.name) into v_contact.name from public.wa_contacts w
       where w.instance_id = v_instance and w.name is not null and public.phone_key(w.phone) = public.phone_key(v_contact.phone)
       limit 1;
    end if;
    v_phone := coalesce(v_contact.phone, nullif(split_part(v_jid, '@', 1), ''));
    if v_jid like '%@lid' and v_contact.phone is null then
      v_phone := null;
    end if;
  end if;

  insert into public.private_chats (instance_id, company_id, jid, phone, name)
  values (v_instance, v_company, v_jid, v_phone,
          coalesce(nullif(btrim(p_name), ''), v_contact.name, v_contact.notify))
  on conflict (instance_id, jid) do update
    set name = coalesce(public.private_chats.name, excluded.name),
        phone = coalesce(public.private_chats.phone, excluded.phone)
  returning * into v_row;
  -- quem inicia a conversa fica com ela; a de outro usuário só o administrador abre
  if v_row.assigned_to is null then
    update public.private_chats set assigned_to = auth.uid(), assigned_at = now()
     where id = v_row.id returning * into v_row;
  elsif v_row.assigned_to <> auth.uid() and not public.private_sees_all() then
    raise exception 'Esta conversa está com %. Peça para transferir para você.', public.user_display_name(v_row.assigned_to);
  end if;
  return v_row;
end;
$$
;
revoke all on function public.start_private_chat(text, text, text) from public, anon;
grant execute on function public.start_private_chat(text, text, text) to authenticated;

create or replace function public.mark_private_chat_read(p_chat_id uuid)
returns void language sql security definer set search_path = public as $$
  update public.private_chats set unread_count = 0
   where id = p_chat_id and public.private_chat_visible(p_chat_id);
$$;

create or replace function public.set_private_chat_tags(p_chat uuid, p_tags uuid[])
returns uuid[] language plpgsql security definer set search_path = public as $$
declare
  v_tags uuid[] := public.clean_customer_tags(p_tags);
begin
  if not public.private_chat_visible(p_chat) then
    raise exception 'Conversa não encontrada.';
  end if;
  update public.private_chats set tags = v_tags where id = p_chat;
  return v_tags;
end;
$$;
revoke all on function public.set_private_chat_tags(uuid, uuid[]) from public, anon;
grant execute on function public.set_private_chat_tags(uuid, uuid[]) to authenticated;

-- ------------------------------------------------ assumir, transferir e devolver
-- p_user: o novo responsável (null = volta para "Sem responsável")
create or replace function public.assign_private_chat(p_chat uuid, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  c public.private_chats%rowtype;
  v_me uuid := auth.uid();
begin
  if not public.private_chat_visible(p_chat) then
    raise exception 'Conversa não encontrada.';
  end if;
  select * into c from public.private_chats where id = p_chat;
  -- sem responsável: qualquer um assume (ou passa para alguém); com responsável: ele ou um administrador
  if c.assigned_to is not null and c.assigned_to <> v_me and not public.private_sees_all() then
    raise exception 'Só o responsável ou um administrador muda o responsável desta conversa.' using errcode = '42501';
  end if;
  if p_user is not null and not exists (
       select 1 from public.profiles p
        where p.id = p_user and p.company_id = c.company_id and p.active
          and (p.platform_admin or p.role in ('admin', 'agent'))) then
    raise exception 'Escolha um administrador ou atendente ativo da empresa.';
  end if;
  if p_user is not distinct from c.assigned_to then
    return;
  end if;
  update public.private_chats set assigned_to = p_user, assigned_at = case when p_user is null then null else now() end
   where id = p_chat;
  -- quem recebeu a conversa de outra pessoa é avisado
  if p_user is not null and p_user <> v_me then
    perform public.queue_push(
      c.company_id, 'private', 'users',
      '💬 Conversa transferida para você',
      coalesce(nullif(btrim(c.name), ''), c.phone, 'Conversa privada') || ' · por ' || public.user_display_name(v_me),
      '/private?c=' || c.id, null, array[p_user], 'private:' || c.id, null);
  end if;
end;
$$;
revoke all on function public.assign_private_chat(uuid, uuid) from public, anon;
grant execute on function public.assign_private_chat(uuid, uuid) to authenticated;

-- quem pode receber uma conversa (para o "Transferir")
create or replace function public.private_chat_agents()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', public.user_display_name(p.id)) order by lower(public.user_display_name(p.id))), '[]'::jsonb)
    from public.profiles p
   where public.can_use_private_chats() and p.company_id = public.current_company_id() and p.active
     and (p.platform_admin or p.role in ('admin', 'agent'))
$$;
grant execute on function public.private_chat_agents() to authenticated;

-- ------------------------------------------------ aviso no celular: sem responsável, para todos; com responsável, só ele
create or replace function public.private_messages_push()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  c public.private_chats%rowtype;
  v_title text;
  v_body text;
begin
  if new.from_me or new.sent_at < now() - interval '10 minutes' then
    return new;
  end if;
  select * into c from public.private_chats where id = new.chat_id;
  if not coalesce((select private_chats_enabled from public.companies where id = new.company_id), false) then
    return new;
  end if;
  v_title := '💬 ' || coalesce(nullif(btrim(c.name), ''), nullif(btrim(new.sender_name), ''), c.phone, 'Conversa privada');
  v_body := case new.message_type when 'text' then left(coalesce(new.body, ''), 160)
                                  when 'audio' then '🎤 Áudio' when 'image' then '📷 Imagem'
                                  when 'document' then '📄 Documento' when 'video' then '🎬 Vídeo'
                                  else coalesce(left(new.body, 160), 'Nova mensagem') end;
  if c.assigned_to is null then
    perform public.queue_push(new.company_id, 'private', 'private', v_title, v_body,
      '/private?c=' || new.chat_id, null, '{}', 'private:' || new.chat_id);
  else
    perform public.queue_push(new.company_id, 'private', 'users', v_title, v_body,
      '/private?c=' || new.chat_id, null, array[c.assigned_to], 'private:' || new.chat_id);
  end if;
  return new;
end;
$$;
$mig0114$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0115_dashboard_speed.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0115', $mig0115$
-- =====================================================================
-- Dashboard mais rápido.
--
--  * Busca por palavras (pergunta, pedido, urgência, agradecimento,
--    encerramento, categorias): a expressão de cada lista é montada uma
--    vez, e não a cada mensagem; as funções ficam em SQL simples para o
--    banco embutir na consulta. O resultado é o mesmo de antes.
--  * Tipo de demanda: a contagem das mensagens por categoria era refeita
--    para cada categoria; agora é feita uma vez.
--  * Conversas (início e fechamento, conversas por dia, resumo da
--    gestão): a lista de conversas do período é calculada uma vez por
--    carregamento e reaproveitada; a classificação das mensagens vai na
--    própria consulta.
--  * Horários de pico e dia hora a hora: contagens feitas de uma vez.
--  * Cada indicador é calculado uma vez por carregamento (os
--    indicadores e o resumo da gestão usam os mesmos números).
--  * dashboard_bundle(): indicadores + resumo da gestão de um período
--    numa chamada só (o painel faz 2 chamadas em vez de 4); a do período
--    de comparação calcula só os números.
--  * Índice para achar a última mensagem da equipe em cada grupo.
-- =====================================================================

create index if not exists messages_group_team_sent_idx on public.messages (group_id, sent_at desc) where from_team;

-- ------------------------------------------------ busca por palavras
-- expressão com todas as palavras de uma lista (null = lista vazia). Montada uma vez por lista e
-- guardada na sessão (a chave é o conteúdo da lista: mudou a lista, muda a chave); dentro de uma
-- consulta com a lista fixa, o banco calcula uma vez só.
create or replace function public.kw_pattern(p_keywords jsonb)
returns text language plpgsql immutable as $$
declare
  v_key text;
  v_alt text;
begin
  if jsonb_typeof(p_keywords) is distinct from 'array' or jsonb_array_length(p_keywords) = 0 then
    return null;
  end if;
  v_key := 'mgkw.k' || md5(p_keywords::text);
  v_alt := current_setting(v_key, true);
  if v_alt is null or v_alt = '' then
    select string_agg(regexp_replace(public.norm_text(btrim(e.value)), '([^[:alnum:] ])', '\\\1', 'g'), '|')
      into v_alt
      from jsonb_array_elements(p_keywords) as x(item), lateral (select x.item #>> '{}' as value) e
     where jsonb_typeof(x.item) = 'string' and btrim(e.value) <> '';
    v_alt := case when v_alt is null then '-' else '(^|[^[:alnum:]])(' || v_alt || ')($|[^[:alnum:]])' end;
    perform set_config(v_key, v_alt, false);
  end if;
  return nullif(v_alt, '-');
end;
$$;

-- a palavra da lista que aparece primeiro na ordem da lista (só é chamada quando alguma aparece)
create or replace function public.match_keyword_first(p_text text, p_keywords jsonb)
returns text language plpgsql immutable as $$
declare
  v_text text := public.norm_text(p_text);
  k record;
begin
  for k in
    select e.value
    from jsonb_array_elements_text(p_keywords) with ordinality as e(value, ord)
    where btrim(e.value) <> ''
    order by e.ord
  loop
    if v_text ~ ('(^|[^[:alnum:]])'
                 || regexp_replace(public.norm_text(btrim(k.value)), '([^[:alnum:] ])', '\\\1', 'g')
                 || '($|[^[:alnum:]])') then
      return k.value;
    end if;
  end loop;
  return null;
end;
$$;

-- qual palavra da lista aparece no texto (sem acento e sem diferença de maiúsculas; palavra inteira).
-- Em SQL simples (sem search_path próprio) para o banco embutir na consulta: a maioria das mensagens
-- para no primeiro teste.
create or replace function public.match_keyword(p_text text, p_keywords jsonb)
returns text language sql immutable as $$
  select case
    when p_text is null or public.kw_pattern(p_keywords) is null then null
    when public.norm_text(p_text) !~ public.kw_pattern(p_keywords) then null
    else public.match_keyword_first(p_text, p_keywords)
  end
$$;

-- expressão com as palavras de todas as categorias (guardada na sessão, como em kw_pattern)
create or replace function public.category_pattern(p_categories jsonb)
returns text language plpgsql immutable as $$
declare
  v_key text;
  v_all jsonb;
  v_pat text;
begin
  if jsonb_typeof(p_categories) is distinct from 'array' or jsonb_array_length(p_categories) = 0 then
    return null;
  end if;
  v_key := 'mgkw.c' || md5(p_categories::text);
  v_pat := current_setting(v_key, true);
  if v_pat is null or v_pat = '' then
    select coalesce(jsonb_agg(k.value), '[]'::jsonb) into v_all
      from jsonb_array_elements(p_categories) cat(value),
           jsonb_array_elements(case when jsonb_typeof(cat.value->'keywords') = 'array' then cat.value->'keywords' else '[]'::jsonb end) k(value)
     where nullif(btrim(cat.value->>'name'), '') is not null and jsonb_typeof(k.value) = 'string';
    v_pat := coalesce(public.kw_pattern(v_all), '-');
    perform set_config(v_key, v_pat, false);
  end if;
  return nullif(v_pat, '-');
end;
$$;

create or replace function public.match_category_first(p_text text, p_categories jsonb)
returns text language sql immutable as $$
  select c.value->>'name'
  from jsonb_array_elements(p_categories) with ordinality as c(value, ord)
  where nullif(btrim(c.value->>'name'), '') is not null
    and public.match_keyword(p_text, c.value->'keywords') is not null
  order by c.ord
  limit 1
$$;

-- a primeira categoria (na ordem da lista) com alguma palavra no texto; antes, um teste só com as
-- palavras de todas as categorias
create or replace function public.match_category(p_text text, p_categories jsonb)
returns text language sql immutable as $$
  select case
    when p_text is null or public.category_pattern(p_categories) is null then null
    when public.norm_text(p_text) !~ public.category_pattern(p_categories) then null
    else public.match_category_first(p_text, p_categories)
  end
$$;

create or replace function public.reply_signal(p_body text, p_type text, p jsonb)
 RETURNS text
 LANGUAGE sql
 STABLE
AS $$
  select case
    when p_type in ('sticker', 'reaction') then 'closing'
    when p_type = 'audio' then 'audio'
    when nullif(btrim(coalesce(p_body, '')), '') is null then
      case when p_type in ('image', 'video', 'document') then 'media' else 'plain' end
    when public.match_keyword(p_body, p->'urgent_keywords') is not null then 'urgent'
    when p_body ~ '[?¿]'
      or public.norm_text(btrim(p_body)) ~ ('^(quem|qual|quais|quando|onde|como|quanto|quantos|quantas|por que|porque|pq|'
           || 'sera que|alguem|voces|vcs|tem como|teria como|consegue|conseguem|poderia|poderiam|pode(?! deixar)|podem|'
           || 'da pra|da para|e possivel|seria possivel|existe|ha como|tem previsao)([^[:alnum:]]|$)') then 'question'
    when public.match_keyword(p_body, p->'request_keywords') is not null then 'request'
    when public.norm_text(btrim(p_body)) ~ ('^(bom dia|boa tarde|boa noite|oi+|ola|opa|e ai|salve|oie)'
           || '([ ,!.]+(pessoal|a todos|todos|gente|galera|tudo bem|tudo bom|como vai))*[ !.,]*$') then 'greeting'
    when public.match_keyword(p_body, p->'closing_keywords') is not null and length(btrim(p_body)) <= 80 then 'closing'
    -- só emojis/pontuação
    when p_body !~ '[[:alnum:]]' then 'closing'
    -- risadas
    when public.norm_text(btrim(p_body)) ~ '^((k|ha|he|hi|rs|ks)+[ !.]*)+$' then 'social'
    else 'plain'
  end
$$;

create or replace function public.team_close_kind(p_body text, p jsonb)
 RETURNS text
 LANGUAGE sql
 STABLE
AS $$
  select case
    when nullif(btrim(coalesce(p_body, '')), '') is null then null
    when public.match_keyword(p_body, p->'commitment_keywords') is not null then 'compromisso'
    when public.match_keyword(p_body, p->'team_closing_keywords') is not null then 'encerramento'
  end
$$;

-- ------------------------------------------------ tipo de demanda
create or replace function public.ind_tipo_demanda(f jsonb, p jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $$
  with cats as (
    select c.value->>'name' as name, c.ord
    from jsonb_array_elements(coalesce(p->'categories', '[]'::jsonb)) with ordinality c(value, ord)
    where nullif(btrim(c.value->>'name'), '') is not null
  ),
  d as materialized (select coalesce(nullif(btrim(type), ''), 'Sem tipo') as name, count(*) as n
        from public.ind_demand_scope(f) where status <> 'cancelada' group by 1),
  -- uma vez só (sem "materialized", a contagem era refeita para cada categoria)
  m as materialized (
    select public.match_category(body, p->'categories') as name, count(*) as n
    from public.ind_scope(f)
    where not from_team and message_type = 'text' and body is not null
    group by 1
  ),
  labels as (
    select name, ord from cats
    union all
    select name, 1000 from d where name not in (select name from cats) and name <> 'Sem tipo'
    union all
    select 'Sem tipo', 2000 where exists (select 1 from d where name = 'Sem tipo')
  )
  -- tabela (e não gráfico): demandas e mensagens têm escalas muito diferentes
  select jsonb_build_object(
    'visual', 'table',
    'columns', jsonb_build_array(
      jsonb_build_object('key', 'label', 'label', 'Categoria'),
      jsonb_build_object('key', 'demands', 'label', 'Demandas', 'format', 'number', 'align', 'right', 'bar', true),
      jsonb_build_object('key', 'messages', 'label', 'Mensagens', 'format', 'number', 'align', 'right', 'bar', true)
    ),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'label', l.name,
        'demands', coalesce((select n from d where d.name = l.name), 0),
        'messages', coalesce((select n from m where m.name = l.name), 0)
      ) order by l.ord, l.name)
      from labels l
    ), '[]'::jsonb)
  )
$$;

-- ------------------------------------------------ horários de pico e dia hora a hora: contagens de uma vez
create or replace function public.ind_horarios_pico(f jsonb, p jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $$
  with m as materialized (
    select extract(isodow from sent_at at time zone (f->>'tz'))::int as dw,   -- 1 = segunda ... 7 = domingo
           extract(hour from sent_at at time zone (f->>'tz'))::int as hr,
           public.is_business_time(sent_at, f) as in_business
    from public.ind_scope(f) where not from_team
  ),
  days as (
    select d, (array['Seg','Ter','Qua','Qui','Sex','Sáb','Dom'])[d] as short,
           (array['segunda','terça','quarta','quinta','sexta','sábado','domingo'])[d] as long
    from generate_series(1, 7) d
  ),
  -- contadas de uma vez (antes, uma contagem por dia e hora)
  cnt as (select dw, hr, count(*)::int as n from m group by dw, hr),
  grid as (
    select days.d, hs.h, coalesce(cnt.n, 0) as n
    from days cross join generate_series(0, 23) as hs(h)
    left join cnt on cnt.dw = days.d and cnt.hr = hs.h
  ),
  by_hour as (select h, sum(n)::int as n from grid group by h),
  by_day as (select d, sum(n)::int as n from grid group by d),
  tot as (select count(*)::int as n, count(*) filter (where not in_business)::int as outside from m),
  -- pico = hora do dia com mais mensagens somando todos os dias (o mesmo destacado no gráfico)
  peak as (select h, n from by_hour order by n desc, h limit 1),
  peak_hour_day as (
    select g.d from grid g, peak where g.h = peak.h order by g.n desc, g.d limit 1
  ),
  peak_day as (select d, n from by_day order by n desc, d limit 1),
  -- faixa de 2 horas seguidas mais movimentada (no dia típico)
  peak_window as (
    select h, n + coalesce((select b2.n from by_hour b2 where b2.h = b1.h + 1), 0) as n2
    from by_hour b1 where h < 23 order by 2 desc, h limit 1
  ),
  bh as (
    select extract(hour from (f->>'business_start')::time)::int as start_h,
           ceil(extract(epoch from (f->>'business_end')::time) / 3600)::int as end_h
  )
  select jsonb_build_object(
    'visual', 'heatmap',
    'rows', (select jsonb_agg(short order by d) from days),
    'cols', (select jsonb_agg(lpad(h::text, 2, '0') || 'h' order by h) from generate_series(0, 23) h),
    'values', (select jsonb_agg(r order by d) from (select d, jsonb_agg(n order by h) as r from grid group by d) x),
    'total', (select n from tot),
    'by_hour', (select jsonb_agg(jsonb_build_object('label', lpad(h::text, 2, '0') || 'h', 'value', n) order by h) from by_hour),
    'by_day', (select jsonb_agg(jsonb_build_object('label', days.short, 'value', by_day.n) order by days.d)
               from by_day join days using (d)),
    'business', (select jsonb_build_object('start_hour', start_h, 'end_hour', end_h,
                   'days', coalesce(f->'business_days', '[]'::jsonb)) from bh),
    'highlights', case when (select n from tot) = 0 then '[]'::jsonb else jsonb_build_array(
      jsonb_build_object(
        'label', 'Horário de pico',
        'value', (select lpad(h::text, 2, '0') || 'h às ' || lpad((h + 1)::text, 2, '0') || 'h' from peak),
        'detail', (select round(100.0 * n / nullif((select n from tot), 0)) || '% das mensagens · mais forte ' ||
                          (select case when days.d in (6, 7) then 'no ' else 'na ' end || days.long from peak_hour_day join days using (d))
                   from peak)),
      jsonb_build_object(
        'label', 'Faixa mais movimentada',
        'value', (select lpad(h::text, 2, '0') || 'h às ' || lpad((h + 2)::text, 2, '0') || 'h' from peak_window),
        'detail', (select round(100.0 * n2 / nullif((select n from tot), 0)) || '% das mensagens do período' from peak_window)),
      jsonb_build_object(
        'label', 'Dia mais movimentado',
        'value', (select initcap(days.long) from peak_day join days using (d)),
        'detail', (select round(100.0 * n / nullif((select n from tot), 0)) || '% das mensagens' from peak_day)),
      jsonb_build_object(
        'label', 'Fora do expediente',
        'value', (select round(100.0 * outside / nullif(n, 0)) || '%' from tot),
        'detail', (select outside || ' de ' || n || ' mensagens' from tot),
        'tone', (select case when 100.0 * outside / nullif(n, 0) >= 30 then 'warning' end from tot))
    ) end,
    'hint', case when (select n from tot) = 0 then 'Sem mensagens de clientes no período'
                 else (select n || ' mensagens de clientes no período' from tot) end
  )
$$;

create or replace function public.ind_dia_hora_a_hora(f jsonb, p jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $$
  with s as (select * from public.ind_slots(f)),
  -- mensagens de cliente no período, com quando a equipe respondeu no grupo
  c as materialized (
    select m.sent_at at time zone (f->>'tz') as lt,
           (select min(t.sent_at) from public.messages t
             where t.group_id = m.group_id and t.from_team and t.sent_at >= m.sent_at) at time zone (f->>'tz') as ans_lt,
           m.opens_pending
    from public.ind_scope(f) m
    where not m.from_team
  ),
  -- respostas da equipe (as mesmas de ind_responses, só com a hora: sem calcular o horário comercial de cada uma)
  r as materialized (
    select m.sent_at at time zone (f->>'tz') as lt
    from public.ind_scope(f) m
    where m.from_team and m.response_time_seconds is not null
      and ((f->>'member_id') is null or m.team_member_id = (f->>'member_id')::uuid)
  ),
  rc as (select s.t0, count(r.lt)::int as n from public.ind_slots(f) s left join r on r.lt >= s.t0 and r.lt < s.t1 group by s.t0),
  cc as (select s.t0, count(c.lt)::int as n from public.ind_slots(f) s left join c on c.lt >= s.t0 and c.lt < s.t1 group by s.t0),
  v as (
    select s.x, s.t0, s.hourly,
           (select n from cc where cc.t0 = s.t0) as received,
           (select n from rc where rc.t0 = s.t0) as answered,
           -- pendentes ao fim da faixa (ou agora, na faixa em andamento)
           (select count(*) from c where c.opens_pending and c.lt < s.t1
                                     and (c.ans_lt is null or c.ans_lt >= least(s.t1, now() at time zone (f->>'tz'))))::int as pending
    from s
  ),
  peak as (select x, received from v order by received desc, t0 limit 1)
  select jsonb_build_object(
    -- um dia: barras por hora; vários dias: linha por dia
    'visual', case when (select hourly from v limit 1) then 'bars' else 'series' end,
    'format', 'number',
    'hint', case when (select sum(received) from v) = 0 then 'Nenhuma mensagem de cliente no período'
                 else 'Pico: ' || (select case when (select hourly from v limit 1) then x else to_char(x::date, 'DD/MM') end from peak)
                      || ' (' || (select received from peak) || ' recebidas) · '
                      || (select sum(received) from v) || ' recebidas · ' || (select sum(answered) from v) || ' respostas' end,
    'series', jsonb_build_array(
      jsonb_build_object('key', 'received', 'label', 'Recebidas'),
      jsonb_build_object('key', 'answered', 'label', 'Respostas da equipe'),
      jsonb_build_object('key', 'pending', 'label', case when (select hourly from v limit 1)
                                                         then 'Pendentes no fim da hora' else 'Pendentes no fim do dia' end)
    ),
    'data', coalesce((select jsonb_agg(jsonb_build_object('x', x, 'label', x, 'received', received, 'answered', answered, 'pending', pending)
                                       order by t0) from v), '[]'::jsonb)
  )
$$;

-- ------------------------------------------------ conversas: calculadas uma vez por carregamento
create or replace function public.ind_conversations_calc(f jsonb, p jsonb)
 RETURNS TABLE(group_id uuid, group_name text, started_at timestamp with time zone, started_by text, starter text, start_body text, first_team_at timestamp with time zone, status text, closed_at timestamp with time zone, closed_by text, closer text, close_body text, last_at timestamp with time zone, msgs integer, returned_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $$
declare
  -- palavras de pergunta/pedido/urgência/encerramento do cliente vêm da análise "Precisa de resposta?"
  v_sig_p jsonb := coalesce((select i.params from public.my_indicators i where i.key = 'analise_sem_resposta'), '{}'::jsonb)
                   || case when jsonb_typeof(p->'client_closing_keywords') = 'array'
                                and jsonb_array_length(p->'client_closing_keywords') > 0
                           then jsonb_build_object('closing_keywords', p->'client_closing_keywords') else '{}'::jsonb end;
  v_idle interval := make_interval(hours => coalesce((p->>'idle_hours')::int, 24));
  v_team_starts boolean := coalesce((p->>'team_can_start')::boolean, true);
  m record;
  v_group uuid := null;
  v_open boolean := false;
  v_sig text;
  v_kind text;
  -- o grupo tem compromisso de retorno ainda não cumprido (a próxima mensagem da equipe é o retorno)
  v_awaiting_return boolean := false;
begin
  for m in
    select s.group_id as gid, s.group_name as gname, s.from_team, s.body, s.message_type, s.sent_at,
           coalesce(tm.name, s.sender_name, s.sender_phone, case when s.from_me then 'Número conectado' end,
                    case when s.from_team then 'Equipe' else 'Cliente' end) as who,
           -- a classificação de cada mensagem vai na própria consulta (bem mais rápido que uma a uma no laço)
           case when s.from_team then public.team_close_kind(s.body, p) end as kind,
           case when not s.from_team then public.reply_signal(s.body, s.message_type, v_sig_p) end as sig
    from public.ind_scope(f) s
    left join public.team_members tm on tm.id = s.team_member_id
    order by s.group_id, s.sent_at
  loop
    -- mudou de grupo: a conversa aberta do grupo anterior termina como está
    if v_group is distinct from m.gid then
      if v_open then
        status := case when now() - last_at > v_idle then 'sem_fechamento' else 'aberta' end;
        return next;
      end if;
      v_group := m.gid;
      v_open := false;
      v_awaiting_return := false;
    end if;

    -- grupo parado além do limite: a conversa ficou sem fechamento
    if v_open and m.sent_at - last_at > v_idle then
      status := 'sem_fechamento';
      return next;
      v_open := false;
    end if;

    v_kind := m.kind;
    v_sig := m.sig;

    if not v_open then
      -- a primeira mensagem da equipe depois de um compromisso é o retorno, não uma conversa nova
      if v_awaiting_return then
        v_awaiting_return := false;
        if m.from_team then
          continue;
        end if;
      end if;
      -- começa uma conversa: mensagem do cliente que não seja agradecimento/risada,
      -- ou da equipe (se permitido) que não seja encerramento/compromisso
      if (not m.from_team and v_sig not in ('closing', 'social'))
         or (m.from_team and v_team_starts and v_kind is null) then
        v_open := true;
        group_id := m.gid; group_name := m.gname; started_at := m.sent_at;
        started_by := case when m.from_team then 'equipe' else 'cliente' end;
        starter := m.who; start_body := m.body;
        first_team_at := case when m.from_team then m.sent_at end;
        closed_at := null; closed_by := null; closer := null; close_body := null; returned_at := null;
        last_at := m.sent_at; msgs := 1;
      end if;
      continue;
    end if;

    msgs := msgs + 1;
    last_at := m.sent_at;
    if m.from_team and first_team_at is null and started_by = 'cliente' then
      first_team_at := m.sent_at;
    end if;

    if (m.from_team and v_kind is not null)
       -- o cliente encerra depois de a equipe ter participado (ou numa conversa iniciada pela equipe)
       or (not m.from_team and v_sig = 'closing' and (first_team_at is not null or started_by = 'equipe')) then
      status := case when v_kind = 'compromisso' then 'compromisso' else 'encerrada' end;
      closed_at := m.sent_at;
      closed_by := case when m.from_team then 'equipe' else 'cliente' end;
      closer := m.who;
      close_body := m.body;
      if status = 'compromisso' then
        -- a equipe voltou a falar no grupo depois do compromisso?
        select min(x.sent_at) into returned_at from public.messages x
        where x.group_id = m.gid and x.from_team and x.sent_at > m.sent_at;
      end if;
      return next;
      v_open := false;
      v_awaiting_return := status = 'compromisso';
    end if;
  end loop;

  if v_open then
    status := case when now() - last_at > v_idle then 'sem_fechamento' else 'aberta' end;
    return next;
  end if;
end;
$$;

create or replace function public.ind_conversations(f jsonb, p jsonb)
returns table(group_id uuid, group_name text, started_at timestamptz, started_by text, starter text, start_body text, first_team_at timestamptz, status text, closed_at timestamptz, closed_by text, closer text, close_body text, last_at timestamptz, msgs integer, returned_at timestamptz)
language plpgsql stable set search_path = public as $$
declare
  -- guardada só durante o carregamento (transação) de quem pediu
  v_key text := 'mgconv.k' || md5(f::text || '|' || coalesce(p::text, '') || '|' || coalesce(auth.uid()::text, ''));
  v text := current_setting(v_key, true);
begin
  if v is null or v = '' then
    select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb)::text into v from public.ind_conversations_calc(f, p) c;
    perform set_config(v_key, v, true);
  end if;
  return query select * from jsonb_to_recordset(v::jsonb) as x(group_id uuid, group_name text, started_at timestamptz, started_by text, starter text, start_body text, first_team_at timestamptz, status text, closed_at timestamptz, closed_by text, closer text, close_body text, last_at timestamptz, msgs integer, returned_at timestamptz);
end;
$$;

-- ------------------------------------------------ cada indicador uma vez por carregamento
create or replace function public.ind_cached(p_key text, f jsonb, p jsonb)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  v_name text := 'mgind.k' || md5(p_key || '|' || f::text || '|' || coalesce(p::text, '') || '|' || coalesce(auth.uid()::text, ''));
  v text := current_setting(v_name, true);
  d jsonb;
begin
  if v is not null and v <> '' then
    return nullif(v, 'null')::jsonb;
  end if;
  execute format('select public.%I($1, $2)', 'ind_' || p_key) into d using f, p;
  perform set_config(v_name, coalesce(d::text, 'null'), true);
  return d;
end;
$$;
revoke all on function public.ind_cached(text, jsonb, jsonb) from public, anon;
grant execute on function public.ind_cached(text, jsonb, jsonb) to authenticated, service_role;

create or replace function public.indicator_values(p_from timestamp with time zone, p_to timestamp with time zone, p_group_id uuid DEFAULT NULL::uuid, p_member_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $$
declare
  v_f      jsonb;
  v_ind    record;
  v_data   jsonb;
  v_result jsonb := '[]'::jsonb;
begin
  if not public.is_active_user() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  v_f := public.indicator_filters(p_from, p_to, p_group_id, p_member_id);

  for v_ind in
    select i.*, b.name as block_name, b.position as block_position
    from public.my_indicators i join public.my_indicator_blocks b on b.key = i.block_key
    where i.enabled and b.enabled
      -- comparação do dashboard (dashboard_bundle "só números"): só os indicadores de número
      and (current_setting('mg.kpi_only', true) is distinct from 'on' or i.visual = 'kpi')
    order by b.position, i.position
  loop
    begin
      v_data := public.ind_cached(v_ind.key, v_f, v_ind.params);
    exception when others then
      v_data := jsonb_build_object('visual', 'error', 'message', sqlerrm);
    end;
    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'key', v_ind.key, 'name', v_ind.name, 'description', v_ind.description,
      'block_key', v_ind.block_key, 'block_name', v_ind.block_name,
      'size', v_ind.size, 'has_details', v_ind.has_details, 'data', v_data
    ));
  end loop;

  return v_result;
end;
$$;

create or replace function public.management_summary(p_from timestamp with time zone, p_to timestamp with time zone, p_group_id uuid DEFAULT NULL::uuid, p_member_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $$
declare
  f      jsonb;
  v_kpi  jsonb := '{}'::jsonb;
  v_key  text;
  v_data jsonb;
  v_panel jsonb;
  v_flow  jsonb;
begin
  if not public.is_active_user() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  f := public.indicator_filters(p_from, p_to, p_group_id, p_member_id);

  -- indicadores reaproveitados (valor e tom), mesmo desligados no dashboard
  foreach v_key in array array['tempo_primeira_resposta', 'taxa_resposta_sla', 'prazo_prometido_cumprido',
                               'conversas_ciclo', 'grupos_silenciosos', 'tempo_resolucao'] loop
    begin
      v_data := public.ind_cached(v_key, f, (select params from public.my_indicators where key = v_key));
      v_kpi := v_kpi || jsonb_build_object(v_key, jsonb_build_object(
        'value', v_data->'value', 'tone', v_data->'tone', 'hint', v_data->'hint', 'secondary', v_data->'secondary',
        'trend', v_data->'trend'->'data'));
    exception when others then
      v_kpi := v_kpi || jsonb_build_object(v_key, jsonb_build_object('value', null));
    end;
  end loop;

  -- fluxo de mensagens (por hora num dia, por dia em vários): recebidas x respostas
  begin
    -- a comparação do dashboard ("só números") não mostra o fluxo
    if current_setting('mg.kpi_only', true) is distinct from 'on' then
      v_flow := public.ind_cached('dia_hora_a_hora', f, (select params from public.my_indicators where key = 'dia_hora_a_hora'));
    end if;
  exception when others then
    v_flow := null;
  end;

  -- situação dos grupos agora (mesma regra do painel de grupos)
  v_panel := coalesce((
    select jsonb_agg(g) from jsonb_array_elements(public.groups_panel()) g
    where p_group_id is null or (g->>'id')::uuid = p_group_id
  ), '[]'::jsonb);

  return jsonb_build_object(
    -- atendimento no período
    'client_messages', (select count(*) from public.ind_scope(f) m where not m.from_team),
    'team_replies', (select count(*) from public.ind_scope(f) m
                      where m.from_team and (p_member_id is null or m.team_member_id = p_member_id)),
    'first_response', v_kpi->'tempo_primeira_resposta',
    'sla_rate', v_kpi->'taxa_resposta_sla',
    'sla_target', (select (params->>'target_percent')::numeric from public.my_indicators where key = 'taxa_resposta_sla'),
    -- situação agora
    'groups_waiting', (select count(*) from jsonb_array_elements(v_panel) g where g->>'status' in ('waiting', 'late')),
    'groups_late', (select count(*) from jsonb_array_elements(v_panel) g where g->>'status' = 'late'),
    'pending_messages', (select coalesce(sum((g->>'pending_count')::int), 0) from jsonb_array_elements(v_panel) g),
    'alerts_open', (select count(*) from public.alerts a
                     where a.status <> 'resolved' and (p_group_id is null or a.group_id = p_group_id)),
    'alerts_critical', (select count(*) from public.alerts a
                         where a.status <> 'resolved' and a.severity = 'critical'
                           and (p_group_id is null or a.group_id = p_group_id)),
    'whatsapp', (select case when bool_or(status = 'connected') then 'connected'
                             when count(*) = 0 then 'none' else 'disconnected' end
                 from public.whatsapp_instances),
    -- demandas
    'demands_open', (select count(*) from public.demands d
                      where d.status in ('aberta', 'em_andamento')
                        and (p_group_id is null or d.group_id = p_group_id)
                        and (p_member_id is null or d.assignee_id = p_member_id)),
    'demands_overdue', (select count(*) from public.demands d
                         where d.status in ('aberta', 'em_andamento') and d.promised_at < now()
                           and (p_group_id is null or d.group_id = p_group_id)
                           and (p_member_id is null or d.assignee_id = p_member_id)),
    'demands_created', (select count(*) from public.demands d
                         where d.opened_at >= p_from and d.opened_at < p_to
                           and (p_group_id is null or d.group_id = p_group_id)
                           and (p_member_id is null or d.assignee_id = p_member_id)),
    'demands_delivered', (select count(*) from public.demands d
                           where d.delivered_at >= p_from and d.delivered_at < p_to
                             and (p_group_id is null or d.group_id = p_group_id)
                             and (p_member_id is null or d.assignee_id = p_member_id)),
    'promise_kept', v_kpi->'prazo_prometido_cumprido',
    'resolution_time', v_kpi->'tempo_resolucao',
    -- conversas e grupos
    'conversations', v_kpi->'conversas_ciclo',
    -- fechadas = encerradas + compromisso de retorno (mesma regra do indicador)
    'conversations_closed_rate', (
      select case when coalesce((v_kpi->'conversas_ciclo'->>'value')::numeric, 0) = 0 then null
                  else round(100.0 * coalesce(sum((x->>'value')::numeric), 0)
                             / (v_kpi->'conversas_ciclo'->>'value')::numeric, 1) end
      from jsonb_array_elements(coalesce(v_kpi->'conversas_ciclo'->'secondary', '[]'::jsonb)) x
      where x->>'label' in ('Encerradas', 'Compromisso de retorno')),
    'groups_active', (select count(distinct m.group_id) from public.ind_scope(f) m),
    'groups_monitored', (select count(*) from public.groups g
                          where g.monitored and g.removed_at is null and (p_group_id is null or g.id = p_group_id)),
    'groups_silent', v_kpi->'grupos_silenciosos',
    'flow', coalesce(v_flow->'data', '[]'::jsonb),
    'flow_hourly', coalesce(v_flow->>'visual' = 'bars', false)
  );
end;
$$;

-- indicadores + resumo da gestão de um período numa chamada só (os dois aproveitam os mesmos cálculos).
-- p_kpi_only: período de comparação, que só usa os números (sem gráficos, tabelas e listas)
create or replace function public.dashboard_bundle(p_from timestamptz, p_to timestamptz, p_group_id uuid default null,
                                                   p_member_id uuid default null, p_kpi_only boolean default false)
returns jsonb language plpgsql stable set search_path = public as $$
begin
  perform set_config('mg.kpi_only', case when p_kpi_only then 'on' else 'off' end, true);
  return jsonb_build_object(
    'indicators', public.indicator_values(p_from, p_to, p_group_id, p_member_id),
    'summary', public.management_summary(p_from, p_to, p_group_id, p_member_id));
end;
$$;
revoke all on function public.dashboard_bundle(timestamptz, timestamptz, uuid, uuid, boolean) from public, anon;
grant execute on function public.dashboard_bundle(timestamptz, timestamptz, uuid, uuid, boolean) to authenticated;
$mig0115$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0116_private_sign_name.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0116', $mig0116$
-- =====================================================================
-- Assinatura no privado.
--
--  * Como nos grupos, a mensagem enviada pelo painel numa conversa
--    privada sai no WhatsApp com o nome de quem enviou em negrito na
--    primeira linha (ex.: *Ana Souza:*). No painel ela aparece sem a
--    assinatura, com o nome de quem enviou.
--  * Vale para texto e legenda de arquivo; mensagem encaminhada e áudio
--    não levam assinatura. Editar uma mensagem assinada mantém a
--    assinatura.
--  * Liga/desliga em Configurações › Atendimento › Responder pelo
--    sistema (começa ligado).
-- =====================================================================

alter table public.app_settings add column if not exists private_sign_name boolean not null default true;
-- o texto que sai no WhatsApp (com a assinatura); body continua sem, para o painel
alter table public.private_outgoing add column if not exists text_to_send text;
alter table public.private_actions add column if not exists text_to_send text;

create or replace function public.private_sign_text(p_company uuid, p_user uuid, p_body text)
returns text language sql stable security definer set search_path = public as $$
  select case
    when p_user is null or nullif(btrim(coalesce(p_body, '')), '') is null then null
    when not coalesce((select private_sign_name from public.app_settings where company_id = p_company), true) then null
    else '*' || public.user_display_name(p_user) || ':*' || E'\n' || p_body
  end
$$;
revoke all on function public.private_sign_text(uuid, uuid, text) from public, anon, authenticated;

create or replace function public.private_outgoing_sign()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not coalesce(new.forwarded, false) and coalesce(new.message_type, 'text') <> 'audio' then
    new.text_to_send := public.private_sign_text(new.company_id, new.created_by, new.body);
  end if;
  return new;
end;
$$;
drop trigger if exists private_outgoing_sign on public.private_outgoing;
create trigger private_outgoing_sign before insert on public.private_outgoing
  for each row execute function public.private_outgoing_sign();

-- editar uma mensagem que saiu assinada: o texto novo sai com a mesma assinatura
create or replace function public.private_actions_sign()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  o public.private_outgoing%rowtype;
begin
  if new.action <> 'edit' then
    return new;
  end if;
  select q.* into o
    from public.private_messages m
    join public.private_outgoing q on q.chat_id = m.chat_id and q.wa_message_id = m.wa_message_id
   where m.id = new.message_id and q.text_to_send is not null
   limit 1;
  if o.id is not null then
    new.text_to_send := '*' || public.user_display_name(o.created_by) || ':*' || E'\n' || new.new_body;
  end if;
  return new;
end;
$$;
drop trigger if exists private_actions_sign on public.private_actions;
create trigger private_actions_sign before insert on public.private_actions
  for each row execute function public.private_actions_sign();
$mig0116$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0117_masked_contact_names.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0117', $mig0117$
-- =====================================================================
-- Nome dos contatos: número mascarado não é nome.
--
--  * Para alguns contatos (os que o WhatsApp identifica só pelo
--    identificador interno, o LID), ele manda como "nome salvo" o número
--    mascarado (ex.: +55∙∙∙∙∙∙∙11). Isso era guardado como o nome e
--    aparecia no lugar do nome da pessoa.
--  * Agora "nome" que é só número (mascarado ou não) é descartado: vale o
--    nome salvo na agenda quando o WhatsApp manda, senão o nome que a
--    pessoa usa no WhatsApp.
--  * Os nomes mascarados já gravados são apagados e as conversas
--    privadas recebem de novo o nome certo.
-- =====================================================================

-- o nome, ou null se for só número / número mascarado
create or replace function public.contact_real_name(p_name text)
returns text language sql immutable as $$
  select case
    when nullif(btrim(coalesce(p_name, '')), '') is null then null
    -- sem nenhuma letra e com cara de telefone (começa com + ou dígito e tem pelo menos 4 dígitos),
    -- mascarado com qualquer símbolo
    when p_name !~ '[[:alpha:]]' and btrim(p_name) ~ '^\+?[0-9]'
         and length(regexp_replace(p_name, '\D', '', 'g')) >= 4 then null
    else btrim(p_name)
  end
$$;

create or replace function public.wa_contacts_clean_names()
returns trigger language plpgsql as $$
begin
  new.name := public.contact_real_name(new.name);
  new.notify := public.contact_real_name(new.notify);
  return new;
end;
$$;
drop trigger if exists wa_contacts_clean_names on public.wa_contacts;
create trigger wa_contacts_clean_names before insert or update of name, notify on public.wa_contacts
  for each row execute function public.wa_contacts_clean_names();

-- limpa o que já foi gravado
update public.wa_contacts set name = null
 where name is not null and public.contact_real_name(name) is null;
update public.wa_contacts set notify = null
 where notify is not null and public.contact_real_name(notify) is null;
-- conversas com o número mascarado no lugar do nome: o nome certo volta pela agenda (abaixo) ou pela
-- próxima mensagem
update public.private_chats set name = null
 where name is not null and public.contact_real_name(name) is null and btrim(name) !~ '^[-+0-9 ()]+$';

do $$
declare
  v_id uuid;
begin
  for v_id in select id from public.whatsapp_instances loop
    perform public.link_wa_contacts(v_id);
  end loop;
end $$;
$mig0117$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0118_private_mark_unread.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0118', $mig0118$
-- =====================================================================
-- Conversa privada: marcar como não lida.
--
--  * "Marcar como não lida" no topo da conversa: ela volta a contar como
--    não lida (o número na lista e no menu) até alguém abri-la de novo.
--  * Só na conversa que a pessoa vê (as suas, as sem responsável e, para
--    administradores, todas).
-- =====================================================================

create or replace function public.mark_private_chat_unread(p_chat_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.private_chat_visible(p_chat_id) then
    raise exception 'Conversa não encontrada.';
  end if;
  update public.private_chats set unread_count = greatest(unread_count, 1) where id = p_chat_id;
end;
$$;
revoke all on function public.mark_private_chat_unread(uuid) from public, anon;
grant execute on function public.mark_private_chat_unread(uuid) to authenticated;
$mig0118$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0119_private_chat_finish.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0119', $mig0119$
-- =====================================================================
-- Atendimento no privado: aguardando, meus atendimentos e finalizados.
--
--  * Finalizar atendimento: a conversa vai para "Finalizados" (fica com
--    quem atendeu). Se o cliente escrever de novo, ela volta para
--    "Aguardando" (sem responsável) e todos são avisados; se alguém da
--    equipe mandar mensagem por ela, reabre com essa pessoa.
--  * Transferir: para outro administrador ou atendente da empresa, com
--    uma observação opcional que vai no aviso de quem recebe. Transferir
--    uma conversa finalizada reabre o atendimento com quem recebeu.
-- =====================================================================

alter table public.private_chats
  add column if not exists closed_at timestamptz,
  add column if not exists closed_by uuid references public.profiles(id) on delete set null;
create index if not exists private_chats_closed_idx on public.private_chats (company_id, closed_at);

-- ------------------------------------------------ finalizar e reabrir
create or replace function public.finish_private_chat(p_chat uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  c public.private_chats%rowtype;
  v_me uuid := auth.uid();
begin
  if not public.private_chat_visible(p_chat) then
    raise exception 'Conversa não encontrada.';
  end if;
  select * into c from public.private_chats where id = p_chat;
  if c.closed_at is not null then
    return;
  end if;
  if c.assigned_to is not null and c.assigned_to <> v_me and not public.private_sees_all() then
    raise exception 'Só o responsável ou um administrador finaliza este atendimento.' using errcode = '42501';
  end if;
  update public.private_chats
     set closed_at = now(), closed_by = v_me, unread_count = 0,
         assigned_to = coalesce(assigned_to, v_me), assigned_at = coalesce(assigned_at, now())
   where id = p_chat;
end;
$$;
revoke all on function public.finish_private_chat(uuid) from public, anon;
grant execute on function public.finish_private_chat(uuid) to authenticated;

create or replace function public.reopen_private_chat(p_chat uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.private_chat_visible(p_chat) then
    raise exception 'Conversa não encontrada.';
  end if;
  update public.private_chats
     set closed_at = null, closed_by = null, assigned_to = auth.uid(), assigned_at = now()
   where id = p_chat and closed_at is not null;
end;
$$;
revoke all on function public.reopen_private_chat(uuid) from public, anon;
grant execute on function public.reopen_private_chat(uuid) to authenticated;

-- cliente escreveu numa conversa finalizada: volta para "Aguardando" (antes do aviso, que então vai
-- para todos). Mensagens antigas da sincronização não reabrem.
create or replace function public.private_messages_reopen()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not new.from_me then
    update public.private_chats
       set closed_at = null, closed_by = null, assigned_to = null, assigned_at = null
     where id = new.chat_id and closed_at is not null and new.sent_at > closed_at;
  end if;
  return new;
end;
$$;
drop trigger if exists private_messages_reopen on public.private_messages;
create trigger private_messages_reopen before insert on public.private_messages
  for each row execute function public.private_messages_reopen();

-- envio pelo painel: na conversa sem responsável assume; na finalizada, reabre com quem enviou
create or replace function public.private_outgoing_owner()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid;
begin
  if auth.uid() is null then
    return new;                                   -- worker / sistema
  end if;
  if not public.private_chat_visible(new.chat_id) then
    select assigned_to into v_owner from public.private_chats where id = new.chat_id;
    raise exception 'Esta conversa está com %. Peça para transferir para você.', public.user_display_name(v_owner)
      using errcode = '42501';
  end if;
  update public.private_chats set assigned_to = auth.uid(), assigned_at = now()
   where id = new.chat_id and assigned_to is null;
  update public.private_chats set closed_at = null, closed_by = null, assigned_to = auth.uid(), assigned_at = now()
   where id = new.chat_id and closed_at is not null;
  return new;
end;
$$;

-- ------------------------------------------------ transferir (com observação opcional)
drop function if exists public.assign_private_chat(uuid, uuid);
create or replace function public.assign_private_chat(p_chat uuid, p_user uuid, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  c public.private_chats%rowtype;
  v_me uuid := auth.uid();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public.private_chat_visible(p_chat) then
    raise exception 'Conversa não encontrada.';
  end if;
  select * into c from public.private_chats where id = p_chat;
  -- sem responsável: qualquer um assume (ou passa para alguém); com responsável: ele ou um administrador
  if c.assigned_to is not null and c.assigned_to <> v_me and not public.private_sees_all() then
    raise exception 'Só o responsável ou um administrador muda o responsável desta conversa.' using errcode = '42501';
  end if;
  if p_user is not null and not exists (
       select 1 from public.profiles p
        where p.id = p_user and p.company_id = c.company_id and p.active
          and (p.platform_admin or p.role in ('admin', 'agent'))) then
    raise exception 'Escolha um administrador ou atendente ativo da empresa.';
  end if;
  if p_user is not distinct from c.assigned_to and c.closed_at is null then
    return;
  end if;
  -- transferir uma conversa finalizada reabre o atendimento com quem recebeu
  update public.private_chats
     set assigned_to = p_user, assigned_at = case when p_user is null then null else now() end,
         closed_at = null, closed_by = null
   where id = p_chat;
  -- quem recebeu a conversa de outra pessoa é avisado
  if p_user is not null and p_user <> v_me then
    perform public.queue_push(
      c.company_id, 'private', 'users',
      '💬 Conversa transferida para você',
      coalesce(nullif(btrim(c.name), ''), c.phone, 'Conversa privada') || ' · por ' || public.user_display_name(v_me)
        || coalesce(E'\n' || left(v_note, 160), ''),
      '/private?c=' || c.id, null, array[p_user], 'private:' || c.id, null);
  end if;
end;
$$;
revoke all on function public.assign_private_chat(uuid, uuid, text) from public, anon;
grant execute on function public.assign_private_chat(uuid, uuid, text) to authenticated;

-- quem pode receber uma conversa (para o "Transferir"), com o e-mail para diferenciar nomes repetidos
create or replace function public.private_chat_agents()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', public.user_display_name(p.id), 'email', p.email)
                            order by lower(public.user_display_name(p.id))), '[]'::jsonb)
    from public.profiles p
   where public.can_use_private_chats() and p.company_id = public.current_company_id() and p.active
     and (p.platform_admin or p.role in ('admin', 'agent'))
$$;
grant execute on function public.private_chat_agents() to authenticated;
$mig0119$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0120_private_alert_settings.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0120', $mig0120$
-- =====================================================================
-- Avisos das conversas privadas com configuração própria.
--
--  * Configurações › Monitoramento › Avisos em tela e voz › Conversas
--    privadas (administradores):
--    - aviso das conversas que o usuário está atendendo;
--    - aviso das conversas aguardando atendimento (antes seguia o aviso
--      de mensagem nova dos grupos);
--    - som e voz próprios do privado.
--  * Tudo começa ligado. A notificação no celular continua em Meu perfil
--    (cada usuário).
-- =====================================================================

alter table public.app_settings
  add column if not exists private_alert_mine boolean not null default true,
  add column if not exists private_alert_queue boolean not null default true,
  add column if not exists private_alert_sound boolean not null default true,
  add column if not exists private_alert_voice boolean not null default true;
$mig0120$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0121_instance_sector.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0121', $mig0121$
-- =====================================================================
-- Setor do número de WhatsApp conectado.
--
--  * Cada número conectado pode ter um setor (Configurações › WhatsApp).
--  * Conversas privadas que chegam por um número com setor: as que
--    aguardam atendimento só aparecem (e só avisam) para quem é do setor;
--    quem não é do setor só vê a conversa se ela for transferida para ele.
--    Administradores veem todas. Número sem setor: como antes (todos).
--  * Na tela de conversas privadas, filtro por setor.
--  * Iniciar conversa: usa o número do setor do usuário.
-- =====================================================================

alter table public.whatsapp_instances
  add column if not exists sector_id uuid references public.sectors(id) on delete set null;

-- o usuário pode atender as conversas que aguardam neste número? (sem setor: todos; com setor: quem é do setor)
create or replace function public.private_instance_ok(p_instance uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select i.sector_id is null
        or exists (select 1 from public.sector_members m where m.sector_id = i.sector_id and m.user_id = auth.uid())
      from public.whatsapp_instances i where i.id = p_instance), true)
$$;
revoke all on function public.private_instance_ok(uuid) from public, anon;
grant execute on function public.private_instance_ok(uuid) to authenticated;

create or replace function public.private_chat_visible(p_chat uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.can_use_private_chats() and exists (
    select 1 from public.private_chats c
     where c.id = p_chat and c.company_id = public.current_company_id()
       and (c.assigned_to = auth.uid() or public.private_sees_all()
            or (c.assigned_to is null and public.private_instance_ok(c.instance_id))))
$$;

drop policy if exists private_chats_read on public.private_chats;
create policy private_chats_read on public.private_chats for select
  using ((select public.can_use_private_chats()) and company_id = (select public.current_company_id())
         and (assigned_to = (select auth.uid()) or (select public.private_sees_all())
              or (assigned_to is null and public.private_instance_ok(instance_id))));

-- setor de um número (administradores)
create or replace function public.set_instance_sector(p_instance uuid, p_sector uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores mudam o setor do número.' using errcode = '42501';
  end if;
  if p_sector is not null and not exists (select 1 from public.sectors where id = p_sector and company_id = public.current_company_id()) then
    raise exception 'Setor não encontrado.';
  end if;
  update public.whatsapp_instances set sector_id = p_sector where id = p_instance and company_id = public.current_company_id();
  if not found then
    raise exception 'Conexão não encontrada.';
  end if;
end;
$$;
revoke all on function public.set_instance_sector(uuid, uuid) from public, anon;
grant execute on function public.set_instance_sector(uuid, uuid) to authenticated;

-- iniciar conversa: pelo número do setor do usuário
create or replace function public.start_private_chat(p_jid text default null, p_phone text default null, p_name text default null)
returns public.private_chats language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_instance uuid;
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_jid text := nullif(btrim(coalesce(p_jid, '')), '');
  v_contact public.wa_contacts%rowtype;
  v_row public.private_chats;
begin
  if not public.can_use_private_chats() then
    raise exception 'As conversas privadas não estão liberadas para você nesta empresa.' using errcode = '42501';
  end if;
  -- o número do setor do usuário (0121), mesmo desconectado (a mensagem sai quando ele voltar, e não
  -- por outro número); depois um sem setor; conectado antes de desconectado
  select i.id into v_instance from public.whatsapp_instances i
   where i.company_id = v_company
   order by (i.sector_id is not null and exists (select 1 from public.sector_members m
                                                  where m.sector_id = i.sector_id and m.user_id = auth.uid())) desc,
            (i.sector_id is null) desc, (i.status = 'connected') desc, i.created_at
   limit 1;
  if v_instance is null then
    raise exception 'Conecte um WhatsApp em Configurações › WhatsApp.';
  end if;
  if v_jid is null then
    if length(v_phone) between 10 and 11 then
      v_phone := '55' || v_phone;              -- DDD + número: Brasil
    end if;
    if length(v_phone) < 12 or length(v_phone) > 15 then
      raise exception 'Informe o número com DDD (e o código do país, se não for do Brasil).';
    end if;
    v_jid := v_phone || '@s.whatsapp.net';
    -- número digitado: o nome salvo na agenda (com ou sem o 9 do celular)
    select * into v_contact from public.wa_contacts
     where instance_id = v_instance and public.phone_key(phone) = public.phone_key(v_phone)
     order by (name is not null) desc limit 1;
  else
    select * into v_contact from public.wa_contacts where instance_id = v_instance and jid = v_jid;
    if v_contact.name is null and v_contact.phone is not null then
      select coalesce(v_contact.name, w.name) into v_contact.name from public.wa_contacts w
       where w.instance_id = v_instance and w.name is not null and public.phone_key(w.phone) = public.phone_key(v_contact.phone)
       limit 1;
    end if;
    v_phone := coalesce(v_contact.phone, nullif(split_part(v_jid, '@', 1), ''));
    if v_jid like '%@lid' and v_contact.phone is null then
      v_phone := null;
    end if;
  end if;

  insert into public.private_chats (instance_id, company_id, jid, phone, name)
  values (v_instance, v_company, v_jid, v_phone,
          coalesce(nullif(btrim(p_name), ''), v_contact.name, v_contact.notify))
  on conflict (instance_id, jid) do update
    set name = coalesce(public.private_chats.name, excluded.name),
        phone = coalesce(public.private_chats.phone, excluded.phone)
  returning * into v_row;
  -- quem inicia a conversa fica com ela; a de outro usuário só o administrador abre
  if v_row.assigned_to is null then
    update public.private_chats set assigned_to = auth.uid(), assigned_at = now()
     where id = v_row.id returning * into v_row;
  elsif v_row.assigned_to <> auth.uid() and not public.private_sees_all() then
    raise exception 'Esta conversa está com %. Peça para transferir para você.', public.user_display_name(v_row.assigned_to);
  end if;
  return v_row;
end;
$$
;
revoke all on function public.start_private_chat(text, text, text) from public, anon;
grant execute on function public.start_private_chat(text, text, text) to authenticated;

-- aviso no celular da conversa que aguarda num número com setor: só para o setor
create or replace function public.private_messages_push()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  c public.private_chats%rowtype;
  v_sector uuid;
  v_title text;
  v_body text;
begin
  if new.from_me or new.sent_at < now() - interval '10 minutes' then
    return new;
  end if;
  select * into c from public.private_chats where id = new.chat_id;
  if not coalesce((select private_chats_enabled from public.companies where id = new.company_id), false) then
    return new;
  end if;
  v_title := '💬 ' || coalesce(nullif(btrim(c.name), ''), nullif(btrim(new.sender_name), ''), c.phone, 'Conversa privada');
  v_body := case new.message_type when 'text' then left(coalesce(new.body, ''), 160)
                                  when 'audio' then '🎤 Áudio' when 'image' then '📷 Imagem'
                                  when 'document' then '📄 Documento' when 'video' then '🎬 Vídeo'
                                  else coalesce(left(new.body, 160), 'Nova mensagem') end;
  select sector_id into v_sector from public.whatsapp_instances where id = c.instance_id;
  if c.assigned_to is null and v_sector is not null then
    -- número com setor (0121): só quem é do setor e usa o privado
    perform public.queue_push(new.company_id, 'private', 'users', v_title, v_body,
      '/private?c=' || new.chat_id, null,
      array(select p.id from public.sector_members m join public.profiles p on p.id = m.user_id
             where m.sector_id = v_sector and p.active and (p.platform_admin or p.role in ('admin', 'agent'))),
      'private:' || new.chat_id);
  elsif c.assigned_to is null then
    perform public.queue_push(new.company_id, 'private', 'private', v_title, v_body,
      '/private?c=' || new.chat_id, null, '{}', 'private:' || new.chat_id);
  else
    perform public.queue_push(new.company_id, 'private', 'users', v_title, v_body,
      '/private?c=' || new.chat_id, null, array[c.assigned_to], 'private:' || new.chat_id);
  end if;
  return new;
end;
$$;
$mig0121$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0122_groups_follow_instance_sector.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0122', $mig0122$
-- =====================================================================
-- Grupos no setor do número de WhatsApp.
--
--  * Grupo novo entra no setor do número pelo qual chegou (0121); número
--    sem setor: o setor padrão da empresa, como antes.
--  * Ao escolher o setor de um número, os grupos dele que estão no setor
--    padrão (ou sem setor, ou no setor anterior do número) passam para o
--    setor escolhido. Grupo colocado à mão em outro setor fica onde está.
--  * Os números que já têm setor levam agora os seus grupos que estão no
--    setor padrão.
-- =====================================================================

create or replace function public.groups_default_sector()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.sector_id is null then
    select coalesce(
             (select i.sector_id from public.whatsapp_instances i where i.id = new.instance_id),
             (select s.default_sector_id from public.app_settings s where s.company_id = new.company_id))
      into new.sector_id;
  end if;
  return new;
end;
$$;

drop function if exists public.set_instance_sector(uuid, uuid);
-- devolve quantos grupos foram para o setor
create or replace function public.set_instance_sector(p_instance uuid, p_sector uuid)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_old uuid;
  v_default uuid;
  v_moved int := 0;
begin
  if not public.is_admin() then
    raise exception 'Só administradores mudam o setor do número.' using errcode = '42501';
  end if;
  if p_sector is not null and not exists (select 1 from public.sectors where id = p_sector and company_id = v_company) then
    raise exception 'Setor não encontrado.';
  end if;
  select sector_id into v_old from public.whatsapp_instances where id = p_instance and company_id = v_company;
  if not found then
    raise exception 'Conexão não encontrada.';
  end if;
  update public.whatsapp_instances set sector_id = p_sector where id = p_instance;
  if p_sector is not null then
    select default_sector_id into v_default from public.app_settings where company_id = v_company;
    perform set_config('app.system_notice', 'on', true);
    update public.groups g set sector_id = p_sector
     where g.instance_id = p_instance and g.company_id = v_company
       and (g.sector_id is null or g.sector_id = v_default or g.sector_id = v_old)
       and g.sector_id is distinct from p_sector;
    get diagnostics v_moved = row_count;
    perform set_config('app.system_notice', 'off', true);
  end if;
  return v_moved;
end;
$$;
revoke all on function public.set_instance_sector(uuid, uuid) from public, anon;
grant execute on function public.set_instance_sector(uuid, uuid) to authenticated;

-- números que já têm setor: os grupos deles que estão no setor padrão (ou sem setor) vão para o setor do número
do $$
begin
  perform set_config('app.system_notice', 'on', true);
  update public.groups g set sector_id = i.sector_id
    from public.whatsapp_instances i
    left join public.app_settings s on s.company_id = i.company_id
   where g.instance_id = i.id and i.sector_id is not null
     and (g.sector_id is null or g.sector_id = s.default_sector_id)
     and g.sector_id is distinct from i.sector_id;
  perform set_config('app.system_notice', 'off', true);
end $$;
$mig0122$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0123_first_access_password.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0123', $mig0123$
-- 0123: troca de senha no primeiro acesso.
-- Quem entra com a senha inicial (cadastrada pelo administrador) ou com uma senha gerada por ele é
-- levado a definir a própria senha antes de usar o sistema. Usuários que já existiam não são afetados.

alter table public.profiles add column if not exists must_change_password boolean not null default false;

-- o próprio usuário limpa a marca depois de trocar a senha
create or replace function public.password_changed()
returns void language sql security definer set search_path = public as $$
  update public.profiles set must_change_password = false where id = auth.uid() and must_change_password;
$$;
revoke all on function public.password_changed() from public, anon;
grant execute on function public.password_changed() to authenticated;
$mig0123$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0124_private_queue_for_all.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0124', $mig0124$
-- =====================================================================
-- Conversas privadas aguardando atendimento: para todos os usuários.
--
--  * A conversa que aguarda (sem responsável) aparece e avisa para todos
--    que usam o privado, qualquer que seja o setor do número (0121).
--  * Depois que alguém assume, continua só com o responsável (e os
--    administradores), como antes.
--  * O setor do número segue valendo para o filtro da tela, para o número
--    usado ao iniciar conversa e para os grupos.
-- =====================================================================

-- usada nas regras de acesso (0121): a que aguarda é de todos
create or replace function public.private_instance_ok(p_instance uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select true
$$;
revoke all on function public.private_instance_ok(uuid) from public, anon;
grant execute on function public.private_instance_ok(uuid) to authenticated;

-- aviso no celular: a que aguarda vai para todos do privado; a assumida, para o responsável
create or replace function public.private_messages_push()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  c public.private_chats%rowtype;
  v_title text;
  v_body text;
begin
  if new.from_me or new.sent_at < now() - interval '10 minutes' then
    return new;
  end if;
  select * into c from public.private_chats where id = new.chat_id;
  if not coalesce((select private_chats_enabled from public.companies where id = new.company_id), false) then
    return new;
  end if;
  v_title := '💬 ' || coalesce(nullif(btrim(c.name), ''), nullif(btrim(new.sender_name), ''), c.phone, 'Conversa privada');
  v_body := case new.message_type when 'text' then left(coalesce(new.body, ''), 160)
                                  when 'audio' then '🎤 Áudio' when 'image' then '📷 Imagem'
                                  when 'document' then '📄 Documento' when 'video' then '🎬 Vídeo'
                                  else coalesce(left(new.body, 160), 'Nova mensagem') end;
  if c.assigned_to is null then
    perform public.queue_push(new.company_id, 'private', 'private', v_title, v_body,
      '/private?c=' || new.chat_id, null, '{}', 'private:' || new.chat_id);
  else
    perform public.queue_push(new.company_id, 'private', 'users', v_title, v_body,
      '/private?c=' || new.chat_id, null, array[c.assigned_to], 'private:' || new.chat_id);
  end if;
  return new;
end;
$$;
$mig0124$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0125_private_phone_signature_owner.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0125', $mig0125$
-- =====================================================================
-- Conversa privada respondida direto pelo WhatsApp (celular / WhatsApp
-- Web) com a assinatura "*Nome:*" no começo: fica com o usuário do
-- sistema que tem esse nome, como se tivesse respondido pelo painel.
--
--  * Só a conversa sem responsável (aguardando) ou a finalizada (reabre).
--  * O nome é o do usuário no sistema (nome completo; ou só o primeiro
--    nome, se for de um usuário só). Nome que não bate, ou que bate com
--    mais de um usuário: a conversa continua como está.
--  * Mensagem sem assinatura: não há como saber quem enviou.
-- =====================================================================

-- o usuário da empresa que assina com este nome (null se nenhum ou mais de um)
create or replace function public.private_signer(p_company uuid, p_body text)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  v_name text := lower(btrim((regexp_match(coalesce(p_body, ''), '^\s*\*([^*\n]{2,80}):\*'))[1]));
  v_ids uuid[];
begin
  if v_name is null or v_name = '' then
    return null;
  end if;
  select array_agg(p.id) into v_ids from public.profiles p
   where p.company_id = p_company and p.active and (p.platform_admin or p.role in ('admin', 'agent'))
     and lower(btrim(public.user_display_name(p.id))) = v_name;
  if coalesce(array_length(v_ids, 1), 0) = 0 then
    -- só o primeiro nome ("*Lurian:*")
    select array_agg(p.id) into v_ids from public.profiles p
     where p.company_id = p_company and p.active and (p.platform_admin or p.role in ('admin', 'agent'))
       and lower(split_part(btrim(public.user_display_name(p.id)), ' ', 1)) = v_name;
  end if;
  return case when array_length(v_ids, 1) = 1 then v_ids[1] end;
end;
$$;
revoke all on function public.private_signer(uuid, text) from public, anon, authenticated;

create or replace function public.private_messages_signer_owner()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_user uuid;
begin
  if not new.from_me or auth.uid() is not null then
    return new;                                   -- só o que o worker registra
  end if;
  if not exists (select 1 from public.private_chats c
                  where c.id = new.chat_id
                    and ((c.assigned_to is null and c.closed_at is null) or (c.closed_at is not null and new.sent_at > c.closed_at))) then
    return new;
  end if;
  v_user := public.private_signer(new.company_id, new.body);
  if v_user is null then
    return new;
  end if;
  update public.private_chats
     set assigned_to = v_user, assigned_at = now(), closed_at = null, closed_by = null
   where id = new.chat_id
     and ((assigned_to is null and closed_at is null) or (closed_at is not null and new.sent_at > closed_at));
  return new;
end;
$$;
drop trigger if exists private_messages_signer_owner on public.private_messages;
create trigger private_messages_signer_owner after insert on public.private_messages
  for each row execute function public.private_messages_signer_owner();

-- as que estão aguardando agora: a última mensagem da empresa, se assinada por um usuário
update public.private_chats c
   set assigned_to = s.user_id, assigned_at = now()
  from (select distinct on (m.chat_id) m.chat_id, public.private_signer(m.company_id, m.body) as user_id
          from public.private_messages m
          join public.private_chats pc on pc.id = m.chat_id and pc.assigned_to is null and pc.closed_at is null
         where m.from_me
         order by m.chat_id, m.sent_at desc) s
 where c.id = s.chat_id and s.user_id is not null and c.assigned_to is null and c.closed_at is null;
$mig0125$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0126_private_signer_accents.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0126', $mig0126$
-- =====================================================================
-- Assinatura "*Nome:*" (0125): o nome bate sem diferenciar acentos,
-- maiúsculas e espaços ("*Pâmela Coimbra:*" = usuário "Pamela  Coimbra").
-- As conversas que estão aguardando são conferidas de novo.
-- =====================================================================

create or replace function public.private_name_key(p text)
returns text language sql immutable set search_path = public as $$
  select nullif(regexp_replace(translate(lower(btrim(coalesce(p, ''))),
           'áàâãäåéèêëíìîïóòôõöúùûüçñý', 'aaaaaaeeeeiiiiooooouuuucny'), '\s+', ' ', 'g'), '')
$$;

create or replace function public.private_signer(p_company uuid, p_body text)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  v_name text := public.private_name_key((regexp_match(coalesce(p_body, ''), '^\s*\*\s*([^*\n]{2,80}):\s*\*'))[1]);
  v_ids uuid[];
begin
  if v_name is null then
    return null;
  end if;
  select array_agg(p.id) into v_ids from public.profiles p
   where p.company_id = p_company and p.active and (p.platform_admin or p.role in ('admin', 'agent'))
     and public.private_name_key(public.user_display_name(p.id)) = v_name;
  if coalesce(array_length(v_ids, 1), 0) = 0 then
    -- só o primeiro nome ("*Pâmela:*")
    select array_agg(p.id) into v_ids from public.profiles p
     where p.company_id = p_company and p.active and (p.platform_admin or p.role in ('admin', 'agent'))
       and split_part(public.private_name_key(public.user_display_name(p.id)), ' ', 1) = v_name;
  end if;
  return case when array_length(v_ids, 1) = 1 then v_ids[1] end;
end;
$$;
revoke all on function public.private_signer(uuid, text) from public, anon, authenticated;

-- as que estão aguardando agora: a última mensagem da empresa, se assinada por um usuário
update public.private_chats c
   set assigned_to = s.user_id, assigned_at = now()
  from (select distinct on (m.chat_id) m.chat_id, public.private_signer(m.company_id, m.body) as user_id
          from public.private_messages m
          join public.private_chats pc on pc.id = m.chat_id and pc.assigned_to is null and pc.closed_at is null
         where m.from_me
         order by m.chat_id, m.sent_at desc) s
 where c.id = s.chat_id and s.user_id is not null and c.assigned_to is null and c.closed_at is null;
$mig0126$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0127_private_signer_tolerant.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0127', $mig0127$
-- =====================================================================
-- Assinatura "*Nome:*" (0125/0126) mais tolerante ao jeito de escrever:
--   *Plinio Silva:*   *Plinio Silva*:   Plinio Silva:   * Plinio Silva :*
-- e com caracteres invisíveis no começo (alguns aparelhos e extensões do
-- WhatsApp Web colocam marcas de direção do texto antes da mensagem).
-- O nome continua tendo que ser o de um usuário do sistema; "Obs:" e
-- parecidos não batem com ninguém e não mudam nada.
-- =====================================================================

create or replace function public.private_signature(p_body text)
returns text language sql immutable set search_path = public as $$
  select public.private_name_key((regexp_match(coalesce(p_body, ''),
    '^[\s ​-‏‪-‮⁠﻿]*\*?\s*([^*\n:]{2,80})\*?\s*:\s*\*?'))[1])
$$;

create or replace function public.private_signer(p_company uuid, p_body text)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  v_name text := public.private_signature(p_body);
  v_ids uuid[];
begin
  if v_name is null then
    return null;
  end if;
  select array_agg(p.id) into v_ids from public.profiles p
   where p.company_id = p_company and p.active and (p.platform_admin or p.role in ('admin', 'agent'))
     and public.private_name_key(public.user_display_name(p.id)) = v_name;
  if coalesce(array_length(v_ids, 1), 0) = 0 then
    -- só o primeiro nome ("*Plinio:*")
    select array_agg(p.id) into v_ids from public.profiles p
     where p.company_id = p_company and p.active and (p.platform_admin or p.role in ('admin', 'agent'))
       and split_part(public.private_name_key(public.user_display_name(p.id)), ' ', 1) = v_name;
  end if;
  return case when array_length(v_ids, 1) = 1 then v_ids[1] end;
end;
$$;
revoke all on function public.private_signer(uuid, text) from public, anon, authenticated;

-- as que estão aguardando agora: a última mensagem da empresa, se assinada por um usuário
update public.private_chats c
   set assigned_to = s.user_id, assigned_at = now()
  from (select distinct on (m.chat_id) m.chat_id, public.private_signer(m.company_id, m.body) as user_id
          from public.private_messages m
          join public.private_chats pc on pc.id = m.chat_id and pc.assigned_to is null and pc.closed_at is null
         where m.from_me
         order by m.chat_id, m.sent_at desc) s
 where c.id = s.chat_id and s.user_id is not null and c.assigned_to is null and c.closed_at is null;
$mig0127$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0128_private_signer_all_users.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0128', $mig0128$
-- =====================================================================
-- Assinatura "*Nome:*" (0125-0127) para todos os usuários, sem precisar
-- acertar cadastro:
--
--  * vale qualquer usuário ativo da empresa (qualquer perfil);
--  * o nome pode ser o do usuário ou o da pessoa na equipe (Pessoas);
--  * nome completo ou abreviado: "*Elen Regert:*" encontra "Elen Leticia
--    Pergher Regert", e "*Elen Leticia Pergher Regert:*" encontra "Elen
--    Regert" (mesmo primeiro nome e os outros nomes contidos no do outro);
--  * só o primeiro nome, se for de um usuário só.
-- Se mais de um usuário servir, a conversa continua aguardando.
-- =====================================================================

-- os nomes de cada usuário ativo da empresa (o do usuário e o da pessoa na equipe), em palavras
create or replace function public.private_signer_names(p_company uuid)
returns table (id uuid, words text[]) language sql stable security definer set search_path = public as $$
  select distinct x.id, string_to_array(x.k, ' ')
    from (select p.id, public.private_name_key(public.user_display_name(p.id)) as k
            from public.profiles p where p.company_id = p_company and p.active
          union
          select p.id, public.private_name_key(t.name)
            from public.team_members t
            join public.profiles p on p.company_id = t.company_id and p.active and lower(p.email) = lower(t.user_email)
           where t.company_id = p_company) x
   where x.k is not null
$$;
revoke all on function public.private_signer_names(uuid) from public, anon, authenticated;

create or replace function public.private_signer(p_company uuid, p_body text)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  v_name text := public.private_signature(p_body);
  v_words text[];
  v_ids uuid[];
begin
  if v_name is null then
    return null;
  end if;
  v_words := string_to_array(v_name, ' ');

  -- 1) nome igual
  select array_agg(distinct id) into v_ids from public.private_signer_names(p_company) where words = v_words;
  -- 2) mesmo primeiro nome e um nome contido no outro (abreviado ou completo)
  if coalesce(array_length(v_ids, 1), 0) = 0 and array_length(v_words, 1) > 1 then
    select array_agg(distinct id) into v_ids from public.private_signer_names(p_company)
     where words[1] = v_words[1] and array_length(words, 1) > 1 and (words @> v_words or words <@ v_words);
  end if;
  -- 3) só o primeiro nome ("*Plinio:*")
  if coalesce(array_length(v_ids, 1), 0) = 0 and array_length(v_words, 1) = 1 then
    select array_agg(distinct id) into v_ids from public.private_signer_names(p_company) where words[1] = v_words[1];
  end if;
  return case when array_length(v_ids, 1) = 1 then v_ids[1] end;
end;
$$;
revoke all on function public.private_signer(uuid, text) from public, anon, authenticated;

-- as que estão aguardando agora: a última mensagem da empresa, se assinada por um usuário
update public.private_chats c
   set assigned_to = s.user_id, assigned_at = now()
  from (select distinct on (m.chat_id) m.chat_id, public.private_signer(m.company_id, m.body) as user_id
          from public.private_messages m
          join public.private_chats pc on pc.id = m.chat_id and pc.assigned_to is null and pc.closed_at is null
         where m.from_me
         order by m.chat_id, m.sent_at desc) s
 where c.id = s.chat_id and s.user_id is not null and c.assigned_to is null and c.closed_at is null;
$mig0128$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0129_general_sector_sees_all.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0129', $mig0129$
-- =====================================================================
-- Setor padrão ("Geral") vê tudo.
--
--  * Quem é do setor padrão da empresa (Configurações › Setores; sem setor
--    padrão definido, o setor chamado "Geral") vê os grupos de todos os
--    números conectados, com as permissões do setor padrão (demandas,
--    alertas), e todas as conversas privadas, inclusive as que estão com
--    outro usuário.
--  * Transferir/devolver a conversa de outro usuário continua sendo do
--    responsável ou de um administrador.
-- =====================================================================

-- o setor padrão da empresa
create or replace function public.general_sector_id(p_company uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(
    (select a.default_sector_id from public.app_settings a
       join public.sectors s on s.id = a.default_sector_id
      where a.company_id = p_company),
    (select s.id from public.sectors s where s.company_id = p_company and lower(btrim(s.name)) = 'geral' order by s.created_at limit 1))
$$;
revoke all on function public.general_sector_id(uuid) from public, anon;
grant execute on function public.general_sector_id(uuid) to authenticated;

-- o usuário é do setor padrão?
create or replace function public.in_general_sector()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.sector_members m
                  where m.user_id = auth.uid() and m.sector_id = public.general_sector_id(public.current_company_id()))
$$;
revoke all on function public.in_general_sector() from public, anon;
grant execute on function public.in_general_sector() to authenticated;

-- ------------------------------------------------ grupos
create or replace function public.visible_group_ids()
returns uuid[] language sql stable security definer set search_path = public as $$
  select case
    when not public.is_active_user() then '{}'::uuid[]
    when exists (select 1 from public.profiles where id = auth.uid() and role = 'agenda' and not platform_admin) then '{}'::uuid[]
    when public.is_admin() or public.in_general_sector() then
      coalesce((select array_agg(g.id) from public.groups g where g.company_id = public.current_company_id()), '{}')
    else coalesce((
      select array_agg(distinct x.id) from (
        select g.id
        from public.groups g
        join public.sector_members sm on sm.sector_id = g.sector_id and sm.user_id = auth.uid()
        where g.company_id = public.current_company_id()
        union all
        select unnest(public.my_responsible_group_ids())
      ) x), '{}')
  end
$$;

create or replace function public.has_group_permission(p_group_id uuid, p_permission text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.groups where id = p_group_id and company_id = public.current_company_id())
     and public.is_active_user()
     and (p_permission = 'view' or public.can_write())
     and (public.is_admin()
          -- responsável pelo grupo: vê, responde, cuida das demandas e dos alertas
          or (p_permission in ('view', 'reply', 'demands', 'alerts') and p_group_id = any(public.my_responsible_group_ids()))
          or exists (
       select 1
       from public.groups g
       join public.sectors s on s.id = g.sector_id
                             or s.id = public.general_sector_id(g.company_id)   -- setor padrão: todos os grupos (0129)
       join public.sector_members sm on sm.sector_id = s.id and sm.user_id = auth.uid()
       where g.id = p_group_id
         and case p_permission
               when 'view' then true
               when 'reply' then true  -- todos respondem nos grupos que veem (0094)
               when 'demands' then s.can_manage_demands
               when 'alerts' then s.can_handle_alerts
               else false
             end
     ))
$$;

create or replace function public.my_permissions()
returns jsonb language sql stable security definer set search_path = public as $$
  with grants as (
    -- cada grupo com as permissões dos meus setores (o setor padrão vale para todos os grupos, 0129)
    select g.id, s.can_reply, s.can_manage_demands, s.can_handle_alerts
      from public.groups g
      join public.sectors s on s.id = g.sector_id or s.id = public.general_sector_id(g.company_id)
      join public.sector_members sm on sm.sector_id = s.id and sm.user_id = auth.uid()
     where g.company_id = public.current_company_id()
  )
  select jsonb_build_object(
    'admin', public.is_admin(),
    'platform_admin', public.is_platform_admin(),
    'company_id', public.current_company_id(),
    'sectors', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'can_reply', s.can_reply,
                                          'can_manage_demands', s.can_manage_demands,
                                          'can_handle_alerts', s.can_handle_alerts) order by s.name)
      from public.sectors s join public.sector_members sm on sm.sector_id = s.id
      where sm.user_id = auth.uid() and s.company_id = public.current_company_id()), '[]'::jsonb),
    'reply_groups', coalesce((select jsonb_agg(distinct id) from grants where can_reply), '[]'::jsonb),
    'demand_groups', coalesce((select jsonb_agg(distinct id) from grants where can_manage_demands), '[]'::jsonb),
    'alert_groups', coalesce((select jsonb_agg(distinct id) from grants where can_handle_alerts), '[]'::jsonb)
  )
  where public.is_active_user()
$$;

-- ------------------------------------------------ conversas privadas
-- vê as conversas de todos: administradores e quem é do setor padrão
create or replace function public.private_sees_team()
returns boolean language sql stable security definer set search_path = public as $$
  select public.can_use_private_chats() and (public.is_admin() or public.in_general_sector())
$$;
revoke all on function public.private_sees_team() from public, anon;
grant execute on function public.private_sees_team() to authenticated;

create or replace function public.private_chat_visible(p_chat uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.can_use_private_chats() and exists (
    select 1 from public.private_chats c
     where c.id = p_chat and c.company_id = public.current_company_id()
       and (c.assigned_to = auth.uid() or public.private_sees_team()
            or (c.assigned_to is null and public.private_instance_ok(c.instance_id))))
$$;

drop policy if exists private_chats_read on public.private_chats;
create policy private_chats_read on public.private_chats for select
  using ((select public.can_use_private_chats()) and company_id = (select public.current_company_id())
         and (assigned_to = (select auth.uid()) or (select public.private_sees_team())
              or (assigned_to is null and public.private_instance_ok(instance_id))));
$mig0129$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0130_private_dashboard.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0130', $mig0130$
-- =====================================================================
-- Dashboard das conversas privadas (filtro "Grupos | Privado").
--
-- private_dashboard(de, até, usuário, só números) devolve os indicadores
-- no mesmo formato do dashboard dos grupos (cartões, gráfico e tabela),
-- calculados com as permissões de quem pede: cada um vê os números das
-- conversas que vê (a fila e as suas; administradores e o setor padrão,
-- todas).
--
--  * Tempo de resposta: da primeira mensagem do cliente que ficou sem
--    resposta até a primeira resposta da empresa (tempo corrido).
--  * Quem respondeu: quem enviou pelo sistema; enviado pelo celular, o
--    responsável pela conversa.
--  * Filtro de usuário: as conversas que estão ou estiveram com ele e as
--    respostas dele.
-- =====================================================================

-- nome de um usuário da mesma empresa (para as listas e tabelas do dashboard)
create or replace function public.company_user_name(p_user uuid)
returns text language sql stable security definer set search_path = public as $$
  select public.user_display_name(p_user)
   where exists (select 1 from public.profiles p where p.id = p_user and p.company_id = public.current_company_id())
$$;
revoke all on function public.company_user_name(uuid) from public, anon;
grant execute on function public.company_user_name(uuid) to authenticated;

create or replace function public.private_dashboard(
  p_from timestamptz, p_to timestamptz, p_user uuid default null, p_kpi_only boolean default false
)
returns jsonb language sql stable set search_path = public as $$
  with
  cfg as (
    select coalesce((select timezone from public.app_settings where company_id = public.current_company_id()), 'America/Sao_Paulo') as tz
  ),
  -- conversas que quem pede vê (RLS), com o filtro de usuário
  ch as materialized (
    select c.id, coalesce(nullif(btrim(c.name), ''), c.phone, 'Contato') as name, c.assigned_to, c.closed_at, c.closed_by,
           c.last_message_at
      from public.private_chats c
     where public.can_use_private_chats()
       and c.company_id = public.current_company_id()
       and (p_user is null or c.assigned_to = p_user or c.closed_by = p_user
            or exists (select 1 from public.private_outgoing o
                        where o.chat_id = c.id and o.created_by = p_user and o.created_at >= p_from and o.created_at < p_to))
  ),
  -- mensagens do período, com a anterior da mesma conversa
  msg as materialized (
    select m.id, m.chat_id, m.from_me, m.sent_at, m.wa_message_id,
           coalesce(lag(m.from_me) over (partition by m.chat_id order by m.sent_at),
                    (select p.from_me from public.private_messages p
                      where p.chat_id = m.chat_id and p.sent_at < p_from order by p.sent_at desc limit 1)) as prev_me
      from public.private_messages m
      join ch on ch.id = m.chat_id
     where m.sent_at >= p_from and m.sent_at < p_to
  ),
  -- quem enviou cada mensagem da empresa: pelo sistema, quem enviou; pelo celular, o responsável
  sent as materialized (
    select m.chat_id, m.sent_at,
           coalesce((select o.created_by from public.private_outgoing o
                      where o.chat_id = m.chat_id and o.wa_message_id = m.wa_message_id limit 1),
                    (select ch.assigned_to from ch where ch.id = m.chat_id)) as user_id
      from msg m
     where m.from_me
  ),
  -- mensagens do cliente no período que ficaram sem resposta até agora
  waits as materialized (
    select w.chat_id, w.sent_at
      from msg w
     where not w.from_me and coalesce(w.prev_me, true)
       and not exists (select 1 from public.private_messages x where x.chat_id = w.chat_id and x.from_me and x.sent_at >= w.sent_at)
  ),
  -- respostas do período (mensagem da empresa logo depois de mensagem do cliente): desde quando o cliente
  -- esperava (primeira mensagem dele depois da última resposta, mesmo antes do período) e quem respondeu
  answers as materialized (
    select r.chat_id, r.sent_at, s.user_id,
           extract(epoch from r.sent_at - (
             select min(x.sent_at) from public.private_messages x
              where x.chat_id = r.chat_id and not x.from_me and x.sent_at < r.sent_at
                and x.sent_at > coalesce((select max(y.sent_at) from public.private_messages y
                                           where y.chat_id = r.chat_id and y.from_me and y.sent_at < r.sent_at), '-infinity'))
           )::int as seconds
      from msg r
      join sent s on s.chat_id = r.chat_id and s.sent_at = r.sent_at
     where r.from_me and r.prev_me = false
       and (p_user is null or s.user_id = p_user)
  ),
  -- agora: sem resposta (última mensagem é do cliente) e na fila (sem responsável)
  pending as (
    select ch.id, ch.name, ch.assigned_to, l.sent_at as since
      from ch
      join lateral (select x.from_me, x.sent_at from public.private_messages x
                     where x.chat_id = ch.id order by x.sent_at desc limit 1) l on not l.from_me
     where ch.closed_at is null
  ),
  queue as (select ch.* from ch where ch.assigned_to is null and ch.closed_at is null and ch.last_message_at is not null),
  firsts as (
    select ch.id from ch
     where (select min(x.sent_at) from public.private_messages x where x.chat_id = ch.id) >= p_from
       and (select min(x.sent_at) from public.private_messages x where x.chat_id = ch.id) < p_to
  ),
  slots as (
    select s.t0, s.t1, s.x, s.hourly
      from cfg, public.ind_slots(jsonb_build_object('from', p_from, 'to', p_to, 'tz', cfg.tz)) s
  ),
  per_slot as (
    select s.t0, s.x, s.hourly,
           count(*) filter (where not m.from_me) as received,
           count(*) filter (where m.from_me) as sent,
           count(distinct m.chat_id) as chats
      from slots s
      cross join cfg
      left join msg m on m.sent_at at time zone cfg.tz >= s.t0 and m.sent_at at time zone cfg.tz < s.t1
     group by s.t0, s.x, s.hourly
  ),
  trend as (
    select jsonb_agg(jsonb_build_object('x', x, 'chats', chats, 'received', received, 'sent', sent) order by t0) as d,
           bool_or(hourly) as hourly
      from per_slot
  ),
  tot as (
    select (select count(distinct chat_id) from msg) as chats,
           (select count(*) from msg where not from_me) as received,
           (select count(*) from msg where from_me) as sent,
           (select round(avg(seconds)) from answers) as avg_reply,
           (select percentile_cont(0.5) within group (order by seconds) from answers) as median_reply,
           (select count(*) from answers) as answered,
           (select count(*) from waits) as unanswered,
           (select count(*) from ch where closed_at >= p_from and closed_at < p_to) as finished,
           (select count(*) from firsts) as new_contacts,
           (select count(*) from pending) as pending_now,
           (select count(*) from queue) as queue_now,
           (select count(*) from ch where assigned_to is not null and closed_at is null) as in_service
  ),
  kpi as (
    select jsonb_build_array(
      jsonb_build_object('key', 'priv_conversas', 'name', 'Conversas no período', 'block_key', 'priv_volume', 'block_name', 'Conversas privadas',
        'description', 'Conversas privadas com alguma mensagem no período', 'size', 1, 'has_details', false,
        'data', jsonb_build_object('visual', 'kpi', 'value', tot.chats, 'format', 'number', 'unit', 'conversas',
          'secondary', jsonb_build_array(jsonb_build_object('label', 'Novos contatos', 'value', tot.new_contacts, 'format', 'number')),
          'trend', jsonb_build_object('format', 'number', 'label', 'Conversas',
                     'data', (select jsonb_agg(jsonb_build_object('x', e->>'x', 'value', (e->>'chats')::int)) from trend, jsonb_array_elements(trend.d) e)))),
      jsonb_build_object('key', 'priv_recebidas', 'name', 'Mensagens recebidas', 'block_key', 'priv_volume', 'block_name', 'Conversas privadas',
        'description', 'Mensagens dos clientes no período', 'size', 1, 'has_details', false,
        'data', jsonb_build_object('visual', 'kpi', 'value', tot.received, 'format', 'number',
          'secondary', jsonb_build_array(jsonb_build_object('label', 'Enviadas pela empresa', 'value', tot.sent, 'format', 'number')),
          'trend', jsonb_build_object('format', 'number', 'label', 'Recebidas',
                     'data', (select jsonb_agg(jsonb_build_object('x', e->>'x', 'value', (e->>'received')::int)) from trend, jsonb_array_elements(trend.d) e)))),
      jsonb_build_object('key', 'priv_tempo_resposta', 'name', 'Tempo médio de resposta', 'block_key', 'priv_atendimento', 'block_name', 'Atendimento',
        'description', 'Da mensagem do cliente até a primeira resposta da empresa (tempo corrido)', 'size', 1, 'has_details', false,
        'data', jsonb_build_object('visual', 'kpi', 'value', tot.avg_reply, 'format', 'duration',
          'tone', case when tot.avg_reply is null then null when tot.avg_reply <= 900 then 'good' when tot.avg_reply <= 3600 then 'warning' else 'critical' end,
          'secondary', jsonb_build_array(
            jsonb_build_object('label', 'Mediana', 'value', round(tot.median_reply::numeric), 'format', 'duration'),
            jsonb_build_object('label', 'Respondidas', 'value', tot.answered, 'format', 'number')))),
      jsonb_build_object('key', 'priv_sem_resposta', 'name', 'Sem resposta agora', 'block_key', 'priv_atendimento', 'block_name', 'Atendimento',
        'description', 'Conversas abertas em que a última mensagem é do cliente', 'size', 1, 'has_details', false,
        'data', jsonb_build_object('visual', 'kpi', 'value', tot.pending_now, 'format', 'number', 'unit', 'conversas',
          'tone', case when tot.pending_now = 0 then 'good' when tot.pending_now <= 5 then 'warning' else 'critical' end,
          'list_size', 5, 'list_more', greatest(tot.pending_now - 20, 0),
          'list', coalesce((select jsonb_agg(jsonb_build_object('label', p.name,
                                     'sublabel', coalesce(public.company_user_name(p.assigned_to), 'Aguardando'),
                                     'detail', extract(epoch from now() - p.since)::int, 'detail_format', 'duration',
                                     'tone', case when now() - p.since > interval '1 hour' then 'critical' else null end) order by p.since)
                            from (select * from pending order by since limit 20) p), '[]'::jsonb))),
      jsonb_build_object('key', 'priv_fila', 'name', 'Aguardando atendimento', 'block_key', 'priv_atendimento', 'block_name', 'Atendimento',
        'description', 'Conversas sem responsável agora', 'size', 1, 'has_details', false,
        'data', jsonb_build_object('visual', 'kpi', 'value', tot.queue_now, 'format', 'number', 'unit', 'na fila',
          'tone', case when tot.queue_now = 0 then 'good' else 'warning' end,
          'secondary', jsonb_build_array(jsonb_build_object('label', 'Em atendimento', 'value', tot.in_service, 'format', 'number')))),
      jsonb_build_object('key', 'priv_finalizadas', 'name', 'Atendimentos finalizados', 'block_key', 'priv_atendimento', 'block_name', 'Atendimento',
        'description', 'Conversas finalizadas no período', 'size', 1, 'has_details', false,
        'data', jsonb_build_object('visual', 'kpi', 'value', tot.finished, 'format', 'number',
          'secondary', jsonb_build_array(jsonb_build_object('label', 'Clientes sem resposta no período', 'value', tot.unanswered, 'format', 'number'))))
    ) as items
    from tot
  ),
  charts as (
    select case when p_kpi_only then '[]'::jsonb else jsonb_build_array(
      jsonb_build_object('key', 'priv_volume_chart', 'name', 'Mensagens no período', 'block_key', 'priv_detalhes', 'block_name', 'Detalhes',
        'description', 'Mensagens recebidas dos clientes e enviadas pela empresa', 'size', 2, 'has_details', false,
        'data', jsonb_build_object('visual', case when trend.hourly then 'bars' else 'series' end, 'format', 'number',
          'series', jsonb_build_array(jsonb_build_object('key', 'received', 'label', 'Recebidas'),
                                      jsonb_build_object('key', 'sent', 'label', 'Enviadas')),
          'data', coalesce((select jsonb_agg(jsonb_build_object('x', e->>'x', 'label', e->>'x', 'received', (e->>'received')::int,
                                                                'sent', (e->>'sent')::int)) from jsonb_array_elements(trend.d) e), '[]'::jsonb))),
      jsonb_build_object('key', 'priv_atendentes', 'name', 'Atendimento por usuário', 'block_key', 'priv_detalhes', 'block_name', 'Detalhes',
        'description', 'Conversas, respostas e tempo de resposta de cada usuário no período', 'size', 3, 'has_details', false,
        'data', jsonb_build_object('visual', 'table',
          'columns', jsonb_build_array(
            jsonb_build_object('key', 'user', 'label', 'Usuário'),
            jsonb_build_object('key', 'chats', 'label', 'Conversas', 'format', 'number', 'align', 'right', 'bar', true),
            jsonb_build_object('key', 'sent', 'label', 'Mensagens enviadas', 'format', 'number', 'align', 'right'),
            jsonb_build_object('key', 'avg_reply', 'label', 'Tempo médio de resposta', 'format', 'duration', 'align', 'right'),
            jsonb_build_object('key', 'finished', 'label', 'Finalizadas', 'format', 'number', 'align', 'right'),
            jsonb_build_object('key', 'open_now', 'label', 'Em atendimento agora', 'format', 'number', 'align', 'right')),
          'rows', coalesce((
            select jsonb_agg(jsonb_build_object('user', public.company_user_name(u.user_id), 'chats', u.chats, 'sent', u.sent,
                                                'avg_reply', u.avg_reply, 'finished', u.finished, 'open_now', u.open_now)
                             order by u.chats desc, u.sent desc)
              from (
                select x.user_id,
                       (select count(distinct s.chat_id) from sent s where s.user_id = x.user_id) as chats,
                       (select count(*) from sent s where s.user_id = x.user_id) as sent,
                       (select round(avg(a.seconds)) from answers a where a.user_id = x.user_id) as avg_reply,
                       (select count(*) from ch where ch.closed_by = x.user_id and ch.closed_at >= p_from and ch.closed_at < p_to) as finished,
                       (select count(*) from ch where ch.assigned_to = x.user_id and ch.closed_at is null) as open_now
                  from (select user_id from sent union select assigned_to from ch where closed_at is null
                        union select closed_by from ch where closed_at >= p_from and closed_at < p_to) x
                 where x.user_id is not null and (p_user is null or x.user_id = p_user)
              ) u), '[]'::jsonb)))
    ) end as items
    from trend
  )
  select kpi.items || charts.items from kpi, charts
$$;
revoke all on function public.private_dashboard(timestamptz, timestamptz, uuid, boolean) from public, anon;
grant execute on function public.private_dashboard(timestamptz, timestamptz, uuid, boolean) to authenticated;
$mig0130$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0131_dashboard_speed_2.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0131', $mig0131$
-- =====================================================================
-- Dashboard e Painel de grupos mais rápidos (volume alto de mensagens).
--
-- Medido com ~50 mil mensagens de grupo (30 dias no dashboard):
--  * reply_signal (classifica cada mensagem do cliente: pergunta, pedido,
--    agradecimento...) levava ~0,4 ms por mensagem: 3,5 s só nas
--    conversas. Agora em plpgsql, normalizando o texto uma vez e só
--    testando as palavras (sem procurar qual delas bateu): ~14x mais
--    rápido, mesmo resultado.
--  * team_close_kind: o mesmo.
--  * ind_responses (respostas da equipe com o tempo em horário comercial)
--    era recalculada por cada indicador que a usa (e, dentro da consulta,
--    mais de uma vez): agora é calculada uma vez por carregamento e
--    reaproveitada, como as conversas (0115).
-- =====================================================================

create or replace function public.reply_signal(p_body text, p_type text, p jsonb)
returns text language plpgsql immutable set search_path = public as $$
declare
  n text;
  pat text;
begin
  if p_type in ('sticker', 'reaction') then
    return 'closing';
  end if;
  if p_type = 'audio' then
    return 'audio';
  end if;
  if nullif(btrim(coalesce(p_body, '')), '') is null then
    return case when p_type in ('image', 'video', 'document') then 'media' else 'plain' end;
  end if;
  n := public.norm_text(btrim(p_body));
  pat := public.kw_pattern(p->'urgent_keywords');
  if pat is not null and n ~ pat then
    return 'urgent';
  end if;
  if p_body ~ '[?¿]'
     or n ~ ('^(quem|qual|quais|quando|onde|como|quanto|quantos|quantas|por que|porque|pq|'
             || 'sera que|alguem|voces|vcs|tem como|teria como|consegue|conseguem|poderia|poderiam|pode(?! deixar)|podem|'
             || 'da pra|da para|e possivel|seria possivel|existe|ha como|tem previsao)([^[:alnum:]]|$)') then
    return 'question';
  end if;
  pat := public.kw_pattern(p->'request_keywords');
  if pat is not null and n ~ pat then
    return 'request';
  end if;
  if n ~ ('^(bom dia|boa tarde|boa noite|oi+|ola|opa|e ai|salve|oie)'
          || '([ ,!.]+(pessoal|a todos|todos|gente|galera|tudo bem|tudo bom|como vai))*[ !.,]*$') then
    return 'greeting';
  end if;
  pat := public.kw_pattern(p->'closing_keywords');
  if pat is not null and n ~ pat and length(btrim(p_body)) <= 80 then
    return 'closing';
  end if;
  -- só emojis/pontuação
  if p_body !~ '[[:alnum:]]' then
    return 'closing';
  end if;
  -- risadas
  if n ~ '^((k|ha|he|hi|rs|ks)+[ !.]*)+$' then
    return 'social';
  end if;
  return 'plain';
end;
$$;

create or replace function public.team_close_kind(p_body text, p jsonb)
returns text language plpgsql immutable set search_path = public as $$
declare
  n text;
  pat text;
begin
  if nullif(btrim(coalesce(p_body, '')), '') is null then
    return null;
  end if;
  n := public.norm_text(p_body);
  pat := public.kw_pattern(p->'commitment_keywords');
  if pat is not null and n ~ pat then
    return 'compromisso';
  end if;
  pat := public.kw_pattern(p->'team_closing_keywords');
  if pat is not null and n ~ pat then
    return 'encerramento';
  end if;
  return null;
end;
$$;

-- ------------------------------------------------ respostas da equipe: uma vez por carregamento
-- o cálculo de antes, com outro nome
create or replace function public.ind_responses_calc(f jsonb)
returns table (
  id uuid, group_id uuid, group_name text, responder text, team_member_id uuid, sent_at timestamptz,
  response_time_seconds int, business_seconds int, sla_seconds int, client_name text, question text,
  asked_at timestamptz, asked_in_business boolean
)
language sql stable set search_path = public
as $$
  select r.id, r.group_id, r.group_name,
         coalesce(tm.name, r.sender_name, case when r.from_me then 'Número conectado' end, 'Equipe'),
         r.team_member_id, r.sent_at, r.response_time_seconds,
         public.business_seconds(r.sent_at - make_interval(secs => r.response_time_seconds), r.sent_at, f),
         r.sla_seconds,
         coalesce(q.sender_name, q.sender_phone, 'Cliente'), q.body,
         r.sent_at - make_interval(secs => r.response_time_seconds),
         public.is_business_time(r.sent_at - make_interval(secs => r.response_time_seconds), f)
  from public.ind_scope(f) r
  left join public.team_members tm on tm.id = r.team_member_id
  left join public.messages q on q.id = r.answered_message_id
  where r.from_team and r.response_time_seconds is not null
    and ((f->>'member_id') is null or r.team_member_id = (f->>'member_id')::uuid)
$$;

create or replace function public.ind_responses(f jsonb)
returns table (
  id uuid, group_id uuid, group_name text, responder text, team_member_id uuid, sent_at timestamptz,
  response_time_seconds int, business_seconds int, sla_seconds int, client_name text, question text,
  asked_at timestamptz, asked_in_business boolean
)
language plpgsql stable set search_path = public as $$
declare
  -- guardada só durante o carregamento (transação) de quem pediu
  v_key text := 'mgresp.k' || md5(f::text || '|' || coalesce(auth.uid()::text, ''));
  v text := current_setting(v_key, true);
begin
  if v is null or v = '' then
    select coalesce(jsonb_agg(to_jsonb(c)), '[]'::jsonb)::text into v from public.ind_responses_calc(f) c;
    perform set_config(v_key, v, true);
  end if;
  return query
    select * from jsonb_to_recordset(v::jsonb) as x(
      id uuid, group_id uuid, group_name text, responder text, team_member_id uuid, sent_at timestamptz,
      response_time_seconds int, business_seconds int, sla_seconds int, client_name text, question text,
      asked_at timestamptz, asked_in_business boolean);
end;
$$;

-- ------------------------------------------------ "SLA só no horário comercial": lido uma vez por carregamento
-- (nos indicadores ela entra no cálculo de cada resposta; lida a cada linha, eram ~0,5 ms por resposta)
create or replace function public.sla_business_time_only()
returns boolean language plpgsql stable set search_path = public as $$
declare
  v_key text := 'mgsla.u' || replace(coalesce(auth.uid()::text, 'x'), '-', '');
  v text := current_setting(v_key, true);
begin
  if v is null or v = '' then
    v := coalesce((select (params->>'business_time_only')::boolean from public.my_indicators where key = 'taxa_resposta_sla'), true)::text;
    perform set_config(v_key, v, true);
  end if;
  return v::boolean;
end;
$$;

-- ------------------------------------------------ conversas privadas
-- quem enviou cada mensagem (dashboard do privado, 0130) e as exclusões em cascata da conversa
create index if not exists private_outgoing_chat_wa_idx on public.private_outgoing (chat_id, wa_message_id);
create index if not exists private_actions_chat_idx on public.private_actions (chat_id);

-- ------------------------------------------------ demandas: "minhas pessoas da equipe" calculado uma vez por consulta
drop policy if exists demands_read on public.demands;
create policy demands_read on public.demands for select
  using (group_id in (select unnest(public.visible_group_ids()))
         or (company_id = (select public.current_company_id())
             and assignee_id in (select unnest(public.my_team_member_ids()))));
$mig0131$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0132_recalc_in_steps.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0132', $mig0132$
-- =====================================================================
-- "Recalcular grupos" em etapas curtas.
--
-- Com muitas mensagens, o recálculo inteiro numa operação só passava do
-- limite de 8 s do Supabase para quem está logado ("canceling statement
-- due to statement timeout"). Agora a tela faz em etapas, cada uma curta:
--   1) recalc_company_reclassify: quem é equipe e quem é cliente;
--   2) recalc_company_rebuild: a situação dos grupos, em lotes;
--   3) recalc_company_finish: alertas de "sem resposta" resolvidos.
-- recalc_company_groups_core (usado ao mudar a equipe) faz as três etapas,
-- com o mesmo resultado de antes.
-- =====================================================================

-- 1) mensagens: completa remetentes e separa equipe x cliente
create or replace function public.recalc_company_reclassify(p_company_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_reclass    int := 0;
  v_unmark     int := 0;
  v_n          int := 0;
  v_before     int;
  v_ids        uuid[] := '{}';   -- grupos com mensagens que mudaram de lado (cliente × equipe)
  v_part       uuid[];
begin
  if p_company_id is null then
    raise exception 'empresa não informada';
  end if;
  select count(*) into v_before from public.groups
   where company_id = p_company_id and pending_since is not null and removed_at is null;

  -- 0) mensagens que chegaram só com o LID (sem telefone): completa telefone e nome pela lista
  --    de membros (do próprio grupo ou de outro grupo da empresa) e pelos contatos do WhatsApp
  update public.messages m
     set sender_phone = gp.phone,
         sender_name = coalesce(m.sender_name, nullif(gp.name, ''))
    from public.groups g, public.group_participants gp
   where g.id = m.group_id and g.company_id = p_company_id
     and gp.group_id = m.group_id
     and m.sender_phone is null and not m.from_me
     and m.sender_jid is not null and gp.phone is not null
     and m.sender_jid in (gp.jid, gp.lid);
  update public.messages m
     set sender_phone = coalesce(
       (select gp.phone from public.group_participants gp join public.groups g2 on g2.id = gp.group_id
         where g2.company_id = p_company_id and gp.phone is not null and m.sender_jid in (gp.jid, gp.lid) limit 1),
       (select w.phone from public.wa_contacts w
         where w.company_id = p_company_id and w.phone is not null and (w.jid = m.sender_jid or w.lid = m.sender_jid) limit 1),
       public.lid_phone(g.instance_id, m.sender_jid))
    from public.groups g
   where g.id = m.group_id and g.company_id = p_company_id
     and m.sender_phone is null and not m.from_me and m.sender_jid like '%@lid';

  -- mensagens sem remetente nenhum (o WhatsApp não informou): se o grupo só tem uma pessoa além
  -- do número conectado, a mensagem é dela (0081)
  update public.messages m
     set sender_jid = c.jid, sender_phone = c.phone, sender_name = coalesce(m.sender_name, nullif(c.name, ''))
    from public.groups g,
         lateral (
           select (array_agg(gp.jid))[1] as jid, (array_agg(gp.phone))[1] as phone, (array_agg(gp.name))[1] as name, count(*) as n
             from public.group_participants gp
             left join public.whatsapp_instances w on w.id = g.instance_id
            where gp.group_id = g.id and gp.left_at is null
              and (w.phone is null or gp.phone is null
                   or public.phone_key(gp.phone) is distinct from public.phone_key(regexp_replace(w.phone, '\D', '', 'g')))
         ) c
   where g.id = m.group_id and g.company_id = p_company_id
     and m.sender_jid is null and m.sender_phone is null and not m.from_me
     and c.n = 1 and c.jid is not null;

  -- mensagens do próprio número conectado (celular ou painel) são sempre da equipe
  with u as (
    update public.messages m set from_team = true
      from public.groups g
     where g.id = m.group_id and g.company_id = p_company_id and m.from_me and not m.from_team
    returning m.group_id
  )
  select count(*), coalesce(array_agg(distinct group_id), '{}') into v_reclass, v_part from u;
  v_ids := v_ids || v_part;

  -- 1) mensagens da equipe que estavam como de cliente
  with u as (
  update public.messages m
     set from_team = true, team_member_id = t.id, sender_name = coalesce(m.sender_name, t.name)
    from public.groups g, public.team_members t
   where g.id = m.group_id and g.company_id = p_company_id
     and t.company_id = p_company_id and t.active
     -- de cliente, ou da equipe sem o cadastro (pessoa apagada e cadastrada de novo)
     and (not m.from_team or (m.team_member_id is null and not m.from_me))
     and ((t.jid is not null and m.sender_jid = t.jid)
          -- equipe cadastrada pelo telefone, mensagem só com o LID desse telefone
          or (t.phone is not null and m.sender_jid like '%@lid' and exists (
                select 1 from public.group_participants gp
                where gp.group_id = m.group_id and gp.lid = m.sender_jid and gp.phone is not null
                  and public.phone_key(gp.phone) = public.phone_key(t.phone)))
          or (t.phone is not null and m.sender_phone is not null
              and public.phone_key(m.sender_phone) = public.phone_key(t.phone)))
  returning m.group_id
  )
  select count(*), coalesce(array_agg(distinct group_id), '{}') into v_n, v_part from u;
  v_reclass := v_reclass + v_n;
  v_ids := v_ids || v_part;

  -- 1b) mensagens como da equipe de quem não é (nem foi) da equipe: a pessoa saiu do
  --     cadastro (apagada, não só desativada) e não bate com ninguém da equipe
  with u as (
  update public.messages m
     set from_team = false
    from public.groups g
   where g.id = m.group_id and g.company_id = p_company_id
     and m.from_team and not m.from_me and m.team_member_id is null
     and not exists (
       select 1 from public.team_members t
        where t.company_id = p_company_id
          and ((t.jid is not null and m.sender_jid = t.jid)
               or (t.phone is not null and m.sender_phone is not null
                   and public.phone_key(m.sender_phone) = public.phone_key(t.phone))))
  returning m.group_id
  )
  select count(*), coalesce(array_agg(distinct group_id), '{}') into v_unmark, v_part from u;
  v_ids := v_ids || v_part;

  return jsonb_build_object('reclass', v_reclass, 'unmark', v_unmark, 'before', v_before,
                            'changed_ids', to_jsonb(coalesce((select array_agg(distinct x) from unnest(v_ids) x), '{}')));
end;
$$;
revoke all on function public.recalc_company_reclassify(uuid) from public, anon, authenticated;
grant execute on function public.recalc_company_reclassify(uuid) to service_role;

-- 2) situação de alguns grupos (um lote)
create or replace function public.recalc_company_rebuild(p_company_id uuid, p_ids uuid[])
returns int
language plpgsql security definer set search_path = public
as $$
declare
  v_g      record;
  v_new    public.groups%rowtype;
  v_groups int := 0;
begin
  -- 2) situação de cada grupo
  for v_g in
    select id, pending_since, pending_message_id, pending_count
      from public.groups
     where company_id = p_company_id and id = any(p_ids)
  loop
    perform public.rebuild_group_state(v_g.id, coalesce(v_g.pending_since, now()));
    select * into v_new from public.groups where id = v_g.id;
    -- a pendência só diminui: o que estava resolvido (inclusive "marcar como
    -- respondida" e pendências antigas do histórico) não volta
    if v_g.pending_since is null and v_new.pending_since is not null then
      update public.groups set pending_since = null, pending_message_id = null, pending_count = 0 where id = v_g.id;
    elsif v_g.pending_since is not null and v_new.pending_since is not null and v_new.pending_since < v_g.pending_since then
      update public.groups
         set pending_since = v_g.pending_since, pending_message_id = v_g.pending_message_id, pending_count = v_g.pending_count
       where id = v_g.id;
    end if;
    v_groups := v_groups + 1;
  end loop;

  return v_groups;
end;
$$;
revoke all on function public.recalc_company_rebuild(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.recalc_company_rebuild(uuid, uuid[]) to service_role;

-- 3) alertas e o total de "aguardando" no fim
create or replace function public.recalc_company_finish(p_company_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_alerts int := 0;
  v_after  int;
begin
  -- 3) alertas de "sem resposta" de grupos que ficaram em dia
  update public.alerts a set status = 'resolved', resolved_at = now()
    from public.groups g
   where g.id = a.group_id and g.company_id = p_company_id and g.pending_since is null
     and a.type = 'no_response' and a.status <> 'resolved';
  get diagnostics v_alerts = row_count;

  select count(*) into v_after from public.groups
   where company_id = p_company_id and pending_since is not null and removed_at is null;
  return jsonb_build_object('after', v_after, 'alerts', v_alerts);
end;
$$;
revoke all on function public.recalc_company_finish(uuid) from public, anon, authenticated;
grant execute on function public.recalc_company_finish(uuid) to service_role;

-- as três etapas juntas (ao mudar a equipe; mesmo resultado de antes)
create or replace function public.recalc_company_groups_core(p_company_id uuid, p_only_changed boolean)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_r   jsonb := public.recalc_company_reclassify(p_company_id);
  v_ids uuid[];
  v_n   int;
  v_f   jsonb;
begin
  v_ids := case when p_only_changed
                then array(select jsonb_array_elements_text(v_r->'changed_ids')::uuid)
                else array(select id from public.groups where company_id = p_company_id) end;
  v_n := public.recalc_company_rebuild(p_company_id, v_ids);
  v_f := public.recalc_company_finish(p_company_id);
  return jsonb_build_object(
    'mensagens_reclassificadas', (v_r->>'reclass')::int + (v_r->>'unmark')::int,
    'mensagens_da_equipe', (v_r->>'reclass')::int,
    'mensagens_de_cliente', (v_r->>'unmark')::int,
    'grupos_recalculados', v_n,
    'aguardando_antes', (v_r->>'before')::int,
    'aguardando_depois', (v_f->>'after')::int,
    'alertas_resolvidos', (v_f->>'alerts')::int
  );
end;
$$;
revoke all on function public.recalc_company_groups_core(uuid, boolean) from public, anon, authenticated;
grant execute on function public.recalc_company_groups_core(uuid, boolean) to service_role;
$mig0132$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0133_company_numbers_are_team.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0133', $mig0133$
-- =====================================================================
-- Mensagens de outro número conectado da empresa contam como da empresa.
--
-- Cada número conectado tem a sua cópia do grupo. Num grupo com dois
-- números da empresa, o que um envia chega ao outro como de um membro
-- qualquer: o sistema só o reconhecia se o telefone estivesse em Pessoas
-- (e aí com o nome da pessoa), senão era cliente. Agora é sempre a
-- empresa, com o nome do número no WhatsApp (o worker faz o mesmo ao
-- receber). As mensagens já gravadas são corrigidas e os grupos
-- afetados, recalculados.
-- =====================================================================

create or replace function public.recalc_company_reclassify(p_company_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_reclass    int := 0;
  v_unmark     int := 0;
  v_n          int := 0;
  v_before     int;
  v_ids        uuid[] := '{}';   -- grupos com mensagens que mudaram de lado (cliente × equipe)
  v_part       uuid[];
begin
  if p_company_id is null then
    raise exception 'empresa não informada';
  end if;
  select count(*) into v_before from public.groups
   where company_id = p_company_id and pending_since is not null and removed_at is null;

  -- 0) mensagens que chegaram só com o LID (sem telefone): completa telefone e nome pela lista
  --    de membros (do próprio grupo ou de outro grupo da empresa) e pelos contatos do WhatsApp
  update public.messages m
     set sender_phone = gp.phone,
         sender_name = coalesce(m.sender_name, nullif(gp.name, ''))
    from public.groups g, public.group_participants gp
   where g.id = m.group_id and g.company_id = p_company_id
     and gp.group_id = m.group_id
     and m.sender_phone is null and not m.from_me
     and m.sender_jid is not null and gp.phone is not null
     and m.sender_jid in (gp.jid, gp.lid);
  update public.messages m
     set sender_phone = coalesce(
       (select gp.phone from public.group_participants gp join public.groups g2 on g2.id = gp.group_id
         where g2.company_id = p_company_id and gp.phone is not null and m.sender_jid in (gp.jid, gp.lid) limit 1),
       (select w.phone from public.wa_contacts w
         where w.company_id = p_company_id and w.phone is not null and (w.jid = m.sender_jid or w.lid = m.sender_jid) limit 1),
       public.lid_phone(g.instance_id, m.sender_jid))
    from public.groups g
   where g.id = m.group_id and g.company_id = p_company_id
     and m.sender_phone is null and not m.from_me and m.sender_jid like '%@lid';

  -- mensagens sem remetente nenhum (o WhatsApp não informou): se o grupo só tem uma pessoa além
  -- do número conectado, a mensagem é dela (0081)
  update public.messages m
     set sender_jid = c.jid, sender_phone = c.phone, sender_name = coalesce(m.sender_name, nullif(c.name, ''))
    from public.groups g,
         lateral (
           select (array_agg(gp.jid))[1] as jid, (array_agg(gp.phone))[1] as phone, (array_agg(gp.name))[1] as name, count(*) as n
             from public.group_participants gp
             left join public.whatsapp_instances w on w.id = g.instance_id
            where gp.group_id = g.id and gp.left_at is null
              and (w.phone is null or gp.phone is null
                   or public.phone_key(gp.phone) is distinct from public.phone_key(regexp_replace(w.phone, '\D', '', 'g')))
         ) c
   where g.id = m.group_id and g.company_id = p_company_id
     and m.sender_jid is null and m.sender_phone is null and not m.from_me
     and c.n = 1 and c.jid is not null;

  -- mensagens do próprio número conectado (celular ou painel) são sempre da equipe
  with u as (
    update public.messages m set from_team = true
      from public.groups g
     where g.id = m.group_id and g.company_id = p_company_id and m.from_me and not m.from_team
    returning m.group_id
  )
  select count(*), coalesce(array_agg(distinct group_id), '{}') into v_reclass, v_part from u;
  v_ids := v_ids || v_part;

  -- 0b) mensagens de outro número conectado da empresa (dois números no mesmo grupo): é a empresa,
  --     com o nome do número no WhatsApp, mesmo que alguém em Pessoas tenha esse telefone (0133)
  with u as (
    update public.messages m
       set from_team = true, team_member_id = null,
           sender_name = coalesce(nullif(w.push_name, ''), nullif(w.name, ''), 'Número da empresa')
      from public.groups g, public.whatsapp_instances w
     where g.id = m.group_id and g.company_id = p_company_id
       and w.company_id = p_company_id and w.phone is not null
       and not m.from_me and m.sender_phone is not null
       and public.phone_key(m.sender_phone) = public.phone_key(w.phone)
       and (not m.from_team or m.team_member_id is not null
            or m.sender_name is distinct from coalesce(nullif(w.push_name, ''), nullif(w.name, ''), 'Número da empresa'))
    returning m.group_id
  )
  select count(*), coalesce(array_agg(distinct group_id), '{}') into v_n, v_part from u;
  v_reclass := v_reclass + v_n;
  v_ids := v_ids || v_part;

  -- 1) mensagens da equipe que estavam como de cliente
  with u as (
  update public.messages m
     set from_team = true, team_member_id = t.id, sender_name = coalesce(m.sender_name, t.name)
    from public.groups g, public.team_members t
   where g.id = m.group_id and g.company_id = p_company_id
     and t.company_id = p_company_id and t.active
     -- de cliente, ou da equipe sem o cadastro (pessoa apagada e cadastrada de novo)
     and (not m.from_team or (m.team_member_id is null and not m.from_me))
     and not exists (select 1 from public.whatsapp_instances w2
                      where w2.company_id = p_company_id and w2.phone is not null and m.sender_phone is not null
                        and public.phone_key(m.sender_phone) = public.phone_key(w2.phone))
     and ((t.jid is not null and m.sender_jid = t.jid)
          -- equipe cadastrada pelo telefone, mensagem só com o LID desse telefone
          or (t.phone is not null and m.sender_jid like '%@lid' and exists (
                select 1 from public.group_participants gp
                where gp.group_id = m.group_id and gp.lid = m.sender_jid and gp.phone is not null
                  and public.phone_key(gp.phone) = public.phone_key(t.phone)))
          or (t.phone is not null and m.sender_phone is not null
              and public.phone_key(m.sender_phone) = public.phone_key(t.phone)))
  returning m.group_id
  )
  select count(*), coalesce(array_agg(distinct group_id), '{}') into v_n, v_part from u;
  v_reclass := v_reclass + v_n;
  v_ids := v_ids || v_part;

  -- 1b) mensagens como da equipe de quem não é (nem foi) da equipe: a pessoa saiu do
  --     cadastro (apagada, não só desativada) e não bate com ninguém da equipe
  with u as (
  update public.messages m
     set from_team = false
    from public.groups g
   where g.id = m.group_id and g.company_id = p_company_id
     and m.from_team and not m.from_me and m.team_member_id is null
     and not exists (select 1 from public.whatsapp_instances w2
                      where w2.company_id = p_company_id and w2.phone is not null and m.sender_phone is not null
                        and public.phone_key(m.sender_phone) = public.phone_key(w2.phone))
     and not exists (
       select 1 from public.team_members t
        where t.company_id = p_company_id
          and ((t.jid is not null and m.sender_jid = t.jid)
               or (t.phone is not null and m.sender_phone is not null
                   and public.phone_key(m.sender_phone) = public.phone_key(t.phone))))
  returning m.group_id
  )
  select count(*), coalesce(array_agg(distinct group_id), '{}') into v_unmark, v_part from u;
  v_ids := v_ids || v_part;

  return jsonb_build_object('reclass', v_reclass, 'unmark', v_unmark, 'before', v_before,
                            'changed_ids', to_jsonb(coalesce((select array_agg(distinct x) from unnest(v_ids) x), '{}')));
end;
$$;
revoke all on function public.recalc_company_reclassify(uuid) from public, anon, authenticated;
grant execute on function public.recalc_company_reclassify(uuid) to service_role;

-- já gravadas: corrige e recalcula só os grupos que mudaram
do $fix$
declare
  c uuid;
begin
  for c in select distinct company_id from public.whatsapp_instances where phone is not null loop
    perform public.recalc_company_groups_core(c, true);
  end loop;
end $fix$;
$mig0133$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0134_private_by_sector.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0134', $mig0134$
-- =====================================================================
-- Conversas privadas por setor (de novo, depois da 0124).
--
--  * A conversa que aguarda atendimento aparece e avisa só para quem é do
--    setor do número por onde ela chegou (Configurações › WhatsApp ›
--    Setor do número). Número sem setor: todos.
--  * Administradores e quem é do setor padrão ("Geral", 0129) veem todas.
--  * A conversa que já está com o usuário continua com ele, de qualquer
--    setor.
--  * Na tela, só os administradores filtram por setor.
-- =====================================================================

-- o usuário pode ver e atender as conversas que aguardam neste número?
create or replace function public.private_instance_ok(p_instance uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_admin() or public.in_general_sector() or coalesce((
    select i.sector_id is null
        or exists (select 1 from public.sector_members m where m.sector_id = i.sector_id and m.user_id = auth.uid())
      from public.whatsapp_instances i where i.id = p_instance), true)
$$;
revoke all on function public.private_instance_ok(uuid) from public, anon;
grant execute on function public.private_instance_ok(uuid) to authenticated;

-- aviso no celular: a que aguarda num número com setor vai para o setor (e o setor padrão e os
-- administradores); sem setor, para todos; a assumida, para o responsável
create or replace function public.private_messages_push()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  c public.private_chats%rowtype;
  v_sector uuid;
  v_general uuid;
  v_title text;
  v_body text;
begin
  if new.from_me or new.sent_at < now() - interval '10 minutes' then
    return new;
  end if;
  select * into c from public.private_chats where id = new.chat_id;
  if not coalesce((select private_chats_enabled from public.companies where id = new.company_id), false) then
    return new;
  end if;
  v_title := '💬 ' || coalesce(nullif(btrim(c.name), ''), nullif(btrim(new.sender_name), ''), c.phone, 'Conversa privada');
  v_body := case new.message_type when 'text' then left(coalesce(new.body, ''), 160)
                                  when 'audio' then '🎤 Áudio' when 'image' then '📷 Imagem'
                                  when 'document' then '📄 Documento' when 'video' then '🎬 Vídeo'
                                  else coalesce(left(new.body, 160), 'Nova mensagem') end;
  select sector_id into v_sector from public.whatsapp_instances where id = c.instance_id;
  v_general := public.general_sector_id(new.company_id);
  if c.assigned_to is null and v_sector is not null then
    perform public.queue_push(new.company_id, 'private', 'users', v_title, v_body,
      '/private?c=' || new.chat_id, null,
      array(select distinct p.id from public.profiles p
             where p.company_id = new.company_id and p.active and (p.platform_admin or p.role in ('admin', 'agent'))
               and (p.role = 'admin' or p.platform_admin
                    or exists (select 1 from public.sector_members m
                                where m.user_id = p.id and (m.sector_id = v_sector or m.sector_id = v_general)))),
      'private:' || new.chat_id);
  elsif c.assigned_to is null then
    perform public.queue_push(new.company_id, 'private', 'private', v_title, v_body,
      '/private?c=' || new.chat_id, null, '{}', 'private:' || new.chat_id);
  else
    perform public.queue_push(new.company_id, 'private', 'users', v_title, v_body,
      '/private?c=' || new.chat_id, null, array[c.assigned_to], 'private:' || new.chat_id);
  end if;
  return new;
end;
$$;
$mig0134$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0135_platform_monitor.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0135', $mig0135$
-- =====================================================================
-- Acompanhamento da plataforma (só quem administra a plataforma).
--
--  * profiles.last_seen_at: o painel aberto avisa a cada 2 minutos
--    (touch_last_seen); "online" = visto nos últimos 3 minutos.
--  * platform_monitor(): por empresa, usuários online, que acessaram
--    hoje e nos últimos 7 dias, sem acesso há mais de 7 dias, que nunca
--    acessaram, números de WhatsApp, volume de mensagens, pendências,
--    alertas e demandas, com a lista de usuários e o último acesso.
-- =====================================================================

alter table public.profiles add column if not exists last_seen_at timestamptz;

-- o painel aberto avisa que o usuário está ativo (no máximo uma gravação por minuto)
create or replace function public.touch_last_seen()
returns void language sql security definer set search_path = public as $$
  update public.profiles set last_seen_at = now()
   where id = auth.uid() and (last_seen_at is null or last_seen_at < now() - interval '1 minute');
$$;
revoke all on function public.touch_last_seen() from public, anon;
grant execute on function public.touch_last_seen() to authenticated;

create or replace function public.platform_monitor()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_today timestamptz := date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
begin
  if not public.is_platform_admin() then
    raise exception 'Somente quem administra a plataforma vê o acompanhamento.' using errcode = '42501';
  end if;
  return coalesce((
    with u as (
      select p.id, p.company_id, coalesce(nullif(btrim(p.full_name), ''), p.email) as name, p.email, p.role,
             p.platform_admin,
             -- último acesso: o painel aberto (last_seen_at) ou o último login
             greatest(p.last_seen_at, a.last_sign_in_at) as last_access,
             p.last_seen_at >= now() - interval '3 minutes' as online
        from public.profiles p
        left join auth.users a on a.id = p.id
       where p.active and p.company_id is not null
    ),
    msgs as (
      select g.company_id,
             count(*) filter (where m.sent_at >= v_today) as today,
             count(*) as d7
        from public.messages m join public.groups g on g.id = m.group_id
       where m.sent_at >= now() - interval '7 days'
       group by g.company_id
    ),
    pmsgs as (
      select company_id, count(*) filter (where sent_at >= v_today) as today, count(*) as d7
        from public.private_messages where sent_at >= now() - interval '7 days'
       group by company_id
    )
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'active', c.active, 'created_at', c.created_at,
      'users', (select count(*) from u where u.company_id = c.id),
      'online', (select count(*) from u where u.company_id = c.id and u.online),
      'today', (select count(*) from u where u.company_id = c.id and u.last_access >= v_today),
      'week', (select count(*) from u where u.company_id = c.id and u.last_access >= now() - interval '7 days'),
      'idle_7d', (select count(*) from u where u.company_id = c.id and u.last_access < now() - interval '7 days'),
      'never', (select count(*) from u where u.company_id = c.id and u.last_access is null),
      'last_access', (select max(u.last_access) from u where u.company_id = c.id),
      'numbers', (select count(*) from public.whatsapp_instances w where w.company_id = c.id),
      'numbers_connected', (select count(*) from public.whatsapp_instances w where w.company_id = c.id and w.status = 'connected'),
      'numbers_list', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(nullif(w.push_name, ''), w.name), 'phone', w.phone,
                                                                    'status', w.status, 'last_seen_at', w.last_seen_at) order by w.name)
                                  from public.whatsapp_instances w where w.company_id = c.id), '[]'::jsonb),
      'groups', (select count(*) from public.groups g where g.company_id = c.id and g.monitored and g.removed_at is null),
      'groups_waiting', (select count(*) from public.groups g where g.company_id = c.id and g.monitored and g.removed_at is null and g.pending_since is not null),
      'messages_today', coalesce((select today from msgs where msgs.company_id = c.id), 0),
      'messages_7d', coalesce((select d7 from msgs where msgs.company_id = c.id), 0),
      'private_today', coalesce((select today from pmsgs where pmsgs.company_id = c.id), 0),
      'private_7d', coalesce((select d7 from pmsgs where pmsgs.company_id = c.id), 0),
      'private_waiting', (select count(*) from public.private_chats pc where pc.company_id = c.id and pc.assigned_to is null and pc.closed_at is null and pc.last_message_at is not null),
      'alerts_open', (select count(*) from public.alerts al where al.company_id = c.id and al.status <> 'resolved'),
      'demands_open', (select count(*) from public.demands d where d.company_id = c.id and d.status in ('aberta', 'em_andamento')),
      'demands_overdue', (select count(*) from public.demands d where d.company_id = c.id and d.status in ('aberta', 'em_andamento') and d.promised_at < now()),
      'last_activity', (select max(l.created_at) from public.activity_log l where l.company_id = c.id),
      'people', coalesce((select jsonb_agg(jsonb_build_object('name', u.name, 'email', u.email, 'role', u.role,
                                                              'platform_admin', u.platform_admin,
                                                              'last_access', u.last_access, 'online', coalesce(u.online, false))
                                           order by coalesce(u.online, false) desc, u.last_access desc nulls last, u.name)
                            from u where u.company_id = c.id), '[]'::jsonb)
    ) order by c.active desc, c.name)
    from public.companies c
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.platform_monitor() from public, anon;
grant execute on function public.platform_monitor() to authenticated;
$mig0135$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0136_group_send_files.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0136', $mig0136$
-- =====================================================================
-- Grupos: anexar arquivos (imagem, vídeo, áudio, documento) nas respostas pelo painel,
-- como já é nas conversas privadas (0071).
--
--  * O painel sobe o arquivo para o Storage (media/<empresa>/<grupo>/...) e o worker envia pelo
--    número conectado, com legenda (assinada como o texto, quando a assinatura está ligada).
--  * Até 50 MB (o áudio segue com o limite de 16 MB). O áudio não leva legenda nem assinatura.
-- =====================================================================

alter table public.outgoing_messages
  add column if not exists media_name text;

-- grupo: texto, ou arquivo (p_media = {path, mime, size, type?, name?, voice?}) com legenda opcional
create or replace function public.send_group_message(
  p_group_id uuid, p_body text, p_quoted_message_id uuid default null, p_closes boolean default false, p_media jsonb default null
)
returns public.outgoing_messages
language plpgsql security definer set search_path = public
as $$
declare
  v_settings public.app_settings%rowtype;
  v_group    public.groups%rowtype;
  v_name     text;
  v_body     text := btrim(coalesce(p_body, ''));
  v_path     text;
  v_type     text := 'text';
  v_row      public.outgoing_messages;
begin
  if not public.is_active_user() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select * into v_settings from public.app_settings
   where company_id = (select company_id from public.groups where id = p_group_id);
  if not v_settings.reply_enabled then
    raise exception 'Responder pelo sistema está desligado. Um administrador pode ativar em Configurações › Geral.';
  end if;
  if v_settings.reply_allowed = 'admin' and not public.is_admin() then
    raise exception 'Só administradores podem responder pelo sistema.' using errcode = '42501';
  end if;

  select * into v_group from public.groups where id = p_group_id;
  if not found then
    raise exception 'Grupo não encontrado.';
  end if;
  if p_media is not null then
    v_path := p_media->>'path';
    v_type := coalesce(nullif(p_media->>'type', ''),
                       case when coalesce(p_media->>'mime', '') like 'audio/%' then 'audio' else 'document' end);
    if v_type not in ('image', 'video', 'audio', 'document') then
      raise exception 'Tipo de arquivo inválido.';
    end if;
    -- o arquivo precisa estar na pasta deste grupo
    if v_path is null or v_path not like v_group.company_id::text || '/' || v_group.id::text || '/%' then
      raise exception 'Arquivo inválido.';
    end if;
    if v_type = 'audio' then
      if coalesce((p_media->>'size')::bigint, 0) > 16 * 1024 * 1024 then
        raise exception 'O áudio passa de 16 MB.';
      end if;
      v_body := '';
    elsif coalesce((p_media->>'size')::bigint, 0) > 50 * 1024 * 1024 then
      raise exception 'O arquivo passa de 50 MB.';
    end if;
  elsif v_body = '' then
    raise exception 'Escreva a mensagem.';
  end if;
  if length(v_body) > 4000 then
    raise exception 'A mensagem passa de 4000 caracteres.';
  end if;
  if v_group.removed_at is not null then
    raise exception 'O número conectado não participa mais deste grupo.';
  end if;
  if not v_group.monitored then
    raise exception 'Ative o monitoramento do grupo para responder por aqui.';
  end if;
  if p_quoted_message_id is not null
     and not exists (select 1 from public.messages where id = p_quoted_message_id and group_id = p_group_id) then
    raise exception 'Mensagem citada não pertence a este grupo.';
  end if;

  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name
  from public.profiles where id = auth.uid();

  insert into public.outgoing_messages
    (group_id, instance_id, body, text_to_send, quoted_message_id, sender_name, created_by, closes_conversation,
     message_type, media_path, media_mime, media_size, media_name, voice)
  values
    (p_group_id, v_group.instance_id, v_body,
     case when v_type = 'audio' or (v_path is not null and v_body = '') then ''
          when v_settings.reply_sign_name then '*' || v_name || ':*' || E'\n' || v_body
          else v_body end,
     p_quoted_message_id, v_name, auth.uid(), coalesce(p_closes, false),
     v_type, v_path, p_media->>'mime', (p_media->>'size')::bigint, left(p_media->>'name', 200),
     v_type = 'audio' and coalesce((p_media->>'voice')::boolean, false))
  returning * into v_row;
  return v_row;
end;
$$;
revoke all on function public.send_group_message(uuid, text, uuid, boolean, jsonb) from public, anon;
grant execute on function public.send_group_message(uuid, text, uuid, boolean, jsonb) to authenticated;

notify pgrst, 'reload schema';
$mig0136$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0137_contact_cards.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0137', $mig0137$
-- =====================================================================
-- Contato compartilhado (cartão de contato) no grupo e no privado: o painel guarda o nome e o
-- telefone de cada contato para poder clicar nele e iniciar uma conversa privada.
--
--  * messages.contact_cards / private_messages.contact_cards: [{ "name": "...", "phone": "5511999998888" }].
--  * O worker preenche ao receber a mensagem. Cartões recebidos antes desta atualização não têm o
--    telefone guardado: aparecem só com o nome, sem o botão.
-- =====================================================================

alter table public.messages add column if not exists contact_cards jsonb;
alter table public.private_messages add column if not exists contact_cards jsonb;

notify pgrst, 'reload schema';
$mig0137$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0138_deleted_messages_scrub.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0138', $mig0138$
-- =====================================================================
-- Mensagem apagada para todos: o texto não aparece mais em lugar nenhum do painel, como no WhatsApp.
--
--  * A lista de grupos mostrava como "última mensagem" o texto que foi apagado: passa a mostrar
--    "🚫 Mensagem apagada" (como a lista do privado, 0070).
--  * As respostas que citavam a mensagem apagada guardavam o texto citado: passa a valer o aviso.
--  * O texto original continua guardado em messages.body (indicadores e histórico); só deixa de
--    ser mostrado.
-- =====================================================================

create or replace function public.messages_deleted_scrub()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- era a última mensagem do grupo: a lista mostra o aviso no lugar do texto
  update public.groups
     set last_message_preview = '🚫 Mensagem apagada'
   where id = new.group_id and last_message_at = new.sent_at;
  -- respostas que citam a mensagem apagada
  update public.messages
     set quoted_body = '🚫 Mensagem apagada', quoted_type = null
   where group_id = new.group_id and quoted_wa_id = new.wa_message_id and quoted_body is distinct from '🚫 Mensagem apagada';
  return null;
end;
$$;
revoke all on function public.messages_deleted_scrub() from public, anon, authenticated;

drop trigger if exists messages_deleted_scrub on public.messages;
create trigger messages_deleted_scrub after update of deleted_at on public.messages
  for each row when (old.deleted_at is null and new.deleted_at is not null)
  execute function public.messages_deleted_scrub();

-- o que já foi apagado antes desta atualização
update public.groups g
   set last_message_preview = '🚫 Mensagem apagada'
 where g.last_message_at is not null
   and exists (select 1 from public.messages m where m.group_id = g.id and m.sent_at = g.last_message_at and m.deleted_at is not null);

update public.messages q
   set quoted_body = '🚫 Mensagem apagada', quoted_type = null
 where q.quoted_wa_id is not null and q.quoted_body is distinct from '🚫 Mensagem apagada'
   and exists (select 1 from public.messages m where m.group_id = q.group_id and m.wa_message_id = q.quoted_wa_id and m.deleted_at is not null);

notify pgrst, 'reload schema';
$mig0138$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0139_after_hours_alert_group.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0139', $mig0139$
-- =====================================================================
-- Grupo de alertas fora do expediente.
--
--  * Em Configurações › Regras de alerta, o administrador escolhe um grupo do WhatsApp (o número
--    conectado precisa participar dele). Sempre que o tempo de resposta (SLA) de um grupo estoura
--    FORA do horário de trabalho, o sistema avisa nesse grupo, uma vez por pendência.
--  * "Estoura fora do horário": o SLA conta em tempo corrido a partir da mensagem do cliente
--    (mensagem + SLA do grupo, ou o padrão) e o instante em que ele vence cai fora do expediente,
--    dos dias úteis ou dos feriados cadastrados. Não depende de a empresa contar o SLA só em
--    horário comercial, porque o aviso existe justamente para quando ninguém está olhando.
--  * after_hours_sla_notices guarda o que já foi avisado (uma linha por pendência).
-- =====================================================================

alter table public.app_settings
  add column if not exists after_hours_alert_group_id uuid references public.groups(id) on delete set null;

create table if not exists public.after_hours_sla_notices (
  group_id      uuid not null references public.groups(id) on delete cascade,
  pending_since timestamptz not null,
  notified_at   timestamptz not null default now(),
  primary key (group_id, pending_since)
);
-- só o worker (chave de serviço) lê e grava
alter table public.after_hours_sla_notices enable row level security;

-- grupos com o SLA vencido fora do expediente que ainda não foram avisados
create or replace function public.after_hours_sla_candidates(p_company_id uuid)
returns table (
  alert_group_id uuid, group_id uuid, group_name text, pending_since timestamptz, pending_count int,
  sla_seconds int, waiting_seconds int, who text, body text, message_type text
)
language plpgsql security definer set search_path = public as $$
declare
  v_f     jsonb;
  v_alert uuid;
begin
  perform set_config('app.company_id', p_company_id::text, true);
  select s.after_hours_alert_group_id into v_alert from public.app_settings s where s.company_id = p_company_id;
  if v_alert is null then
    return;
  end if;
  v_f := public.indicator_filters(now(), now(), null, null);
  if v_f is null then
    return;
  end if;
  return query
  select v_alert, g.id, g.name, g.pending_since, g.pending_count,
         (coalesce(g.sla_minutes, s.default_sla_minutes) * 60)::int,
         extract(epoch from now() - g.pending_since)::int,
         coalesce(pm.sender_name, pm.sender_phone, 'Cliente'), left(pm.body, 200), pm.message_type
    from public.groups g
    join public.app_settings s on s.company_id = g.company_id
    left join public.messages pm on pm.id = g.pending_message_id
   where g.company_id = p_company_id and g.monitored and g.removed_at is null
     and g.id <> v_alert
     and g.pending_since is not null
     -- o SLA venceu agora há pouco (evita avisar pendências antigas, por exemplo na primeira execução)...
     and g.pending_since + make_interval(secs => coalesce(g.sla_minutes, s.default_sla_minutes) * 60) <= now()
     and g.pending_since + make_interval(secs => coalesce(g.sla_minutes, s.default_sla_minutes) * 60) >= now() - interval '6 hours'
     -- ...e o instante em que venceu foi fora do expediente
     and not public.is_business_time(
           g.pending_since + make_interval(secs => coalesce(g.sla_minutes, s.default_sla_minutes) * 60), v_f)
     and not exists (select 1 from public.after_hours_sla_notices n where n.group_id = g.id and n.pending_since = g.pending_since)
   order by g.pending_since;
end;
$$;
revoke all on function public.after_hours_sla_candidates(uuid) from public, anon, authenticated;
grant execute on function public.after_hours_sla_candidates(uuid) to service_role;

notify pgrst, 'reload schema';
$mig0139$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0140_after_hours_alert_minutes.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0140', $mig0140$
-- =====================================================================
-- Grupo de alertas fora do expediente: minutos sem resposta para avisar.
--
--  * app_settings.after_hours_alert_minutes: depois de quantos minutos sem resposta o aviso é enviado
--    ao grupo de alertas (0139). Vazio: usa o SLA de cada grupo (o do grupo ou o padrão da empresa).
--  * O aviso continua valendo só quando esse prazo vence fora do expediente (ou em feriado).
-- =====================================================================

alter table public.app_settings
  add column if not exists after_hours_alert_minutes int check (after_hours_alert_minutes is null or after_hours_alert_minutes > 0);

create or replace function public.after_hours_sla_candidates(p_company_id uuid)
returns table (
  alert_group_id uuid, group_id uuid, group_name text, pending_since timestamptz, pending_count int,
  sla_seconds int, waiting_seconds int, who text, body text, message_type text
)
language plpgsql security definer set search_path = public as $$
declare
  v_f     jsonb;
  v_alert uuid;
begin
  perform set_config('app.company_id', p_company_id::text, true);
  select s.after_hours_alert_group_id into v_alert from public.app_settings s where s.company_id = p_company_id;
  if v_alert is null then
    return;
  end if;
  v_f := public.indicator_filters(now(), now(), null, null);
  if v_f is null then
    return;
  end if;
  return query
  select v_alert, g.id, g.name, g.pending_since, g.pending_count,
         (coalesce(s.after_hours_alert_minutes, g.sla_minutes, s.default_sla_minutes) * 60)::int,
         extract(epoch from now() - g.pending_since)::int,
         coalesce(pm.sender_name, pm.sender_phone, 'Cliente'), left(pm.body, 200), pm.message_type
    from public.groups g
    join public.app_settings s on s.company_id = g.company_id
    left join public.messages pm on pm.id = g.pending_message_id
   where g.company_id = p_company_id and g.monitored and g.removed_at is null
     and g.id <> v_alert
     and g.pending_since is not null
     -- o prazo (minutos configurados ou o SLA) venceu agora há pouco (evita avisar pendências antigas)...
     and g.pending_since + make_interval(mins => coalesce(s.after_hours_alert_minutes, g.sla_minutes, s.default_sla_minutes)) <= now()
     and g.pending_since + make_interval(mins => coalesce(s.after_hours_alert_minutes, g.sla_minutes, s.default_sla_minutes)) >= now() - interval '6 hours'
     -- ...e o instante em que venceu foi fora do expediente
     and not public.is_business_time(
           g.pending_since + make_interval(mins => coalesce(s.after_hours_alert_minutes, g.sla_minutes, s.default_sla_minutes)), v_f)
     and not exists (select 1 from public.after_hours_sla_notices n where n.group_id = g.id and n.pending_since = g.pending_since)
   order by g.pending_since;
end;
$$;
revoke all on function public.after_hours_sla_candidates(uuid) from public, anon, authenticated;
grant execute on function public.after_hours_sla_candidates(uuid) to service_role;

notify pgrst, 'reload schema';
$mig0140$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0141_after_hours_overdue_now.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0141', $mig0141$
-- =====================================================================
-- Grupo de alertas fora do expediente: avisa também as pendências que viraram a noite.
--
--  * Antes (0139/0140) o aviso só saía quando o prazo vencia fora do expediente. Uma mensagem que
--    venceu às 16h e continuou sem resposta depois das 18h nunca era avisada.
--  * Agora o aviso sai quando o grupo está com o prazo vencido (os minutos configurados ou o SLA do
--    grupo) E o horário de agora é fora do expediente (dias úteis, horário e feriados), uma vez por
--    pendência. Quem vence já fora do expediente continua sendo avisado na hora.
--  * Só entram pendências dos últimos 2 dias (evita avisar pendências muito antigas).
-- =====================================================================

create or replace function public.after_hours_sla_candidates(p_company_id uuid)
returns table (
  alert_group_id uuid, group_id uuid, group_name text, pending_since timestamptz, pending_count int,
  sla_seconds int, waiting_seconds int, who text, body text, message_type text
)
language plpgsql security definer set search_path = public as $$
declare
  v_f     jsonb;
  v_alert uuid;
begin
  perform set_config('app.company_id', p_company_id::text, true);
  select s.after_hours_alert_group_id into v_alert from public.app_settings s where s.company_id = p_company_id;
  if v_alert is null then
    return;
  end if;
  v_f := public.indicator_filters(now(), now(), null, null);
  if v_f is null then
    return;
  end if;
  -- dentro do expediente quem cuida dos avisos são os alertas normais
  if public.is_business_time(now(), v_f) then
    return;
  end if;
  return query
  select v_alert, g.id, g.name, g.pending_since, g.pending_count,
         (coalesce(s.after_hours_alert_minutes, g.sla_minutes, s.default_sla_minutes) * 60)::int,
         extract(epoch from now() - g.pending_since)::int,
         coalesce(pm.sender_name, pm.sender_phone, 'Cliente'), left(pm.body, 200), pm.message_type
    from public.groups g
    join public.app_settings s on s.company_id = g.company_id
    left join public.messages pm on pm.id = g.pending_message_id
   where g.company_id = p_company_id and g.monitored and g.removed_at is null
     and g.id <> v_alert
     and g.pending_since is not null
     -- o prazo já venceu...
     and g.pending_since + make_interval(mins => coalesce(s.after_hours_alert_minutes, g.sla_minutes, s.default_sla_minutes)) <= now()
     -- ...e a pendência não é antiga demais
     and g.pending_since >= now() - interval '2 days'
     and not exists (select 1 from public.after_hours_sla_notices n where n.group_id = g.id and n.pending_since = g.pending_since)
   order by g.pending_since;
end;
$$;
revoke all on function public.after_hours_sla_candidates(uuid) from public, anon, authenticated;
grant execute on function public.after_hours_sla_candidates(uuid) to service_role;

notify pgrst, 'reload schema';
$mig0141$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0142_after_hours_one_notice.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0142', $mig0142$
-- =====================================================================
-- Aviso fora do expediente: um só aviso por grupo, com a última mensagem do cliente.
--
--  * O mesmo grupo do WhatsApp existe uma vez por número conectado (cada um pode estar num setor).
--    A verificação devolve agora também o identificador do grupo no WhatsApp (group_jid) e o horário
--    da última mensagem do cliente, para o worker juntar as cópias num único aviso.
--  * A mensagem mostrada é a última mensagem do cliente no grupo (não apagada), e não a primeira
--    sem resposta.
--  * Mudou o tipo de retorno: a função é recriada.
-- =====================================================================

drop function if exists public.after_hours_sla_candidates(uuid);
create function public.after_hours_sla_candidates(p_company_id uuid)
returns table (
  alert_group_id uuid, group_id uuid, group_name text, group_jid text, pending_since timestamptz, pending_count int,
  sla_seconds int, waiting_seconds int, who text, body text, message_type text, last_client_at timestamptz
)
language plpgsql security definer set search_path = public as $$
declare
  v_f     jsonb;
  v_alert uuid;
begin
  perform set_config('app.company_id', p_company_id::text, true);
  select s.after_hours_alert_group_id into v_alert from public.app_settings s where s.company_id = p_company_id;
  if v_alert is null then
    return;
  end if;
  v_f := public.indicator_filters(now(), now(), null, null);
  if v_f is null then
    return;
  end if;
  -- dentro do expediente quem cuida dos avisos são os alertas normais
  if public.is_business_time(now(), v_f) then
    return;
  end if;
  return query
  select v_alert, g.id, g.name, g.jid, g.pending_since, g.pending_count,
         (coalesce(s.after_hours_alert_minutes, g.sla_minutes, s.default_sla_minutes) * 60)::int,
         extract(epoch from now() - g.pending_since)::int,
         coalesce(lm.sender_name, lm.sender_phone, 'Cliente'), left(lm.body, 200), lm.message_type, lm.sent_at
    from public.groups g
    join public.app_settings s on s.company_id = g.company_id
    left join lateral (
      select m.sender_name, m.sender_phone, m.body, m.message_type, m.sent_at
        from public.messages m
       where m.group_id = g.id and not m.from_team and m.deleted_at is null and m.hidden_at is null
       order by m.sent_at desc limit 1
    ) lm on true
   where g.company_id = p_company_id and g.monitored and g.removed_at is null
     and g.id <> v_alert
     and g.pending_since is not null
     -- o prazo já venceu...
     and g.pending_since + make_interval(mins => coalesce(s.after_hours_alert_minutes, g.sla_minutes, s.default_sla_minutes)) <= now()
     -- ...e a pendência não é antiga demais
     and g.pending_since >= now() - interval '2 days'
     and not exists (select 1 from public.after_hours_sla_notices n where n.group_id = g.id and n.pending_since = g.pending_since)
   order by g.pending_since;
end;
$$;
revoke all on function public.after_hours_sla_candidates(uuid) from public, anon, authenticated;
grant execute on function public.after_hours_sla_candidates(uuid) to service_role;

notify pgrst, 'reload schema';
$mig0142$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0143_after_hours_alert_enabled.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0143', $mig0143$
-- =====================================================================
-- Grupo de alertas fora do expediente: liga/desliga sem perder o grupo escolhido.
--
--  * app_settings.after_hours_alert_enabled: o aviso está ligado? Desligado, o grupo escolhido e os
--    minutos continuam guardados para quando for ligado de novo.
--  * Quem já tinha um grupo de alertas escolhido (0139) fica com o aviso ligado, só na primeira vez
--    que este script roda (rodar de novo não religa quem desligou).
-- =====================================================================

do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'app_settings' and column_name = 'after_hours_alert_enabled'
  ) then
    alter table public.app_settings add column after_hours_alert_enabled boolean not null default false;
    update public.app_settings set after_hours_alert_enabled = true where after_hours_alert_group_id is not null;
  end if;
end $$;

create or replace function public.after_hours_sla_candidates(p_company_id uuid)
returns table (
  alert_group_id uuid, group_id uuid, group_name text, group_jid text, pending_since timestamptz, pending_count int,
  sla_seconds int, waiting_seconds int, who text, body text, message_type text, last_client_at timestamptz
)
language plpgsql security definer set search_path = public as $$
declare
  v_f     jsonb;
  v_alert uuid;
begin
  perform set_config('app.company_id', p_company_id::text, true);
  -- desligado: sem grupo de alertas, nada a avisar
  select case when s.after_hours_alert_enabled then s.after_hours_alert_group_id end
    into v_alert from public.app_settings s where s.company_id = p_company_id;
  if v_alert is null then
    return;
  end if;
  v_f := public.indicator_filters(now(), now(), null, null);
  if v_f is null then
    return;
  end if;
  -- dentro do expediente quem cuida dos avisos são os alertas normais
  if public.is_business_time(now(), v_f) then
    return;
  end if;
  return query
  select v_alert, g.id, g.name, g.jid, g.pending_since, g.pending_count,
         (coalesce(s.after_hours_alert_minutes, g.sla_minutes, s.default_sla_minutes) * 60)::int,
         extract(epoch from now() - g.pending_since)::int,
         coalesce(lm.sender_name, lm.sender_phone, 'Cliente'), left(lm.body, 200), lm.message_type, lm.sent_at
    from public.groups g
    join public.app_settings s on s.company_id = g.company_id
    left join lateral (
      select m.sender_name, m.sender_phone, m.body, m.message_type, m.sent_at
        from public.messages m
       where m.group_id = g.id and not m.from_team and m.deleted_at is null and m.hidden_at is null
       order by m.sent_at desc limit 1
    ) lm on true
   where g.company_id = p_company_id and g.monitored and g.removed_at is null
     and g.id <> v_alert
     and g.pending_since is not null
     -- o prazo já venceu...
     and g.pending_since + make_interval(mins => coalesce(s.after_hours_alert_minutes, g.sla_minutes, s.default_sla_minutes)) <= now()
     -- ...e a pendência não é antiga demais
     and g.pending_since >= now() - interval '2 days'
     and not exists (select 1 from public.after_hours_sla_notices n where n.group_id = g.id and n.pending_since = g.pending_since)
   order by g.pending_since;
end;
$$;
revoke all on function public.after_hours_sla_candidates(uuid) from public, anon, authenticated;
grant execute on function public.after_hours_sla_candidates(uuid) to service_role;

notify pgrst, 'reload schema';
$mig0143$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0144_automation.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0144', $mig0144$
-- =====================================================================
-- Automação de atendimento: acuse + alerta + aviso + cobrança.
--
-- Quando um cliente escreve num grupo com a automação ligada, o worker:
--   1. responde no próprio grupo (acuse de recebimento, citando a mensagem);
--   2. cria o alerta em tela (alerts, tipo new_message);
--   3. avisa o grupo interno (por exemplo, o grupo "Trabalhista");
--   4. abre uma demanda (automation_pending) e a cobra no grupo interno enquanto ninguém responder.
-- Uma mensagem da equipe (ou do número conectado) no grupo encerra a demanda.
--
--  * automation_rules:   uma regra por grupo (textos, tempos, horário de atendimento, grupo interno).
--  * automation_pending: demandas abertas e encerradas; guarda as cobranças já feitas, então um
--                        reinício do worker não perde nada. Uma só demanda aberta por grupo.
--  * automation_log:     o que a automação fez (acuse, aviso, cobrança, encerramento).
--  * Os alertas em tela usam a tabela alerts (tipos new_message e no_reply), sem mudar o que existe.
-- =====================================================================

create table if not exists public.automation_rules (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null default public.default_company_id() references public.companies(id) on delete cascade,
  group_id           uuid not null unique references public.groups(id) on delete cascade,
  enabled            boolean not null default true,
  ack_enabled        boolean not null default true,
  ack_message        text not null default '✅ Recebemos sua mensagem! Nossa equipe já foi avisada e retorna em breve.',
  ack_off_hours      text not null default '✅ Recebemos sua mensagem! Nosso horário de atendimento é de segunda a sexta, das 8h às 18h. Retornaremos no próximo horário útil.',
  ack_cooldown_min   int  not null default 30 check (ack_cooldown_min >= 0),
  last_ack_at        timestamptz,
  notify_group_jid   text not null,
  notify_group_name  text not null default 'Trabalhista',
  escalate_after_min int  not null default 15 check (escalate_after_min >= 0),
  repeat_every_min   int  not null default 30 check (repeat_every_min >= 0),
  max_escalations    int  not null default 3 check (max_escalations >= 0),
  escalate_off_hours boolean not null default false,
  mention_jids       text[] not null default '{}',
  business_days      int[] not null default '{1,2,3,4,5}',
  business_start     text not null default '08:00' check (business_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  business_end       text not null default '18:00' check (business_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists automation_rules_company_idx on public.automation_rules (company_id);

create table if not exists public.automation_pending (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.companies(id) on delete cascade,
  group_id          uuid not null references public.groups(id) on delete cascade,
  instance_id       uuid references public.whatsapp_instances(id) on delete set null,
  group_jid         text not null,
  first_message_id  text not null,   -- id da mensagem do cliente no WhatsApp
  client_name       text,
  preview           text not null default '',
  message_count     int  not null default 1,
  received_at       timestamptz not null default now(),
  escalation_count  int  not null default 0,
  last_escalated_at timestamptz,
  alert_id          uuid references public.alerts(id) on delete set null,
  resolved_at       timestamptz,
  resolved_by       text,
  response_sec      int
);
-- uma só demanda aberta por grupo (também protege de duas mensagens chegando juntas)
create unique index if not exists automation_pending_open_idx on public.automation_pending (group_id) where resolved_at is null;
create index if not exists automation_pending_resolved_idx on public.automation_pending (company_id, resolved_at, received_at);
create index if not exists automation_pending_group_jid_idx on public.automation_pending (group_jid, resolved_at);

create table if not exists public.automation_log (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  group_id    uuid not null references public.groups(id) on delete cascade,
  action      text not null check (action in ('ACK', 'ACK_OFFHOURS', 'NOTIFY', 'ESCALATE', 'RESOLVED')),
  detail      text,
  created_at  timestamptz not null default now()
);
create index if not exists automation_log_group_idx on public.automation_log (group_id, created_at desc);

-- ------------------------------------------------ permissões
alter table public.automation_rules   enable row level security;
alter table public.automation_pending enable row level security;
alter table public.automation_log     enable row level security;

-- regras: todos os usuários ativos da empresa leem; só administradores alteram
drop policy if exists automation_rules_read on public.automation_rules;
create policy automation_rules_read on public.automation_rules for select
  using ((select public.is_active_user()) and company_id = (select public.current_company_id()));
drop policy if exists automation_rules_admin on public.automation_rules;
create policy automation_rules_admin on public.automation_rules for all
  using ((select public.is_admin()) and company_id = (select public.current_company_id()))
  with check ((select public.is_admin()) and company_id = (select public.current_company_id()));

-- demandas e histórico: leitura dos grupos que a pessoa vê (a escrita é do worker, pela chave de serviço)
drop policy if exists automation_pending_read on public.automation_pending;
create policy automation_pending_read on public.automation_pending for select
  using ((select public.is_active_user()) and company_id = (select public.current_company_id()) and public.can_view_group(group_id));
drop policy if exists automation_log_read on public.automation_log;
create policy automation_log_read on public.automation_log for select
  using ((select public.is_active_user()) and company_id = (select public.current_company_id()) and public.can_view_group(group_id));

-- ------------------------------------------------ encerramento manual
create or replace function public.resolve_automation_pending(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v      public.automation_pending%rowtype;
  v_name text;
begin
  if not public.can_write() then
    raise exception 'Seu perfil é somente para ver os painéis.' using errcode = '42501';
  end if;
  select * into v from public.automation_pending
   where id = p_id and company_id = public.current_company_id() and resolved_at is null;
  if not found then
    raise exception 'Demanda não encontrada ou já encerrada.';
  end if;
  if not public.has_group_permission(v.group_id, 'alerts') then
    raise exception 'Seu setor não tem permissão para tratar alertas deste grupo.' using errcode = '42501';
  end if;
  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1), 'usuário') into v_name
    from public.profiles where id = auth.uid();
  update public.automation_pending
     set resolved_at = now(), resolved_by = 'manual: ' || v_name,
         response_sec = greatest(0, extract(epoch from now() - received_at)::int)
   where id = p_id;
  -- os alertas em tela da automação deste grupo saem da tela
  update public.alerts set status = 'resolved', resolved_at = now()
   where group_id = v.group_id and type in ('new_message', 'no_reply') and status <> 'resolved';
  insert into public.automation_log (company_id, group_id, action, detail)
  values (v.company_id, v.group_id, 'RESOLVED', 'encerrada manualmente por ' || v_name);
end;
$$;
revoke all on function public.resolve_automation_pending(uuid) from public, anon;
grant execute on function public.resolve_automation_pending(uuid) to authenticated;

-- ------------------------------------------------ métricas
-- p_days: período em dias (demandas recebidas nele; as abertas contam sempre)
create or replace function public.automation_metrics(p_days int default 30)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'days', p_days,
    'resolved', count(*) filter (where resolved_at is not null and received_at >= now() - make_interval(days => p_days)),
    'open', count(*) filter (where resolved_at is null),
    'avg_response_sec', round(avg(response_sec) filter (where resolved_at is not null and received_at >= now() - make_interval(days => p_days))),
    'median_response_sec', round((percentile_cont(0.5) within group (order by response_sec)
                                  filter (where resolved_at is not null and received_at >= now() - make_interval(days => p_days)))::numeric),
    'escalated', count(*) filter (where escalation_count > 0 and received_at >= now() - make_interval(days => p_days))
  )
  from public.automation_pending
  where company_id = public.current_company_id()
    and (resolved_at is null or received_at >= now() - make_interval(days => p_days))
$$;
revoke all on function public.automation_metrics(int) from public, anon;
grant execute on function public.automation_metrics(int) to authenticated;

notify pgrst, 'reload schema';
$mig0144$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0145_automation_enabled.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0145', $mig0145$
-- =====================================================================
-- Automação de atendimento: chave geral da empresa (liga/desliga).
--
--  * app_settings.automation_enabled: a automação (acuse, alerta, aviso e cobrança) está ligada?
--    Começa DESLIGADA. Desligada, o worker não responde, não avisa nem cobra; as regras e as demandas
--    abertas ficam guardadas, e uma resposta da equipe no grupo ainda encerra a demanda aberta.
--  * Cada grupo continua com a sua regra (e o seu liga/desliga): a chave geral vale por cima.
-- =====================================================================

alter table public.app_settings
  add column if not exists automation_enabled boolean not null default false;

notify pgrst, 'reload schema';
$mig0145$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0146_automation_rule_delete.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0146', $mig0146$
-- =====================================================================
-- Excluir a regra de automação de um grupo encerra o que ficou aberto nele.
--
-- Sem a regra, o verificador de cobranças não cuida mais da demanda: ela ficaria aberta para sempre e o alerta
-- em tela (new_message / no_reply) continuaria no painel. Ao excluir a regra, a demanda aberta do grupo é
-- encerrada ("regra excluída"), os alertas da automação saem da tela e o fato fica no histórico.
-- =====================================================================

create or replace function public.automation_rule_deleted()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_closed int;
begin
  update public.automation_pending
     set resolved_at = now(), resolved_by = 'regra excluída',
         response_sec = greatest(0, extract(epoch from now() - received_at)::int)
   where group_id = old.group_id and resolved_at is null;
  get diagnostics v_closed = row_count;
  if v_closed > 0 then
    update public.alerts set status = 'resolved', resolved_at = now()
     where group_id = old.group_id and type in ('new_message', 'no_reply') and status <> 'resolved';
    insert into public.automation_log (company_id, group_id, action, detail)
    values (old.company_id, old.group_id, 'RESOLVED', 'demanda encerrada porque a regra foi excluída');
  end if;
  return old;
end;
$$;
revoke all on function public.automation_rule_deleted() from public, anon, authenticated;

drop trigger if exists automation_rule_deleted on public.automation_rules;
create trigger automation_rule_deleted after delete on public.automation_rules
  for each row execute function public.automation_rule_deleted();

notify pgrst, 'reload schema';
$mig0146$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0147_group_mentions.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0147', $mig0147$
-- =====================================================================
-- Mencionar pessoas (@) nas respostas do grupo, como no WhatsApp.
--
--  * Na caixa de resposta, "@" abre a lista dos participantes do grupo; escolher alguém põe "@Nome" no texto
--    e, no envio, o painel troca por "@número" e manda a lista de pessoas marcadas.
--  * outgoing_messages.mentions: identificadores (telefone ou LID) das pessoas marcadas; o worker envia na
--    mensagem (e na legenda de arquivos) para o WhatsApp mostrar o nome e avisar a pessoa.
--  * send_group_message ganha p_mentions (até 50, só identificadores válidos). Mudou a assinatura: a função
--    é recriada.
-- =====================================================================

alter table public.outgoing_messages
  add column if not exists mentions text[] not null default '{}';

drop function if exists public.send_group_message(uuid, text, uuid, boolean, jsonb);

create or replace function public.send_group_message(
  p_group_id uuid, p_body text, p_quoted_message_id uuid default null, p_closes boolean default false, p_media jsonb default null,
  p_mentions text[] default null
)
returns public.outgoing_messages
language plpgsql security definer set search_path = public
as $$
declare
  v_settings public.app_settings%rowtype;
  v_group    public.groups%rowtype;
  v_name     text;
  v_body     text := btrim(coalesce(p_body, ''));
  v_path     text;
  v_type     text := 'text';
  v_row      public.outgoing_messages;
  v_mentions text[] := coalesce(p_mentions, '{}');
begin
  if not public.is_active_user() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select * into v_settings from public.app_settings
   where company_id = (select company_id from public.groups where id = p_group_id);
  if not v_settings.reply_enabled then
    raise exception 'Responder pelo sistema está desligado. Um administrador pode ativar em Configurações › Geral.';
  end if;
  if v_settings.reply_allowed = 'admin' and not public.is_admin() then
    raise exception 'Só administradores podem responder pelo sistema.' using errcode = '42501';
  end if;

  select * into v_group from public.groups where id = p_group_id;
  if not found then
    raise exception 'Grupo não encontrado.';
  end if;
  if p_media is not null then
    v_path := p_media->>'path';
    v_type := coalesce(nullif(p_media->>'type', ''),
                       case when coalesce(p_media->>'mime', '') like 'audio/%' then 'audio' else 'document' end);
    if v_type not in ('image', 'video', 'audio', 'document') then
      raise exception 'Tipo de arquivo inválido.';
    end if;
    -- o arquivo precisa estar na pasta deste grupo
    if v_path is null or v_path not like v_group.company_id::text || '/' || v_group.id::text || '/%' then
      raise exception 'Arquivo inválido.';
    end if;
    if v_type = 'audio' then
      if coalesce((p_media->>'size')::bigint, 0) > 16 * 1024 * 1024 then
        raise exception 'O áudio passa de 16 MB.';
      end if;
      v_body := '';
    elsif coalesce((p_media->>'size')::bigint, 0) > 50 * 1024 * 1024 then
      raise exception 'O arquivo passa de 50 MB.';
    end if;
  elsif v_body = '' then
    raise exception 'Escreva a mensagem.';
  end if;
  if length(v_body) > 4000 then
    raise exception 'A mensagem passa de 4000 caracteres.';
  end if;
  if cardinality(v_mentions) > 50 then
    raise exception 'Marque no máximo 50 pessoas numa mensagem.';
  end if;
  if exists (select 1 from unnest(v_mentions) j where j !~ '^[0-9]{5,20}@(s\.whatsapp\.net|lid)$') then
    raise exception 'Menção inválida.';
  end if;
  if v_group.removed_at is not null then
    raise exception 'O número conectado não participa mais deste grupo.';
  end if;
  if not v_group.monitored then
    raise exception 'Ative o monitoramento do grupo para responder por aqui.';
  end if;
  if p_quoted_message_id is not null
     and not exists (select 1 from public.messages where id = p_quoted_message_id and group_id = p_group_id) then
    raise exception 'Mensagem citada não pertence a este grupo.';
  end if;

  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name
  from public.profiles where id = auth.uid();

  insert into public.outgoing_messages
    (group_id, instance_id, body, text_to_send, quoted_message_id, sender_name, created_by, closes_conversation,
     message_type, media_path, media_mime, media_size, media_name, voice, mentions)
  values
    (p_group_id, v_group.instance_id, v_body,
     case when v_type = 'audio' or (v_path is not null and v_body = '') then ''
          when v_settings.reply_sign_name then '*' || v_name || ':*' || E'\n' || v_body
          else v_body end,
     p_quoted_message_id, v_name, auth.uid(), coalesce(p_closes, false),
     v_type, v_path, p_media->>'mime', (p_media->>'size')::bigint, left(p_media->>'name', 200),
     v_type = 'audio' and coalesce((p_media->>'voice')::boolean, false), v_mentions)
  returning * into v_row;
  return v_row;
end;
$$;
revoke all on function public.send_group_message(uuid, text, uuid, boolean, jsonb, text[]) from public, anon;
grant execute on function public.send_group_message(uuid, text, uuid, boolean, jsonb, text[]) to authenticated;

notify pgrst, 'reload schema';
$mig0147$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0148_alerts_open_index.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0148', $mig0148$
-- =====================================================================
-- Índice dos alertas ainda em aberto, por grupo e tipo.
--
-- "Marcar como respondida", o encerramento da automação de atendimento (0144) e a exclusão de uma regra (0146)
-- procuram os alertas NÃO resolvidos de um grupo (group_id + type). Sem índice por grupo isso varria a tabela
-- inteira a cada resposta da equipe. O índice é parcial: só guarda os alertas em aberto, que são poucos.
-- =====================================================================

create index if not exists alerts_group_open_idx on public.alerts (group_id, type) where status <> 'resolved';
$mig0148$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0149_closing_flows.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0149', $mig0149$
-- =====================================================================
-- Regra de mensagem de encerramento: pergunta ao cliente (enquete) e age conforme a resposta.
--
-- Quando a equipe encerra o atendimento num grupo com a regra ligada, o worker espera alguns minutos e envia
-- uma enquete ("Seu atendimento foi resolvido?" com as opções configuradas). O WhatsApp não entrega botões
-- de verdade para números comuns em grupos; a enquete é o "botão" (o cliente também pode digitar 1, 2 ou o
-- texto da opção). Cada opção define o que fazer: responder no grupo, avisar o grupo interno e/ou reabrir.
--
--  * closing_flows:   regras (pergunta, opções, grupos, tempos, grupo interno).
--  * closing_surveys: uma pergunta enviada (ou agendada) a um grupo e a resposta recebida.
-- =====================================================================

create table if not exists public.closing_flows (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null default public.default_company_id() references public.companies(id) on delete cascade,
  name              text not null default 'Pesquisa de encerramento',
  enabled           boolean not null default true,
  question          text not null default 'Seu atendimento foi resolvido?',
  -- [{ "label": "Sim, resolvido", "reply": "texto enviado ao grupo", "reopen": false, "notify": false }]
  options           jsonb not null default '[]'::jsonb,
  group_ids         uuid[] not null default '{}',
  delay_min         int  not null default 5   check (delay_min >= 0),
  expire_hours      int  not null default 24  check (expire_hours >= 1),
  notify_group_jid  text,
  notify_group_name text,
  mention_jids      text[] not null default '{}',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists closing_flows_company_idx on public.closing_flows (company_id);

create table if not exists public.closing_surveys (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references public.companies(id) on delete cascade,
  flow_id       uuid references public.closing_flows(id) on delete set null,
  group_id      uuid not null references public.groups(id) on delete cascade,
  instance_id   uuid references public.whatsapp_instances(id) on delete set null,
  group_jid     text not null,
  status        text not null default 'scheduled' check (status in ('scheduled', 'sent', 'answered', 'expired', 'cancelled')),
  send_at       timestamptz not null,
  sent_at       timestamptz,
  expires_at    timestamptz,
  poll_wa_id    text,
  poll_message  text,          -- mensagem da enquete (BufferJSON): a chave para abrir os votos
  question      text not null default '',
  options       jsonb not null default '[]'::jsonb,
  answer_label  text,
  answer_index  int,
  answered_by   text,
  answered_at   timestamptz,
  created_at    timestamptz not null default now()
);
-- uma só pergunta em andamento por grupo
create unique index if not exists closing_surveys_open_idx on public.closing_surveys (group_id) where status in ('scheduled', 'sent');
create index if not exists closing_surveys_poll_idx on public.closing_surveys (poll_wa_id) where poll_wa_id is not null;
create index if not exists closing_surveys_company_idx on public.closing_surveys (company_id, created_at desc);

alter table public.closing_flows   enable row level security;
alter table public.closing_surveys enable row level security;

drop policy if exists closing_flows_read on public.closing_flows;
create policy closing_flows_read on public.closing_flows for select
  using ((select public.is_active_user()) and company_id = (select public.current_company_id()));
drop policy if exists closing_flows_admin on public.closing_flows;
create policy closing_flows_admin on public.closing_flows for all
  using ((select public.is_admin()) and company_id = (select public.current_company_id()))
  with check ((select public.is_admin()) and company_id = (select public.current_company_id()));

-- respostas: leitura dos grupos que a pessoa vê (a escrita é do worker)
drop policy if exists closing_surveys_read on public.closing_surveys;
create policy closing_surveys_read on public.closing_surveys for select
  using ((select public.is_active_user()) and company_id = (select public.current_company_id()) and public.can_view_group(group_id));

-- ------------------------------------------------ métricas
create or replace function public.closing_metrics(p_days int default 30)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'days', p_days,
    'sent', count(*) filter (where status in ('sent', 'answered', 'expired')),
    'answered', count(*) filter (where status = 'answered'),
    'waiting', count(*) filter (where status in ('scheduled', 'sent')),
    'expired', count(*) filter (where status = 'expired'),
    'by_answer', coalesce((
      select jsonb_object_agg(a.answer_label, a.n) from (
        select answer_label, count(*) n from public.closing_surveys
         where company_id = public.current_company_id() and status = 'answered'
           and created_at >= now() - make_interval(days => p_days)
         group by answer_label) a), '{}'::jsonb)
  )
  from public.closing_surveys
  where company_id = public.current_company_id()
    and created_at >= now() - make_interval(days => p_days)
$$;
revoke all on function public.closing_metrics(int) from public, anon;
grant execute on function public.closing_metrics(int) to authenticated;

notify pgrst, 'reload schema';
$mig0149$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0150_broadcasts.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0150', $mig0150$
-- =====================================================================
-- Disparos: mensagens em massa para grupos e pessoas (Automações › Disparos).
--
-- O administrador escolhe o público por filtros (todos os grupos, etiquetas, setor, escolha manual; para
-- pessoas: etiquetas dos contatos e das conversas privadas ou números escolhidos), escreve a mensagem
-- (com {nome}, {primeiro_nome} e {grupo}) e envia agora ou agenda. O worker envia no ritmo configurado
-- (intervalo aleatório entre mensagens, pausa a cada lote e limite em 24 h) para proteger o número.
--
--  * broadcast_campaigns:  a campanha (mensagem, agenda, estado).
--  * broadcast_recipients: um destinatário por linha (grupo ou pessoa), com o resultado do envio.
--  * app_settings.broadcast_*: ritmo de envio da empresa.
--  * broadcast_audience / broadcast_create / broadcast_set_status / broadcast_counts: funções do painel.
--
-- Por enquanto só quem administra a plataforma (administrador geral) usa os disparos: can_use_broadcasts().
-- Para liberar aos administradores de cada empresa, troque is_platform_admin() por is_admin() nessa função
-- (e o requirePlatformAdmin das telas por requireAdmin). O envio é do worker (service_role).
-- =====================================================================

alter table public.app_settings add column if not exists broadcast_min_delay_s int not null default 8;
alter table public.app_settings add column if not exists broadcast_max_delay_s int not null default 25;
alter table public.app_settings add column if not exists broadcast_batch_size int not null default 40;
alter table public.app_settings add column if not exists broadcast_batch_pause_min int not null default 5;
alter table public.app_settings add column if not exists broadcast_daily_limit int not null default 200;

-- quem pode usar os disparos (hoje: administrador geral da plataforma)
create or replace function public.can_use_broadcasts()
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_active_user() and public.is_platform_admin()
$$;
revoke all on function public.can_use_broadcasts() from public, anon;
grant execute on function public.can_use_broadcasts() to authenticated;

create table if not exists public.broadcast_campaigns (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null default public.default_company_id() references public.companies(id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 120),
  target       text not null check (target in ('groups', 'people')),
  -- filtro usado para montar o público (fica de registro)
  audience     jsonb not null default '{}'::jsonb,
  -- número que envia aos grupos é o de cada grupo; para pessoas, este
  instance_id  uuid references public.whatsapp_instances(id) on delete set null,
  message      text not null check (length(btrim(message)) between 1 and 4000),
  status       text not null default 'scheduled'
               check (status in ('scheduled', 'running', 'paused', 'done', 'cancelled')),
  scheduled_at timestamptz not null default now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists broadcast_campaigns_company_idx on public.broadcast_campaigns (company_id, created_at desc);
create index if not exists broadcast_campaigns_active_idx on public.broadcast_campaigns (scheduled_at) where status in ('scheduled', 'running');

create table if not exists public.broadcast_recipients (
  id            uuid primary key default gen_random_uuid(),
  campaign_id   uuid not null references public.broadcast_campaigns(id) on delete cascade,
  company_id    uuid not null references public.companies(id) on delete cascade,
  kind          text not null check (kind in ('group', 'person')),
  group_id      uuid references public.groups(id) on delete set null,
  name          text,
  phone         text,
  jid           text,
  instance_id   uuid references public.whatsapp_instances(id) on delete set null,
  status        text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  error         text,
  wa_message_id text,
  sent_at       timestamptz,
  created_at    timestamptz not null default now()
);
create unique index if not exists broadcast_recipients_once_idx
  on public.broadcast_recipients (campaign_id, coalesce(group_id::text, phone));
create index if not exists broadcast_recipients_pending_idx on public.broadcast_recipients (campaign_id, created_at) where status = 'pending';
create index if not exists broadcast_recipients_sent_idx on public.broadcast_recipients (instance_id, sent_at) where status = 'sent';

alter table public.broadcast_campaigns  enable row level security;
alter table public.broadcast_recipients enable row level security;
drop policy if exists broadcast_campaigns_read on public.broadcast_campaigns;
create policy broadcast_campaigns_read on public.broadcast_campaigns for select
  using ((select public.can_use_broadcasts()) and company_id = (select public.current_company_id()));
drop policy if exists broadcast_recipients_read on public.broadcast_recipients;
create policy broadcast_recipients_read on public.broadcast_recipients for select
  using ((select public.can_use_broadcasts()) and company_id = (select public.current_company_id()));
revoke all on public.broadcast_campaigns, public.broadcast_recipients from anon;
grant select on public.broadcast_campaigns, public.broadcast_recipients to authenticated;
grant select, insert, update, delete on public.broadcast_campaigns, public.broadcast_recipients to service_role;

do $$
begin
  begin alter publication supabase_realtime add table public.broadcast_campaigns; exception when others then null; end;
  begin alter publication supabase_realtime add table public.broadcast_recipients; exception when others then null; end;
end $$;

-- ------------------------------------------------ público
-- Filtro (jsonb):
--   target        'groups' | 'people'
--   all           true = todos (grupos ativos, ou todas as pessoas com telefone)
--   tag_ids       etiquetas; tag_mode 'any' (qualquer uma, padrão) ou 'all' (todas)
--   exclude_tag_ids  quem tem alguma dessas etiquetas fica de fora
--   sector_id     (grupos) só os grupos do setor
--   group_ids     (grupos) escolhidos à mão, somam ao filtro
--   phones        (pessoas) números escolhidos à mão, somam ao filtro
-- Sem nenhum critério o resultado é vazio (nunca "todos" por engano).
create or replace function public.broadcast_audience(p_filter jsonb)
returns table (kind text, group_id uuid, name text, phone text, jid text, instance_id uuid)
language plpgsql stable security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_target text := coalesce(p_filter->>'target', 'groups');
  v_all boolean := coalesce((p_filter->>'all')::boolean, false);
  v_mode text := case when p_filter->>'tag_mode' = 'all' then 'all' else 'any' end;
  v_tags uuid[] := coalesce(array(select jsonb_array_elements_text(p_filter->'tag_ids')::uuid), '{}');
  v_exclude uuid[] := coalesce(array(select jsonb_array_elements_text(p_filter->'exclude_tag_ids')::uuid), '{}');
  v_sector uuid := nullif(p_filter->>'sector_id', '')::uuid;
  v_groups uuid[] := coalesce(array(select jsonb_array_elements_text(p_filter->'group_ids')::uuid), '{}');
  v_phones text[] := coalesce(array(select public.br_phone(x) from jsonb_array_elements_text(p_filter->'phones') x), '{}');
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;

  if v_target = 'groups' then
    return query
      select 'group'::text, g.id, g.name, null::text, g.jid, g.instance_id
        from public.groups g
       where g.company_id = v_company and g.removed_at is null
         and (v_all or g.id = any(v_groups)
              -- etiquetas e setor juntos: precisa cumprir os dois
              or ((cardinality(v_tags) > 0 or v_sector is not null)
                  and (cardinality(v_tags) = 0 or case when v_mode = 'all' then g.tags @> v_tags else g.tags && v_tags end)
                  and (v_sector is null or g.sector_id = v_sector)))
         and not (g.tags && v_exclude)
       order by g.name;
    return;
  end if;

  return query
    with src as (
      select public.br_phone(k.phone) as ph, k.name as nm, k.tags as tg
        from public.contacts k where k.company_id = v_company and public.br_phone(k.phone) is not null
      union all
      select public.br_phone(c.phone), c.name, c.tags
        from public.private_chats c
       where c.company_id = v_company and public.br_phone(c.phone) is not null and c.jid not like '%@g.us'
      union all
      select public.br_phone(w.phone), coalesce(w.name, w.notify), '{}'::uuid[]
        from public.wa_contacts w
       where w.company_id = v_company and public.br_phone(w.phone) is not null
         and w.jid not like '%@g.us' and w.jid not like '%@broadcast' and w.jid not like '%@newsletter'
    ), keyed as (
      select public.phone_key(s.ph) as k, s.ph, s.nm, s.tg from src s
    ), merged as (
      -- uma linha por pessoa (mesmo número, com ou sem o 9), com as etiquetas de todos os cadastros
      select max(kd.ph) as ph,
             (array_agg(kd.nm) filter (where kd.nm is not null))[1] as nm,
             coalesce(array_agg(distinct t) filter (where t is not null), '{}'::uuid[]) as tags
        from keyed kd
        left join lateral unnest(kd.tg) as t on true
       group by kd.k
    )
    select 'person'::text, null::uuid, m.nm, m.ph, null::text, null::uuid
      from merged m
     where (v_all or m.ph = any(v_phones)
            or (cardinality(v_tags) > 0
                and case when v_mode = 'all' then m.tags @> v_tags else m.tags && v_tags end))
       and not (m.tags && v_exclude)
     order by m.nm nulls last, m.ph;
end;
$$;
revoke all on function public.broadcast_audience(jsonb) from public, anon;
grant execute on function public.broadcast_audience(jsonb) to authenticated;

-- Prévia para a tela: total exato e as primeiras linhas (a API limita as respostas, por isso volta em jsonb).
-- p_search filtra por nome ou telefone (lista de escolha manual).
create or replace function public.broadcast_preview(p_filter jsonb, p_limit int default 500, p_search text default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_term text := nullif(btrim(coalesce(p_search, '')), '');
  v_digits text := nullif(regexp_replace(coalesce(p_search, ''), '\D', '', 'g'), '');
  v_out jsonb;
begin
  select jsonb_build_object(
           'total', count(*),
           'rows', coalesce(jsonb_agg(jsonb_build_object('key', coalesce(x.group_id::text, x.phone), 'name', x.name,
                     'sub', case when x.kind = 'person' then x.phone end) order by x.rn) filter (where x.rn <= greatest(p_limit, 0)), '[]'::jsonb))
    into v_out
    from (select a.*, row_number() over () as rn
            from public.broadcast_audience(p_filter) a
           where v_term is null or a.name ilike '%' || v_term || '%' or (v_digits is not null and a.phone like '%' || v_digits || '%')) x;
  return v_out;
end;
$$;
revoke all on function public.broadcast_preview(jsonb, int, text) from public, anon;
grant execute on function public.broadcast_preview(jsonb, int, text) to authenticated;

-- ------------------------------------------------ criar e enviar/agendar
-- p_skip: chaves dos destinatários que o usuário desmarcou na revisão (id do grupo ou telefone)
create or replace function public.broadcast_create(
  p_name text, p_filter jsonb, p_message text, p_instance_id uuid default null,
  p_scheduled_at timestamptz default null, p_skip text[] default '{}')
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_target text := coalesce(p_filter->>'target', 'groups');
  v_msg text := nullif(btrim(coalesce(p_message, '')), '');
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_id uuid;
  v_n int;
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  if v_target not in ('groups', 'people') then
    raise exception 'Escolha para quem enviar: grupos ou pessoas.';
  end if;
  if v_name is null then
    raise exception 'Dê um nome ao disparo.';
  end if;
  if v_msg is null then
    raise exception 'Escreva a mensagem.';
  end if;
  if length(v_msg) > 4000 then
    raise exception 'A mensagem passa de 4000 caracteres.';
  end if;
  if v_target = 'people' then
    if p_instance_id is null or not exists (select 1 from public.whatsapp_instances i where i.id = p_instance_id and i.company_id = v_company) then
      raise exception 'Escolha o número do WhatsApp que envia.';
    end if;
  end if;

  insert into public.broadcast_campaigns (company_id, name, target, audience, instance_id, message, status, scheduled_at, created_by)
  values (v_company, v_name, v_target, p_filter, case when v_target = 'people' then p_instance_id end, v_msg,
          'scheduled', coalesce(p_scheduled_at, now()), auth.uid())
  returning id into v_id;

  insert into public.broadcast_recipients (campaign_id, company_id, kind, group_id, name, phone, jid, instance_id)
  select v_id, v_company, a.kind, a.group_id, a.name, a.phone, a.jid,
         case when v_target = 'people' then p_instance_id else a.instance_id end
    from public.broadcast_audience(p_filter) a
   where coalesce(a.group_id::text, a.phone) <> all (coalesce(p_skip, '{}'));
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'O público está vazio: nenhum destinatário para enviar.';
  end if;
  if v_n > 5000 then
    raise exception 'No máximo 5000 destinatários por disparo (são %).', v_n;
  end if;

  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary, details)
  select v_company, p.id, p.email, p.full_name, 'atendimento', 'criou', 'broadcast_campaigns', v_id::text,
         'Criou o disparo "' || v_name || '" para ' || v_n || case when v_target = 'groups' then ' grupo(s)' else ' pessoa(s)' end,
         jsonb_build_object('agendado_para', coalesce(p_scheduled_at, now()))
    from public.profiles p where p.id = auth.uid();
  return v_id;
end;
$$;
revoke all on function public.broadcast_create(text, jsonb, text, uuid, timestamptz, text[]) from public, anon;
grant execute on function public.broadcast_create(text, jsonb, text, uuid, timestamptz, text[]) to authenticated;

-- ------------------------------------------------ pausar, retomar, cancelar
create or replace function public.broadcast_set_status(p_id uuid, p_action text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_c public.broadcast_campaigns;
  v_summary text;
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  select * into v_c from public.broadcast_campaigns where id = p_id and company_id = public.current_company_id() for update;
  if not found then
    raise exception 'Disparo não encontrado.';
  end if;
  if v_c.status in ('done', 'cancelled') then
    raise exception 'Este disparo já terminou.';
  end if;

  if p_action = 'pause' then
    update public.broadcast_campaigns set status = 'paused' where id = p_id;
    v_summary := 'Pausou';
  elsif p_action = 'resume' then
    if v_c.status <> 'paused' then
      raise exception 'Só dá para retomar um disparo pausado.';
    end if;
    update public.broadcast_campaigns
       set status = case when started_at is null then 'scheduled' else 'running' end,
           scheduled_at = case when started_at is null then greatest(scheduled_at, now()) else scheduled_at end
     where id = p_id;
    v_summary := 'Retomou';
  elsif p_action = 'cancel' then
    update public.broadcast_campaigns set status = 'cancelled', finished_at = now() where id = p_id;
    update public.broadcast_recipients set status = 'skipped', error = 'Disparo cancelado' where campaign_id = p_id and status = 'pending';
    v_summary := 'Cancelou';
  else
    raise exception 'Ação inválida.';
  end if;

  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary)
  select v_c.company_id, p.id, p.email, p.full_name, 'atendimento', 'alterou', 'broadcast_campaigns', p_id::text,
         v_summary || ' o disparo "' || v_c.name || '"'
    from public.profiles p where p.id = auth.uid();
end;
$$;
revoke all on function public.broadcast_set_status(uuid, text) from public, anon;
grant execute on function public.broadcast_set_status(uuid, text) to authenticated;

-- ------------------------------------------------ contagens por situação
create or replace function public.broadcast_counts()
returns table (campaign_id uuid, status text, n bigint)
language sql stable set search_path = public as $$
  select r.campaign_id, r.status, count(*)
    from public.broadcast_recipients r
   where r.company_id = public.current_company_id() and public.can_use_broadcasts()
   group by r.campaign_id, r.status
$$;
revoke all on function public.broadcast_counts() from public, anon;
grant execute on function public.broadcast_counts() to authenticated;

notify pgrst, 'reload schema';
$mig0150$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0151_broadcasts_phase2.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0151', $mig0151$
-- =====================================================================
-- Disparos, fase 2: mídia, variações do texto, públicos salvos, números importados (CSV),
-- janela de horário, reenvio das falhas e opt-out.
--
--  * broadcast_campaigns: variants (textos alternativos sorteados por destinatário), media_* (imagem,
--    vídeo, documento ou áudio guardado no Storage), window_* (só enviar em certos dias e horas) e
--    optout_footer (rodapé "responda SAIR" nas mensagens a pessoas). A mensagem pode ficar vazia
--    quando há arquivo (a legenda é opcional).
--  * broadcast_optouts: quem pediu para não receber. Fica de fora dos públicos e, por garantia, o worker
--    confere de novo antes de cada envio. O pedido chega por resposta ("SAIR") a um disparo recente
--    ou é cadastrado à mão.
--  * broadcast_audiences: públicos salvos (nome + filtro) para reutilizar.
--  * broadcast_audience: passa a aceitar números extras (filter.extra = [{phone, name}], vindos do CSV),
--    tira quem fez opt-out e dá prioridade ao nome do cadastro do sistema.
--  * broadcast_create: novos parâmetros. broadcast_retry_failed: devolve as falhas para a fila.
-- =====================================================================

alter table public.broadcast_campaigns add column if not exists variants text[] not null default '{}';
alter table public.broadcast_campaigns add column if not exists media_path text;
alter table public.broadcast_campaigns add column if not exists media_mime text;
alter table public.broadcast_campaigns add column if not exists media_name text;
alter table public.broadcast_campaigns add column if not exists media_type text;
alter table public.broadcast_campaigns add column if not exists window_enabled boolean not null default false;
alter table public.broadcast_campaigns add column if not exists window_days int[] not null default '{1,2,3,4,5}';
alter table public.broadcast_campaigns add column if not exists window_start text not null default '08:00';
alter table public.broadcast_campaigns add column if not exists window_end text not null default '18:00';
alter table public.broadcast_campaigns add column if not exists optout_footer boolean not null default true;

do $$
begin
  begin
    alter table public.broadcast_campaigns add constraint broadcast_campaigns_media_type_check
      check (media_type is null or media_type in ('image', 'video', 'document', 'audio'));
  exception when duplicate_object then null;
  end;
  -- a mensagem pode ficar vazia quando há arquivo (a função de criação confere)
  alter table public.broadcast_campaigns drop constraint if exists broadcast_campaigns_message_check;
  alter table public.broadcast_campaigns add constraint broadcast_campaigns_message_check check (length(message) <= 4000);
end $$;

-- ------------------------------------------------ opt-out
create table if not exists public.broadcast_optouts (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.default_company_id() references public.companies(id) on delete cascade,
  phone      text not null,
  name       text,
  source     text not null default 'manual' check (source in ('reply', 'manual')),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists broadcast_optouts_phone_idx on public.broadcast_optouts (company_id, public.phone_key(phone));
alter table public.broadcast_optouts enable row level security;
drop policy if exists broadcast_optouts_read on public.broadcast_optouts;
create policy broadcast_optouts_read on public.broadcast_optouts for select
  using ((select public.can_use_broadcasts()) and company_id = (select public.current_company_id()));
revoke all on public.broadcast_optouts from anon;
grant select on public.broadcast_optouts to authenticated;
grant select, insert, update, delete on public.broadcast_optouts to service_role;

create or replace function public.broadcast_optout_add(p_phone text, p_name text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_phone text := public.br_phone(p_phone);
  v_id uuid;
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  if v_phone is null or length(v_phone) < 12 then
    raise exception 'Informe o telefone com DDD.';
  end if;
  insert into public.broadcast_optouts (company_id, phone, name, source, created_by)
  values (v_company, v_phone, nullif(btrim(coalesce(p_name, '')), ''), 'manual', auth.uid())
  on conflict (company_id, public.phone_key(phone)) do update set name = coalesce(excluded.name, public.broadcast_optouts.name)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.broadcast_optout_add(text, text) from public, anon;
grant execute on function public.broadcast_optout_add(text, text) to authenticated;

create or replace function public.broadcast_optout_remove(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  delete from public.broadcast_optouts where id = p_id and company_id = public.current_company_id();
end;
$$;
revoke all on function public.broadcast_optout_remove(uuid) from public, anon;
grant execute on function public.broadcast_optout_remove(uuid) to authenticated;

-- O worker chama quando alguém responde "SAIR" no privado. Só vale para quem recebeu um disparo nos
-- últimos 14 dias (uma conversa comum com a palavra "sair" não cadastra ninguém). Devolve true se cadastrou.
create or replace function public.broadcast_register_optout(p_instance_id uuid, p_jid text, p_alt text default null, p_name text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_company uuid;
  v_phone text;
begin
  select company_id into v_company from public.whatsapp_instances where id = p_instance_id;
  if v_company is null then
    return false;
  end if;
  v_phone := public.br_phone(split_part(coalesce(nullif(p_alt, ''), p_jid), '@', 1));
  if p_jid like '%@lid' and nullif(p_alt, '') is null then
    select public.br_phone(w.phone) into v_phone from public.wa_contacts w
     where w.instance_id = p_instance_id and w.jid = p_jid and w.phone is not null limit 1;
  end if;
  if v_phone is null then
    return false;
  end if;
  if not exists (
    select 1 from public.broadcast_recipients r
     where r.company_id = v_company and r.kind = 'person' and r.status = 'sent'
       and r.sent_at > now() - interval '14 days'
       and public.phone_key(r.phone) = public.phone_key(v_phone)
  ) then
    return false;
  end if;
  insert into public.broadcast_optouts (company_id, phone, name, source)
  values (v_company, v_phone, nullif(btrim(coalesce(p_name, '')), ''), 'reply')
  on conflict (company_id, public.phone_key(phone)) do nothing;
  return true;
end;
$$;
revoke all on function public.broadcast_register_optout(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.broadcast_register_optout(uuid, text, text, text) to service_role;

-- ------------------------------------------------ públicos salvos
create table if not exists public.broadcast_audiences (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null default public.default_company_id() references public.companies(id) on delete cascade,
  name       text not null check (length(btrim(name)) between 1 and 80),
  target     text not null check (target in ('groups', 'people')),
  filter     jsonb not null default '{}'::jsonb,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index if not exists broadcast_audiences_name_idx on public.broadcast_audiences (company_id, lower(name));
alter table public.broadcast_audiences enable row level security;
drop policy if exists broadcast_audiences_read on public.broadcast_audiences;
create policy broadcast_audiences_read on public.broadcast_audiences for select
  using ((select public.can_use_broadcasts()) and company_id = (select public.current_company_id()));
revoke all on public.broadcast_audiences from anon;
grant select on public.broadcast_audiences to authenticated;
grant select, insert, update, delete on public.broadcast_audiences to service_role;

create or replace function public.broadcast_audience_save(p_name text, p_filter jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_target text := coalesce(p_filter->>'target', 'groups');
  v_id uuid;
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  if v_name is null then
    raise exception 'Dê um nome ao público.';
  end if;
  if v_target not in ('groups', 'people') then
    raise exception 'Escolha para quem enviar: grupos ou pessoas.';
  end if;
  insert into public.broadcast_audiences (company_id, name, target, filter, created_by)
  values (public.current_company_id(), v_name, v_target, p_filter, auth.uid())
  on conflict (company_id, lower(name)) do update set target = excluded.target, filter = excluded.filter
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.broadcast_audience_save(text, jsonb) from public, anon;
grant execute on function public.broadcast_audience_save(text, jsonb) to authenticated;

create or replace function public.broadcast_audience_delete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  delete from public.broadcast_audiences where id = p_id and company_id = public.current_company_id();
end;
$$;
revoke all on function public.broadcast_audience_delete(uuid) from public, anon;
grant execute on function public.broadcast_audience_delete(uuid) to authenticated;

-- ------------------------------------------------ público (agora com números extras e opt-out)
-- Filtro: o da 0150 + extra = [{phone, name}] (pessoas; entram sempre, vêm do CSV).
create or replace function public.broadcast_audience(p_filter jsonb)
returns table (kind text, group_id uuid, name text, phone text, jid text, instance_id uuid)
language plpgsql stable security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_target text := coalesce(p_filter->>'target', 'groups');
  v_all boolean := coalesce((p_filter->>'all')::boolean, false);
  v_mode text := case when p_filter->>'tag_mode' = 'all' then 'all' else 'any' end;
  v_tags uuid[] := coalesce(array(select jsonb_array_elements_text(p_filter->'tag_ids')::uuid), '{}');
  v_exclude uuid[] := coalesce(array(select jsonb_array_elements_text(p_filter->'exclude_tag_ids')::uuid), '{}');
  v_sector uuid := nullif(p_filter->>'sector_id', '')::uuid;
  v_groups uuid[] := coalesce(array(select jsonb_array_elements_text(p_filter->'group_ids')::uuid), '{}');
  v_phones text[] := coalesce(array(select public.br_phone(x) from jsonb_array_elements_text(p_filter->'phones') x), '{}');
  v_extra jsonb := case when jsonb_typeof(p_filter->'extra') = 'array' then p_filter->'extra' else '[]'::jsonb end;
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;

  if v_target = 'groups' then
    return query
      select 'group'::text, g.id, g.name, null::text, g.jid, g.instance_id
        from public.groups g
       where g.company_id = v_company and g.removed_at is null
         and (v_all or g.id = any(v_groups)
              -- etiquetas e setor juntos: precisa cumprir os dois
              or ((cardinality(v_tags) > 0 or v_sector is not null)
                  and (cardinality(v_tags) = 0 or case when v_mode = 'all' then g.tags @> v_tags else g.tags && v_tags end)
                  and (v_sector is null or g.sector_id = v_sector)))
         and not (g.tags && v_exclude)
       order by g.name;
    return;
  end if;

  return query
    with extra as (
      select public.br_phone(e->>'phone') as ph, nullif(btrim(coalesce(e->>'name', '')), '') as nm
        from jsonb_array_elements(v_extra) e
    ), src as (
      select public.br_phone(k.phone) as ph, k.name as nm, k.tags as tg, 1 as pr
        from public.contacts k where k.company_id = v_company and public.br_phone(k.phone) is not null
      union all
      select public.br_phone(c.phone), c.name, c.tags, 2
        from public.private_chats c
       where c.company_id = v_company and public.br_phone(c.phone) is not null and c.jid not like '%@g.us'
      union all
      select public.br_phone(w.phone), coalesce(w.name, w.notify), '{}'::uuid[], 3
        from public.wa_contacts w
       where w.company_id = v_company and public.br_phone(w.phone) is not null
         and w.jid not like '%@g.us' and w.jid not like '%@broadcast' and w.jid not like '%@newsletter'
      union all
      select x.ph, x.nm, '{}'::uuid[], 4 from extra x where x.ph is not null and length(x.ph) >= 12
    ), keyed as (
      select public.phone_key(s.ph) as k, s.ph, s.nm, s.tg, s.pr from src s
    ), merged as (
      -- uma linha por pessoa (mesmo número, com ou sem o 9), com as etiquetas de todos os cadastros
      select max(kd.ph) as ph,
             (array_agg(kd.nm order by kd.pr) filter (where kd.nm is not null))[1] as nm,
             coalesce(array_agg(distinct t) filter (where t is not null), '{}'::uuid[]) as tags,
             bool_or(kd.pr = 4) as imported
        from keyed kd
        left join lateral unnest(kd.tg) as t on true
       group by kd.k
    )
    select 'person'::text, null::uuid, m.nm, m.ph, null::text, null::uuid
      from merged m
     where (v_all or m.imported or m.ph = any(v_phones)
            or (cardinality(v_tags) > 0
                and case when v_mode = 'all' then m.tags @> v_tags else m.tags && v_tags end))
       and not (m.tags && v_exclude)
       and not exists (select 1 from public.broadcast_optouts o
                        where o.company_id = v_company and public.phone_key(o.phone) = public.phone_key(m.ph))
     order by m.nm nulls last, m.ph;
end;
$$;

-- ------------------------------------------------ criar (novos parâmetros)
drop function if exists public.broadcast_create(text, jsonb, text, uuid, timestamptz, text[]);
-- p_variants: textos alternativos; p_media: {path, mime, name, type}; p_window: {days, start, end} (null = sem janela)
create or replace function public.broadcast_create(
  p_name text, p_filter jsonb, p_message text, p_instance_id uuid default null,
  p_scheduled_at timestamptz default null, p_skip text[] default '{}',
  p_variants text[] default '{}', p_media jsonb default null, p_window jsonb default null,
  p_optout_footer boolean default true)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_target text := coalesce(p_filter->>'target', 'groups');
  v_msg text := coalesce(btrim(coalesce(p_message, '')), '');
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_variants text[] := coalesce(array(select btrim(x) from unnest(coalesce(p_variants, '{}')) x where btrim(x) <> ''), '{}');
  v_media_path text := nullif(p_media->>'path', '');
  v_media_type text := nullif(p_media->>'type', '');
  v_days int[];
  v_start text;
  v_end text;
  v_id uuid;
  v_n int;
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  if v_target not in ('groups', 'people') then
    raise exception 'Escolha para quem enviar: grupos ou pessoas.';
  end if;
  if v_name is null then
    raise exception 'Dê um nome ao disparo.';
  end if;
  if v_msg = '' and v_media_path is null then
    raise exception 'Escreva a mensagem ou anexe um arquivo.';
  end if;
  if length(v_msg) > 4000 or exists (select 1 from unnest(v_variants) x where length(x) > 4000) then
    raise exception 'A mensagem passa de 4000 caracteres.';
  end if;
  if cardinality(v_variants) > 4 then
    raise exception 'No máximo 4 variações além do texto principal.';
  end if;
  if cardinality(v_variants) > 0 and v_msg = '' then
    raise exception 'Escreva o texto principal para usar variações.';
  end if;
  if v_media_path is not null then
    if v_media_path not like v_company::text || '/%' then
      raise exception 'Arquivo inválido.';
    end if;
    if v_media_type is null or v_media_type not in ('image', 'video', 'document', 'audio') then
      raise exception 'Tipo de arquivo inválido.';
    end if;
  end if;
  if v_target = 'people' then
    if p_instance_id is null or not exists (select 1 from public.whatsapp_instances i where i.id = p_instance_id and i.company_id = v_company) then
      raise exception 'Escolha o número do WhatsApp que envia.';
    end if;
  end if;
  if p_window is not null and jsonb_typeof(p_window) = 'object' then
    v_days := coalesce(array(select jsonb_array_elements_text(p_window->'days')::int), '{}');
    v_start := coalesce(p_window->>'start', '08:00');
    v_end := coalesce(p_window->>'end', '18:00');
    if cardinality(v_days) = 0 or exists (select 1 from unnest(v_days) d where d < 0 or d > 6) then
      raise exception 'Escolha os dias da semana do horário de envio.';
    end if;
    if v_start !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or v_end !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or v_start = v_end then
      raise exception 'Horário de envio inválido.';
    end if;
  end if;

  insert into public.broadcast_campaigns (company_id, name, target, audience, instance_id, message, status, scheduled_at, created_by,
                                          variants, media_path, media_mime, media_name, media_type,
                                          window_enabled, window_days, window_start, window_end, optout_footer)
  values (v_company, v_name, v_target, p_filter, case when v_target = 'people' then p_instance_id end, v_msg,
          'scheduled', coalesce(p_scheduled_at, now()), auth.uid(),
          v_variants, v_media_path, nullif(p_media->>'mime', ''), nullif(p_media->>'name', ''), v_media_type,
          v_days is not null, coalesce(v_days, '{1,2,3,4,5}'), coalesce(v_start, '08:00'), coalesce(v_end, '18:00'),
          coalesce(p_optout_footer, true) and v_target = 'people')
  returning id into v_id;

  insert into public.broadcast_recipients (campaign_id, company_id, kind, group_id, name, phone, jid, instance_id)
  select v_id, v_company, a.kind, a.group_id, a.name, a.phone, a.jid,
         case when v_target = 'people' then p_instance_id else a.instance_id end
    from public.broadcast_audience(p_filter) a
   where coalesce(a.group_id::text, a.phone) <> all (coalesce(p_skip, '{}'));
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'O público está vazio: nenhum destinatário para enviar.';
  end if;
  if v_n > 5000 then
    raise exception 'No máximo 5000 destinatários por disparo (são %).', v_n;
  end if;

  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary, details)
  select v_company, p.id, p.email, p.full_name, 'atendimento', 'criou', 'broadcast_campaigns', v_id::text,
         'Criou o disparo "' || v_name || '" para ' || v_n || case when v_target = 'groups' then ' grupo(s)' else ' pessoa(s)' end,
         jsonb_build_object('agendado_para', coalesce(p_scheduled_at, now()), 'com_arquivo', v_media_path is not null,
                            'variacoes', cardinality(v_variants), 'janela', v_days is not null)
    from public.profiles p where p.id = auth.uid();
  return v_id;
end;
$$;
revoke all on function public.broadcast_create(text, jsonb, text, uuid, timestamptz, text[], text[], jsonb, jsonb, boolean) from public, anon;
grant execute on function public.broadcast_create(text, jsonb, text, uuid, timestamptz, text[], text[], jsonb, jsonb, boolean) to authenticated;

-- ------------------------------------------------ reenviar as falhas
-- As que "ficaram enviando" por uma queda do sistema não voltam (podem ter sido enviadas: reenviar duplicaria).
create or replace function public.broadcast_retry_failed(p_id uuid)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_c public.broadcast_campaigns;
  v_n int;
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  select * into v_c from public.broadcast_campaigns where id = p_id and company_id = public.current_company_id() for update;
  if not found then
    raise exception 'Disparo não encontrado.';
  end if;
  if v_c.status = 'cancelled' then
    raise exception 'Este disparo foi cancelado.';
  end if;
  update public.broadcast_recipients
     set status = 'pending', error = null
   where campaign_id = p_id and status = 'failed' and coalesce(error, '') not like 'Interrompido%';
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'Não há falhas para reenviar.';
  end if;
  if v_c.status = 'done' then
    update public.broadcast_campaigns set status = 'running', finished_at = null where id = p_id;
  end if;
  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary)
  select v_c.company_id, p.id, p.email, p.full_name, 'atendimento', 'alterou', 'broadcast_campaigns', p_id::text,
         'Reenviou ' || v_n || ' falha(s) do disparo "' || v_c.name || '"'
    from public.profiles p where p.id = auth.uid();
  return v_n;
end;
$$;
revoke all on function public.broadcast_retry_failed(uuid) from public, anon;
grant execute on function public.broadcast_retry_failed(uuid) to authenticated;

notify pgrst, 'reload schema';
$mig0151$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0152_broadcasts_phase3.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0152', $mig0152$
-- =====================================================================
-- Disparos, fase 3: recorrência, relatório (entregue / lido / respondeu) e filtro "sem conversa há X dias".
--
--  * Recorrência: um disparo recorrente é uma campanha "série" (status 'series', sem destinatários) com
--    recurrence = {freq: daily|weekly|monthly, time, days, day_of_month, until}. No horário, o worker
--    chama broadcast_spawn_due(): ela cria uma campanha filha (series_id) com o público recalculado
--    na hora, e agenda a próxima. Se a filha anterior ainda não terminou, ou o público está vazio, pula.
--  * Relatório: broadcast_recipients ganha delivered_at, read_at e replied_at. O worker grava os recibos
--    do WhatsApp (broadcast_track) e a resposta da pessoa (broadcast_register_reply, até 7 dias depois).
--    broadcast_report(id) soma tudo (de uma série, soma as filhas).
--  * Filtro inactive_days: grupos sem mensagem, ou pessoas sem conversa privada, há pelo menos N dias.
--  * broadcast_audience_for(empresa, filtro): o público sem depender do usuário logado (a série usa no
--    worker). broadcast_audience continua exigindo o administrador geral e chama a anterior.
-- =====================================================================

alter table public.broadcast_recipients add column if not exists delivered_at timestamptz;
alter table public.broadcast_recipients add column if not exists read_at timestamptz;
alter table public.broadcast_recipients add column if not exists replied_at timestamptz;
create index if not exists broadcast_recipients_wa_idx on public.broadcast_recipients (wa_message_id) where wa_message_id is not null;

alter table public.broadcast_campaigns add column if not exists recurrence jsonb;
alter table public.broadcast_campaigns add column if not exists next_run_at timestamptz;
alter table public.broadcast_campaigns add column if not exists series_id uuid references public.broadcast_campaigns(id) on delete set null;
alter table public.broadcast_campaigns add column if not exists last_run_at timestamptz;
alter table public.broadcast_campaigns add column if not exists last_run_note text;
create index if not exists broadcast_campaigns_series_idx on public.broadcast_campaigns (series_id) where series_id is not null;
create index if not exists broadcast_campaigns_due_idx on public.broadcast_campaigns (next_run_at) where status = 'series';

do $$
begin
  alter table public.broadcast_campaigns drop constraint if exists broadcast_campaigns_status_check;
  alter table public.broadcast_campaigns add constraint broadcast_campaigns_status_check
    check (status in ('scheduled', 'running', 'paused', 'done', 'cancelled', 'series'));
end $$;

-- ------------------------------------------------ recibos e respostas (worker)
-- status do WhatsApp: 3 entregue, 4 lida, 5 reproduzida. Só avança.
create or replace function public.broadcast_track(p_wa_message_id text, p_status int)
returns void language sql security definer set search_path = public as $$
  update public.broadcast_recipients
     set delivered_at = coalesce(delivered_at, now()),
         read_at = case when p_status >= 4 then coalesce(read_at, now()) else read_at end
   where wa_message_id = p_wa_message_id and status = 'sent' and p_status >= 3
     and (delivered_at is null or (p_status >= 4 and read_at is null))
$$;
revoke all on function public.broadcast_track(text, int) from public, anon, authenticated;
grant execute on function public.broadcast_track(text, int) to service_role;

-- A pessoa respondeu a um disparo (últimos 7 dias): conta como resposta. Devolve quantos marcou.
create or replace function public.broadcast_register_reply(p_instance_id uuid, p_jid text, p_alt text default null)
returns int language plpgsql security definer set search_path = public as $$
declare
  v_company uuid;
  v_phone text;
  v_n int;
begin
  select company_id into v_company from public.whatsapp_instances where id = p_instance_id;
  if v_company is null then
    return 0;
  end if;
  v_phone := public.br_phone(split_part(coalesce(nullif(p_alt, ''), p_jid), '@', 1));
  if p_jid like '%@lid' and nullif(p_alt, '') is null then
    select public.br_phone(w.phone) into v_phone from public.wa_contacts w
     where w.instance_id = p_instance_id and w.jid = p_jid and w.phone is not null limit 1;
  end if;
  if v_phone is null then
    return 0;
  end if;
  update public.broadcast_recipients
     set replied_at = now()
   where company_id = v_company and kind = 'person' and status = 'sent' and replied_at is null
     and sent_at > now() - interval '7 days'
     and public.phone_key(phone) = public.phone_key(v_phone);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.broadcast_register_reply(uuid, text, text) from public, anon, authenticated;
grant execute on function public.broadcast_register_reply(uuid, text, text) to service_role;

-- ------------------------------------------------ público por empresa (com "sem conversa há X dias")
-- Filtro: o da 0151 + inactive_days (grupos: sem mensagem há N dias; pessoas: sem conversa privada há N dias).
create or replace function public.broadcast_audience_for(p_company uuid, p_filter jsonb)
returns table (kind text, group_id uuid, name text, phone text, jid text, instance_id uuid)
language plpgsql stable security definer set search_path = public as $$
declare
  v_company uuid := p_company;
  v_target text := coalesce(p_filter->>'target', 'groups');
  v_all boolean := coalesce((p_filter->>'all')::boolean, false);
  v_mode text := case when p_filter->>'tag_mode' = 'all' then 'all' else 'any' end;
  v_tags uuid[] := coalesce(array(select jsonb_array_elements_text(p_filter->'tag_ids')::uuid), '{}');
  v_exclude uuid[] := coalesce(array(select jsonb_array_elements_text(p_filter->'exclude_tag_ids')::uuid), '{}');
  v_sector uuid := nullif(p_filter->>'sector_id', '')::uuid;
  v_groups uuid[] := coalesce(array(select jsonb_array_elements_text(p_filter->'group_ids')::uuid), '{}');
  v_phones text[] := coalesce(array(select public.br_phone(x) from jsonb_array_elements_text(p_filter->'phones') x), '{}');
  v_extra jsonb := case when jsonb_typeof(p_filter->'extra') = 'array' then p_filter->'extra' else '[]'::jsonb end;
  v_inactive int := case when coalesce(p_filter->>'inactive_days', '') ~ '^[0-9]+$' then (p_filter->>'inactive_days')::int else null end;
  v_cut timestamptz := case when v_inactive is not null and v_inactive > 0 then now() - make_interval(days => v_inactive) end;
begin
  if v_target = 'groups' then
    return query
      select 'group'::text, g.id, g.name, null::text, g.jid, g.instance_id
        from public.groups g
       where g.company_id = v_company and g.removed_at is null
         and (v_all or g.id = any(v_groups)
              -- etiquetas, setor e inatividade juntos: precisa cumprir todos os que foram usados
              or ((cardinality(v_tags) > 0 or v_sector is not null or v_cut is not null)
                  and (cardinality(v_tags) = 0 or case when v_mode = 'all' then g.tags @> v_tags else g.tags && v_tags end)
                  and (v_sector is null or g.sector_id = v_sector)))
         -- inatividade restringe o que foi escolhido pelos filtros; o que foi marcado à mão entra sempre
         and (v_cut is null or g.id = any(v_groups) or coalesce(g.last_message_at, g.created_at) < v_cut)
         and not (g.tags && v_exclude)
       order by g.name;
    return;
  end if;

  return query
    with extra as (
      select public.br_phone(e->>'phone') as ph, nullif(btrim(coalesce(e->>'name', '')), '') as nm
        from jsonb_array_elements(v_extra) e
    ), src as (
      select public.br_phone(k.phone) as ph, k.name as nm, k.tags as tg, 1 as pr
        from public.contacts k where k.company_id = v_company and public.br_phone(k.phone) is not null
      union all
      select public.br_phone(c.phone), c.name, c.tags, 2
        from public.private_chats c
       where c.company_id = v_company and public.br_phone(c.phone) is not null and c.jid not like '%@g.us'
      union all
      select public.br_phone(w.phone), coalesce(w.name, w.notify), '{}'::uuid[], 3
        from public.wa_contacts w
       where w.company_id = v_company and public.br_phone(w.phone) is not null
         and w.jid not like '%@g.us' and w.jid not like '%@broadcast' and w.jid not like '%@newsletter'
      union all
      select x.ph, x.nm, '{}'::uuid[], 4 from extra x where x.ph is not null and length(x.ph) >= 12
    ), keyed as (
      select public.phone_key(s.ph) as k, s.ph, s.nm, s.tg, s.pr from src s
    ), merged as (
      select max(kd.ph) as ph,
             (array_agg(kd.nm order by kd.pr) filter (where kd.nm is not null))[1] as nm,
             coalesce(array_agg(distinct t) filter (where t is not null), '{}'::uuid[]) as tags,
             bool_or(kd.pr = 4) as imported,
             kd.k
        from keyed kd
        left join lateral unnest(kd.tg) as t on true
       group by kd.k
    )
    select 'person'::text, null::uuid, m.nm, m.ph, null::text, null::uuid
      from merged m
     where (v_all or m.imported or m.ph = any(v_phones)
            or (cardinality(v_tags) > 0
                and case when v_mode = 'all' then m.tags @> v_tags else m.tags && v_tags end)
            or (v_cut is not null and cardinality(v_tags) = 0))
       -- inatividade (junto com etiquetas, precisa cumprir os dois): sem conversa privada recente
       and (v_cut is null or m.imported or m.ph = any(v_phones)
            or not exists (select 1 from public.private_chats c
                            where c.company_id = v_company and public.phone_key(c.phone) = m.k
                              and c.last_message_at is not null and c.last_message_at >= v_cut))
       and not (m.tags && v_exclude)
       and not exists (select 1 from public.broadcast_optouts o
                        where o.company_id = v_company and public.phone_key(o.phone) = m.k)
     order by m.nm nulls last, m.ph;
end;
$$;
revoke all on function public.broadcast_audience_for(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.broadcast_audience_for(uuid, jsonb) to service_role;

create or replace function public.broadcast_audience(p_filter jsonb)
returns table (kind text, group_id uuid, name text, phone text, jid text, instance_id uuid)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  return query select * from public.broadcast_audience_for(public.current_company_id(), p_filter);
end;
$$;

-- ------------------------------------------------ recorrência
-- recurrence = {"freq":"daily"|"weekly"|"monthly", "time":"09:00", "days":[1,3], "day_of_month":5, "until":"2026-12-31"}
-- Próximo horário depois de p_after, no fuso da empresa; null se passou do "until".
create or replace function public.broadcast_next_run(p_rec jsonb, p_after timestamptz, p_tz text)
returns timestamptz language plpgsql stable set search_path = public as $$
declare
  v_freq text := p_rec->>'freq';
  v_time time := coalesce(nullif(p_rec->>'time', ''), '09:00')::time;
  v_days int[] := coalesce(array(select jsonb_array_elements_text(p_rec->'days')::int), '{}');
  v_dom int := coalesce(nullif(p_rec->>'day_of_month', '')::int, 1);
  v_until date := nullif(p_rec->>'until', '')::date;
  v_d date;
  v_cand timestamptz;
  v_last int;
  i int;
begin
  v_d := (p_after at time zone p_tz)::date;
  for i in 0..400 loop
    if v_until is not null and v_d > v_until then
      return null;
    end if;
    v_cand := (v_d + v_time) at time zone p_tz;
    if v_cand > p_after then
      if v_freq = 'daily' then
        return v_cand;
      elsif v_freq = 'weekly' and extract(dow from v_d)::int = any(v_days) then
        return v_cand;
      elsif v_freq = 'monthly' then
        -- dia 31 em mês curto vale o último dia do mês
        v_last := extract(day from (date_trunc('month', v_d) + interval '1 month' - interval '1 day'))::int;
        if extract(day from v_d)::int = least(v_dom, v_last) then
          return v_cand;
        end if;
      end if;
    end if;
    v_d := v_d + 1;
  end loop;
  return null;
end;
$$;

create or replace function public.broadcast_recurrence_check(p_rec jsonb)
returns void language plpgsql immutable set search_path = public as $$
declare
  v_freq text := p_rec->>'freq';
  v_days int[];
begin
  if jsonb_typeof(p_rec) <> 'object' or v_freq not in ('daily', 'weekly', 'monthly') then
    raise exception 'Escolha como o disparo se repete: todo dia, toda semana ou todo mês.';
  end if;
  if coalesce(p_rec->>'time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'Horário de envio inválido.';
  end if;
  if v_freq = 'weekly' then
    v_days := coalesce(array(select jsonb_array_elements_text(p_rec->'days')::int), '{}');
    if cardinality(v_days) = 0 or exists (select 1 from unnest(v_days) d where d < 0 or d > 6) then
      raise exception 'Escolha os dias da semana em que o disparo se repete.';
    end if;
  end if;
  if v_freq = 'monthly' and (coalesce(p_rec->>'day_of_month', '') !~ '^[0-9]+$' or (p_rec->>'day_of_month')::int not between 1 and 31) then
    raise exception 'Escolha o dia do mês (1 a 31).';
  end if;
  if nullif(p_rec->>'until', '') is not null and (p_rec->>'until') !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Data final inválida.';
  end if;
end;
$$;

-- ------------------------------------------------ criar (agora também recorrente)
drop function if exists public.broadcast_create(text, jsonb, text, uuid, timestamptz, text[], text[], jsonb, jsonb, boolean);
-- p_recurrence: {freq, time, days, day_of_month, until}; com ele o disparo vira uma série (o público é calculado a
-- cada envio) e p_scheduled_at é a data a partir da qual vale.
create or replace function public.broadcast_create(
  p_name text, p_filter jsonb, p_message text, p_instance_id uuid default null,
  p_scheduled_at timestamptz default null, p_skip text[] default '{}',
  p_variants text[] default '{}', p_media jsonb default null, p_window jsonb default null,
  p_optout_footer boolean default true, p_recurrence jsonb default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_target text := coalesce(p_filter->>'target', 'groups');
  v_msg text := coalesce(btrim(coalesce(p_message, '')), '');
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_variants text[] := coalesce(array(select btrim(x) from unnest(coalesce(p_variants, '{}')) x where btrim(x) <> ''), '{}');
  v_media_path text := nullif(p_media->>'path', '');
  v_media_type text := nullif(p_media->>'type', '');
  v_series boolean := p_recurrence is not null and jsonb_typeof(p_recurrence) = 'object';
  v_tz text;
  v_next timestamptz;
  v_days int[];
  v_start text;
  v_end text;
  v_id uuid;
  v_n int;
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  if v_target not in ('groups', 'people') then
    raise exception 'Escolha para quem enviar: grupos ou pessoas.';
  end if;
  if v_name is null then
    raise exception 'Dê um nome ao disparo.';
  end if;
  if v_msg = '' and v_media_path is null then
    raise exception 'Escreva a mensagem ou anexe um arquivo.';
  end if;
  if length(v_msg) > 4000 or exists (select 1 from unnest(v_variants) x where length(x) > 4000) then
    raise exception 'A mensagem passa de 4000 caracteres.';
  end if;
  if cardinality(v_variants) > 4 then
    raise exception 'No máximo 4 variações além do texto principal.';
  end if;
  if cardinality(v_variants) > 0 and v_msg = '' then
    raise exception 'Escreva o texto principal para usar variações.';
  end if;
  if v_media_path is not null then
    if v_media_path not like v_company::text || '/%' then
      raise exception 'Arquivo inválido.';
    end if;
    if v_media_type is null or v_media_type not in ('image', 'video', 'document', 'audio') then
      raise exception 'Tipo de arquivo inválido.';
    end if;
  end if;
  if v_target = 'people' then
    if p_instance_id is null or not exists (select 1 from public.whatsapp_instances i where i.id = p_instance_id and i.company_id = v_company) then
      raise exception 'Escolha o número do WhatsApp que envia.';
    end if;
  end if;
  if p_window is not null and jsonb_typeof(p_window) = 'object' then
    v_days := coalesce(array(select jsonb_array_elements_text(p_window->'days')::int), '{}');
    v_start := coalesce(p_window->>'start', '08:00');
    v_end := coalesce(p_window->>'end', '18:00');
    if cardinality(v_days) = 0 or exists (select 1 from unnest(v_days) d where d < 0 or d > 6) then
      raise exception 'Escolha os dias da semana do horário de envio.';
    end if;
    if v_start !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or v_end !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or v_start = v_end then
      raise exception 'Horário de envio inválido.';
    end if;
  end if;

  if v_series then
    perform public.broadcast_recurrence_check(p_recurrence);
    select coalesce(nullif(timezone, ''), 'America/Sao_Paulo') into v_tz from public.app_settings where company_id = v_company;
    v_next := public.broadcast_next_run(p_recurrence, coalesce(p_scheduled_at, now()), coalesce(v_tz, 'America/Sao_Paulo'));
    if v_next is null then
      raise exception 'A data final já passou: o disparo nunca seria enviado.';
    end if;
    -- confere que o filtro acha alguém hoje (o público é recalculado a cada envio)
    select count(*) into v_n from public.broadcast_audience_for(v_company, p_filter);
    if v_n = 0 then
      raise exception 'O público está vazio: nenhum destinatário para enviar.';
    end if;
  end if;

  insert into public.broadcast_campaigns (company_id, name, target, audience, instance_id, message, status, scheduled_at, created_by,
                                          variants, media_path, media_mime, media_name, media_type,
                                          window_enabled, window_days, window_start, window_end, optout_footer,
                                          recurrence, next_run_at)
  values (v_company, v_name, v_target, p_filter, case when v_target = 'people' then p_instance_id end, v_msg,
          case when v_series then 'series' else 'scheduled' end, coalesce(p_scheduled_at, now()), auth.uid(),
          v_variants, v_media_path, nullif(p_media->>'mime', ''), nullif(p_media->>'name', ''), v_media_type,
          v_days is not null, coalesce(v_days, '{1,2,3,4,5}'), coalesce(v_start, '08:00'), coalesce(v_end, '18:00'),
          coalesce(p_optout_footer, true) and v_target = 'people',
          case when v_series then p_recurrence end, v_next)
  returning id into v_id;

  if not v_series then
    insert into public.broadcast_recipients (campaign_id, company_id, kind, group_id, name, phone, jid, instance_id)
    select v_id, v_company, a.kind, a.group_id, a.name, a.phone, a.jid,
           case when v_target = 'people' then p_instance_id else a.instance_id end
      from public.broadcast_audience(p_filter) a
     where coalesce(a.group_id::text, a.phone) <> all (coalesce(p_skip, '{}'));
    get diagnostics v_n = row_count;
    if v_n = 0 then
      raise exception 'O público está vazio: nenhum destinatário para enviar.';
    end if;
    if v_n > 5000 then
      raise exception 'No máximo 5000 destinatários por disparo (são %).', v_n;
    end if;
  end if;

  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary, details)
  select v_company, p.id, p.email, p.full_name, 'atendimento', 'criou', 'broadcast_campaigns', v_id::text,
         case when v_series then 'Criou o disparo recorrente "' || v_name || '"'
              else 'Criou o disparo "' || v_name || '" para ' || v_n || case when v_target = 'groups' then ' grupo(s)' else ' pessoa(s)' end end,
         jsonb_build_object('agendado_para', coalesce(p_scheduled_at, now()), 'com_arquivo', v_media_path is not null,
                            'variacoes', cardinality(v_variants), 'janela', v_days is not null, 'recorrente', v_series)
    from public.profiles p where p.id = auth.uid();
  return v_id;
end;
$$;
revoke all on function public.broadcast_create(text, jsonb, text, uuid, timestamptz, text[], text[], jsonb, jsonb, boolean, jsonb) from public, anon;
grant execute on function public.broadcast_create(text, jsonb, text, uuid, timestamptz, text[], text[], jsonb, jsonb, boolean, jsonb) to authenticated;

-- ------------------------------------------------ pausar, retomar, cancelar (agora também a série)
create or replace function public.broadcast_set_status(p_id uuid, p_action text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_c public.broadcast_campaigns;
  v_summary text;
  v_tz text;
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  select * into v_c from public.broadcast_campaigns where id = p_id and company_id = public.current_company_id() for update;
  if not found then
    raise exception 'Disparo não encontrado.';
  end if;
  if v_c.status in ('done', 'cancelled') then
    raise exception 'Este disparo já terminou.';
  end if;

  if p_action = 'pause' then
    update public.broadcast_campaigns set status = 'paused' where id = p_id;
    v_summary := 'Pausou';
  elsif p_action = 'resume' then
    if v_c.status <> 'paused' then
      raise exception 'Só dá para retomar um disparo pausado.';
    end if;
    if v_c.recurrence is not null then
      -- série: volta a repetir; se a hora já passou, vale a próxima
      select coalesce(nullif(timezone, ''), 'America/Sao_Paulo') into v_tz from public.app_settings where company_id = v_c.company_id;
      update public.broadcast_campaigns
         set status = 'series',
             next_run_at = case when next_run_at is null or next_run_at <= now()
                                then public.broadcast_next_run(recurrence, now(), coalesce(v_tz, 'America/Sao_Paulo')) else next_run_at end
       where id = p_id;
    else
      update public.broadcast_campaigns
         set status = case when started_at is null then 'scheduled' else 'running' end,
             scheduled_at = case when started_at is null then greatest(scheduled_at, now()) else scheduled_at end
       where id = p_id;
    end if;
    v_summary := 'Retomou';
  elsif p_action = 'cancel' then
    update public.broadcast_campaigns set status = 'cancelled', finished_at = now() where id = p_id;
    update public.broadcast_recipients set status = 'skipped', error = 'Disparo cancelado' where campaign_id = p_id and status = 'pending';
    -- cancelar a série cancela também o que ela já criou e ainda não terminou
    if v_c.recurrence is not null then
      update public.broadcast_recipients r set status = 'skipped', error = 'Disparo cancelado'
       where r.status = 'pending' and r.campaign_id in (select id from public.broadcast_campaigns where series_id = p_id and status in ('scheduled', 'running', 'paused'));
      update public.broadcast_campaigns set status = 'cancelled', finished_at = now()
       where series_id = p_id and status in ('scheduled', 'running', 'paused');
    end if;
    v_summary := 'Cancelou';
  else
    raise exception 'Ação inválida.';
  end if;

  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary)
  select v_c.company_id, p.id, p.email, p.full_name, 'atendimento', 'alterou', 'broadcast_campaigns', p_id::text,
         v_summary || ' o disparo "' || v_c.name || '"'
    from public.profiles p where p.id = auth.uid();
end;
$$;

-- ------------------------------------------------ o worker cria os envios da série na hora
create or replace function public.broadcast_spawn_due()
returns int language plpgsql security definer set search_path = public as $$
declare
  s public.broadcast_campaigns;
  v_tz text;
  v_child uuid;
  v_n int;
  v_next timestamptz;
  v_spawned int := 0;
  v_note text;
begin
  for s in
    select * from public.broadcast_campaigns
     where status = 'series' and next_run_at is not null and next_run_at <= now()
     order by next_run_at
       for update skip locked
  loop
    select coalesce(nullif(timezone, ''), 'America/Sao_Paulo') into v_tz from public.app_settings where company_id = s.company_id;
    v_tz := coalesce(v_tz, 'America/Sao_Paulo');
    v_next := public.broadcast_next_run(s.recurrence, now(), v_tz);
    v_note := null;

    if exists (select 1 from public.broadcast_campaigns c where c.series_id = s.id and c.status in ('scheduled', 'running', 'paused')) then
      v_note := 'Pulado: o envio anterior ainda não terminou.';
    else
      insert into public.broadcast_campaigns (company_id, name, target, audience, instance_id, message, status, scheduled_at, created_by,
                                              variants, media_path, media_mime, media_name, media_type,
                                              window_enabled, window_days, window_start, window_end, optout_footer, series_id)
      values (s.company_id, s.name || ' · ' || to_char(now() at time zone v_tz, 'DD/MM/YYYY HH24:MI'), s.target, s.audience, s.instance_id,
              s.message, 'scheduled', now(), s.created_by,
              s.variants, s.media_path, s.media_mime, s.media_name, s.media_type,
              s.window_enabled, s.window_days, s.window_start, s.window_end, s.optout_footer, s.id)
      returning id into v_child;

      insert into public.broadcast_recipients (campaign_id, company_id, kind, group_id, name, phone, jid, instance_id)
      select v_child, s.company_id, a.kind, a.group_id, a.name, a.phone, a.jid,
             case when s.target = 'people' then s.instance_id else a.instance_id end
        from public.broadcast_audience_for(s.company_id, s.audience) a;
      get diagnostics v_n = row_count;

      if v_n = 0 then
        delete from public.broadcast_campaigns where id = v_child;
        v_note := 'Pulado: nenhum destinatário no filtro neste horário.';
      elsif v_n > 5000 then
        delete from public.broadcast_campaigns where id = v_child;
        v_note := 'Pulado: o público passou de 5000 destinatários (' || v_n || ').';
      else
        v_spawned := v_spawned + 1;
        v_note := 'Enviado para ' || v_n || ' destinatário(s).';
      end if;
    end if;

    update public.broadcast_campaigns
       set last_run_at = now(), last_run_note = v_note, next_run_at = v_next,
           status = case when v_next is null then 'done' else 'series' end,
           finished_at = case when v_next is null then now() else finished_at end
     where id = s.id;
  end loop;
  return v_spawned;
end;
$$;
revoke all on function public.broadcast_spawn_due() from public, anon, authenticated;
grant execute on function public.broadcast_spawn_due() to service_role;

-- ------------------------------------------------ relatório
-- Soma os destinatários do disparo (de uma série, os de todas as filhas). Entregue/lido/respondeu só valem
-- para pessoas (no grupo o WhatsApp não dá recibo por pessoa para o número de quem enviou).
create or replace function public.broadcast_report(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  return (
    select jsonb_build_object(
      'total', count(*),
      'sent', count(*) filter (where r.status = 'sent'),
      'failed', count(*) filter (where r.status = 'failed'),
      'skipped', count(*) filter (where r.status = 'skipped'),
      'pending', count(*) filter (where r.status in ('pending', 'sending')),
      'delivered', count(*) filter (where r.status = 'sent' and (r.delivered_at is not null or r.read_at is not null)),
      'read', count(*) filter (where r.status = 'sent' and r.read_at is not null),
      'replied', count(*) filter (where r.status = 'sent' and r.replied_at is not null),
      'people', count(*) filter (where r.kind = 'person' and r.status = 'sent'))
      from public.broadcast_recipients r
      join public.broadcast_campaigns c on c.id = r.campaign_id
     where c.company_id = public.current_company_id() and (c.id = p_id or c.series_id = p_id)
  );
end;
$$;
revoke all on function public.broadcast_report(uuid) from public, anon;
grant execute on function public.broadcast_report(uuid) to authenticated;

notify pgrst, 'reload schema';
$mig0152$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0153_broadcast_triggers.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0153', $mig0153$
-- =====================================================================
-- Disparos, fase 4: gatilhos por evento (etiqueta aplicada e aniversário).
--
--  * contacts.birthday: aniversário do contato (campo novo no cadastro de Contatos).
--  * broadcast_triggers: a regra (tipo, etiqueta ou horário, mensagem, número que envia, rodapé "SAIR").
--  * broadcast_trigger_log: quem já recebeu por cada regra (etiqueta: uma vez só; aniversário: uma vez por ano).
--  * broadcast_triggers_run(): chamada pelo worker de minuto em minuto. Cria um envio (campanha filha, com
--    trigger_id) para quem entrou na regra desde a última vez. Não precisa de gancho nas etiquetas: compara
--    quem tem a etiqueta agora com quem já está no registro.
--  * Etiqueta aplicada: por padrão quem já tinha a etiqueta na hora de criar a regra NÃO recebe
--    (include_existing = false grava essas pessoas como "já vistas").
--  * Aniversário: no dia, a partir do horário escolhido, no fuso da empresa (29/02 vale 28/02 em ano comum).
--    Se o worker ficou parado, envia assim que voltar, no mesmo dia.
--  * Excluir a etiqueta da regra apaga a regra. Quem fez opt-out nunca recebe.
-- =====================================================================

alter table public.contacts add column if not exists birthday date;

create or replace function public.set_contact_birthday(p_id uuid, p_birthday date)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_use_private_chats() then
    raise exception 'Os contatos não estão liberados para você nesta empresa.' using errcode = '42501';
  end if;
  if p_birthday is not null and (p_birthday > current_date or p_birthday < date '1900-01-01') then
    raise exception 'Data de aniversário inválida.';
  end if;
  update public.contacts set birthday = p_birthday, updated_at = now() where id = p_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Contato não encontrado.';
  end if;
end;
$$;
revoke all on function public.set_contact_birthday(uuid, date) from public, anon;
grant execute on function public.set_contact_birthday(uuid, date) to authenticated;

-- ------------------------------------------------ regras
create table if not exists public.broadcast_triggers (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null default public.default_company_id() references public.companies(id) on delete cascade,
  name          text not null check (length(btrim(name)) between 1 and 120),
  kind          text not null check (kind in ('tag_applied', 'birthday')),
  target        text not null default 'people' check (target in ('groups', 'people')),
  tag_id        uuid references public.customer_tags(id) on delete cascade,
  send_time     text not null default '09:00',
  instance_id   uuid references public.whatsapp_instances(id) on delete set null,
  message       text not null check (length(btrim(message)) between 1 and 4000),
  optout_footer boolean not null default true,
  enabled       boolean not null default true,
  last_run_at   timestamptz,
  last_run_note text,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now()
);
create index if not exists broadcast_triggers_company_idx on public.broadcast_triggers (company_id, created_at desc);

create table if not exists public.broadcast_trigger_log (
  trigger_id uuid not null references public.broadcast_triggers(id) on delete cascade,
  key        text not null,
  period     text not null default '',
  fired_at   timestamptz not null default now(),
  sent       boolean not null default true,
  primary key (trigger_id, key, period)
);

alter table public.broadcast_campaigns add column if not exists trigger_id uuid references public.broadcast_triggers(id) on delete set null;

alter table public.broadcast_triggers enable row level security;
alter table public.broadcast_trigger_log enable row level security;
drop policy if exists broadcast_triggers_read on public.broadcast_triggers;
create policy broadcast_triggers_read on public.broadcast_triggers for select
  using ((select public.can_use_broadcasts()) and company_id = (select public.current_company_id()));
revoke all on public.broadcast_triggers, public.broadcast_trigger_log from anon;
grant select on public.broadcast_triggers to authenticated;
grant select, insert, update, delete on public.broadcast_triggers, public.broadcast_trigger_log to service_role;

-- criar a regra (p_include_existing: etiqueta aplicada também para quem já tem a etiqueta agora)
create or replace function public.broadcast_trigger_save(
  p_name text, p_kind text, p_tag_id uuid, p_send_time text, p_target text, p_instance_id uuid,
  p_message text, p_optout_footer boolean default true, p_include_existing boolean default false)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_msg text := nullif(btrim(coalesce(p_message, '')), '');
  v_target text := case when p_kind = 'birthday' then 'people' else coalesce(p_target, 'people') end;
  v_id uuid;
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  if v_name is null then
    raise exception 'Dê um nome ao gatilho.';
  end if;
  if p_kind not in ('tag_applied', 'birthday') then
    raise exception 'Escolha o gatilho: etiqueta aplicada ou aniversário.';
  end if;
  if v_target not in ('groups', 'people') then
    raise exception 'Escolha para quem enviar: grupos ou pessoas.';
  end if;
  if v_msg is null then
    raise exception 'Escreva a mensagem.';
  end if;
  if length(v_msg) > 4000 then
    raise exception 'A mensagem passa de 4000 caracteres.';
  end if;
  if p_kind = 'tag_applied' and not exists (select 1 from public.customer_tags t where t.id = p_tag_id and t.company_id = v_company) then
    raise exception 'Escolha a etiqueta que dispara a mensagem.';
  end if;
  if p_kind = 'birthday' and coalesce(p_send_time, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'Horário de envio inválido.';
  end if;
  if v_target = 'people' and (p_instance_id is null or not exists (select 1 from public.whatsapp_instances i where i.id = p_instance_id and i.company_id = v_company)) then
    raise exception 'Escolha o número do WhatsApp que envia.';
  end if;

  insert into public.broadcast_triggers (company_id, name, kind, target, tag_id, send_time, instance_id, message, optout_footer, created_by)
  values (v_company, v_name, p_kind, v_target, case when p_kind = 'tag_applied' then p_tag_id end,
          coalesce(nullif(p_send_time, ''), '09:00'), case when v_target = 'people' then p_instance_id end,
          v_msg, coalesce(p_optout_footer, true) and v_target = 'people', auth.uid())
  returning id into v_id;

  -- quem já tem a etiqueta agora fica como "já visto" (a menos que o usuário peça para enviar a eles também)
  if p_kind = 'tag_applied' and not coalesce(p_include_existing, false) then
    insert into public.broadcast_trigger_log (trigger_id, key, period, sent)
    select v_id, coalesce(a.group_id::text, public.phone_key(a.phone)), '', false
      from public.broadcast_audience_for(v_company, jsonb_build_object('target', v_target, 'tag_ids', jsonb_build_array(p_tag_id))) a
    on conflict do nothing;
  end if;

  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary)
  select v_company, p.id, p.email, p.full_name, 'atendimento', 'criou', 'broadcast_triggers', v_id::text,
         'Criou o gatilho de disparo "' || v_name || '"'
    from public.profiles p where p.id = auth.uid();
  return v_id;
end;
$$;
revoke all on function public.broadcast_trigger_save(text, text, uuid, text, text, uuid, text, boolean, boolean) from public, anon;
grant execute on function public.broadcast_trigger_save(text, text, uuid, text, text, uuid, text, boolean, boolean) to authenticated;

create or replace function public.broadcast_trigger_set_enabled(p_id uuid, p_enabled boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  update public.broadcast_triggers set enabled = p_enabled where id = p_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Gatilho não encontrado.';
  end if;
end;
$$;
revoke all on function public.broadcast_trigger_set_enabled(uuid, boolean) from public, anon;
grant execute on function public.broadcast_trigger_set_enabled(uuid, boolean) to authenticated;

create or replace function public.broadcast_trigger_delete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  delete from public.broadcast_triggers where id = p_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Gatilho não encontrado.';
  end if;
end;
$$;
revoke all on function public.broadcast_trigger_delete(uuid) from public, anon;
grant execute on function public.broadcast_trigger_delete(uuid) to authenticated;

-- ------------------------------------------------ o worker cria os envios dos gatilhos
create or replace function public.broadcast_triggers_run()
returns int language plpgsql security definer set search_path = public as $$
declare
  t public.broadcast_triggers;
  v_tz text;
  v_local timestamp;
  v_today date;
  v_year int;
  v_leap boolean;
  v_child uuid;
  v_n int;
  v_made int := 0;
  v_note text;
begin
  for t in
    select * from public.broadcast_triggers where enabled order by created_at for update skip locked
  loop
    select coalesce(nullif(timezone, ''), 'America/Sao_Paulo') into v_tz from public.app_settings where company_id = t.company_id;
    v_tz := coalesce(v_tz, 'America/Sao_Paulo');
    v_local := now() at time zone v_tz;
    v_today := v_local::date;
    v_year := extract(year from v_today)::int;
    v_leap := (v_year % 4 = 0 and (v_year % 100 <> 0 or v_year % 400 = 0));
    v_note := null;

    v_child := null;
    v_n := 0;
    -- o envio nasce já com os destinatários desta rodada; sem ninguém, é apagado
    if t.kind = 'tag_applied' or (t.kind = 'birthday' and v_local::time >= t.send_time::time) then
      insert into public.broadcast_campaigns (company_id, name, target, audience, instance_id, message, status, scheduled_at, created_by,
                                              optout_footer, trigger_id)
      values (t.company_id, t.name || ' · ' || to_char(v_local, 'DD/MM/YYYY HH24:MI'), t.target,
              jsonb_build_object('target', t.target, 'trigger', t.kind), t.instance_id, t.message, 'scheduled', now(), t.created_by,
              t.optout_footer, t.id)
      returning id into v_child;

      if t.kind = 'tag_applied' then
        insert into public.broadcast_recipients (campaign_id, company_id, kind, group_id, name, phone, jid, instance_id)
        select v_child, t.company_id, a.kind, a.group_id, a.name, a.phone, a.jid,
               case when t.target = 'people' then t.instance_id else a.instance_id end
          from public.broadcast_audience_for(t.company_id, jsonb_build_object('target', t.target, 'tag_ids', jsonb_build_array(t.tag_id))) a
         where not exists (select 1 from public.broadcast_trigger_log l
                            where l.trigger_id = t.id and l.key = coalesce(a.group_id::text, public.phone_key(a.phone)) and l.period = '')
         on conflict do nothing;
      else
        insert into public.broadcast_recipients (campaign_id, company_id, kind, name, phone, instance_id)
        select v_child, t.company_id, 'person', c.name, public.br_phone(c.phone), t.instance_id
          from public.contacts c
         where c.company_id = t.company_id and c.birthday is not null and public.br_phone(c.phone) is not null
           and ((extract(month from c.birthday) = extract(month from v_today) and extract(day from c.birthday) = extract(day from v_today))
                or (not v_leap and extract(month from v_today) = 2 and extract(day from v_today) = 28
                    and extract(month from c.birthday) = 2 and extract(day from c.birthday) = 29))
           and not exists (select 1 from public.broadcast_trigger_log l
                            where l.trigger_id = t.id and l.key = public.phone_key(public.br_phone(c.phone)) and l.period = v_year::text)
           and not exists (select 1 from public.broadcast_optouts o
                            where o.company_id = t.company_id and public.phone_key(o.phone) = public.phone_key(public.br_phone(c.phone)))
         on conflict do nothing;
      end if;
      get diagnostics v_n = row_count;

      if v_n = 0 then
        delete from public.broadcast_campaigns where id = v_child;
      elsif v_n > 5000 then
        delete from public.broadcast_campaigns where id = v_child;
        v_note := 'Pulado: mais de 5000 destinatários de uma vez (' || v_n || ').';
      else
        insert into public.broadcast_trigger_log (trigger_id, key, period)
        select t.id, coalesce(r.group_id::text, public.phone_key(r.phone)), case when t.kind = 'birthday' then v_year::text else '' end
          from public.broadcast_recipients r where r.campaign_id = v_child
        on conflict do nothing;
        v_made := v_made + 1;
        v_note := 'Enviado para ' || v_n || ' destinatário(s).';
      end if;
    end if;

    if v_note is not null then
      update public.broadcast_triggers set last_run_at = now(), last_run_note = v_note where id = t.id;
    end if;
  end loop;
  return v_made;
end;
$$;
revoke all on function public.broadcast_triggers_run() from public, anon, authenticated;
grant execute on function public.broadcast_triggers_run() to service_role;

notify pgrst, 'reload schema';
$mig0153$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0154_trigger_content.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0154', $mig0154$
-- =====================================================================
-- Gatilhos de disparo: arquivo, variações do texto e janela de horário (como nos disparos comuns).
--
--  * broadcast_triggers ganha variants, media_* e window_*. A mensagem pode ficar vazia quando há arquivo.
--  * broadcast_trigger_save: novos parâmetros (variações, arquivo, janela). A assinatura antiga é removida.
--  * broadcast_triggers_run: cada envio criado copia variações, arquivo e janela da regra. Com janela, o
--    envio nasce normalmente e o worker só envia dentro dos dias e horas (o aniversário continua valendo
--    no dia: o que sobra fora da janela espera a janela abrir).
-- =====================================================================

alter table public.broadcast_triggers add column if not exists variants text[] not null default '{}';
alter table public.broadcast_triggers add column if not exists media_path text;
alter table public.broadcast_triggers add column if not exists media_mime text;
alter table public.broadcast_triggers add column if not exists media_name text;
alter table public.broadcast_triggers add column if not exists media_type text;
alter table public.broadcast_triggers add column if not exists window_enabled boolean not null default false;
alter table public.broadcast_triggers add column if not exists window_days int[] not null default '{1,2,3,4,5}';
alter table public.broadcast_triggers add column if not exists window_start text not null default '08:00';
alter table public.broadcast_triggers add column if not exists window_end text not null default '18:00';

do $$
begin
  begin
    alter table public.broadcast_triggers add constraint broadcast_triggers_media_type_check
      check (media_type is null or media_type in ('image', 'video', 'document', 'audio'));
  exception when duplicate_object then null;
  end;
  alter table public.broadcast_triggers drop constraint if exists broadcast_triggers_message_check;
  alter table public.broadcast_triggers add constraint broadcast_triggers_message_check check (length(message) <= 4000);
end $$;

drop function if exists public.broadcast_trigger_save(text, text, uuid, text, text, uuid, text, boolean, boolean);
create or replace function public.broadcast_trigger_save(
  p_name text, p_kind text, p_tag_id uuid, p_send_time text, p_target text, p_instance_id uuid,
  p_message text, p_optout_footer boolean default true, p_include_existing boolean default false,
  p_variants text[] default '{}', p_media jsonb default null, p_window jsonb default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_msg text := coalesce(btrim(coalesce(p_message, '')), '');
  v_target text := case when p_kind = 'birthday' then 'people' else coalesce(p_target, 'people') end;
  v_variants text[] := coalesce(array(select btrim(x) from unnest(coalesce(p_variants, '{}')) x where btrim(x) <> ''), '{}');
  v_media_path text := nullif(p_media->>'path', '');
  v_media_type text := nullif(p_media->>'type', '');
  v_days int[];
  v_start text;
  v_end text;
  v_id uuid;
begin
  if not public.can_use_broadcasts() then
    raise exception 'Os disparos estão liberados só para quem administra a plataforma.' using errcode = '42501';
  end if;
  if v_name is null then
    raise exception 'Dê um nome ao gatilho.';
  end if;
  if p_kind not in ('tag_applied', 'birthday') then
    raise exception 'Escolha o gatilho: etiqueta aplicada ou aniversário.';
  end if;
  if v_target not in ('groups', 'people') then
    raise exception 'Escolha para quem enviar: grupos ou pessoas.';
  end if;
  if v_msg = '' and v_media_path is null then
    raise exception 'Escreva a mensagem ou anexe um arquivo.';
  end if;
  if length(v_msg) > 4000 or exists (select 1 from unnest(v_variants) x where length(x) > 4000) then
    raise exception 'A mensagem passa de 4000 caracteres.';
  end if;
  if cardinality(v_variants) > 4 then
    raise exception 'No máximo 4 variações além do texto principal.';
  end if;
  if cardinality(v_variants) > 0 and v_msg = '' then
    raise exception 'Escreva o texto principal para usar variações.';
  end if;
  if v_media_path is not null then
    if v_media_path not like v_company::text || '/%' then
      raise exception 'Arquivo inválido.';
    end if;
    if v_media_type is null or v_media_type not in ('image', 'video', 'document', 'audio') then
      raise exception 'Tipo de arquivo inválido.';
    end if;
  end if;
  if p_kind = 'tag_applied' and not exists (select 1 from public.customer_tags t where t.id = p_tag_id and t.company_id = v_company) then
    raise exception 'Escolha a etiqueta que dispara a mensagem.';
  end if;
  if p_kind = 'birthday' and coalesce(p_send_time, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'Horário de envio inválido.';
  end if;
  if v_target = 'people' and (p_instance_id is null or not exists (select 1 from public.whatsapp_instances i where i.id = p_instance_id and i.company_id = v_company)) then
    raise exception 'Escolha o número do WhatsApp que envia.';
  end if;
  if p_window is not null and jsonb_typeof(p_window) = 'object' then
    v_days := coalesce(array(select jsonb_array_elements_text(p_window->'days')::int), '{}');
    v_start := coalesce(p_window->>'start', '08:00');
    v_end := coalesce(p_window->>'end', '18:00');
    if cardinality(v_days) = 0 or exists (select 1 from unnest(v_days) d where d < 0 or d > 6) then
      raise exception 'Escolha os dias da semana do horário de envio.';
    end if;
    if v_start !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or v_end !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or v_start = v_end then
      raise exception 'Horário de envio inválido.';
    end if;
  end if;

  insert into public.broadcast_triggers (company_id, name, kind, target, tag_id, send_time, instance_id, message, optout_footer, created_by,
                                         variants, media_path, media_mime, media_name, media_type,
                                         window_enabled, window_days, window_start, window_end)
  values (v_company, v_name, p_kind, v_target, case when p_kind = 'tag_applied' then p_tag_id end,
          coalesce(nullif(p_send_time, ''), '09:00'), case when v_target = 'people' then p_instance_id end,
          v_msg, coalesce(p_optout_footer, true) and v_target = 'people', auth.uid(),
          v_variants, v_media_path, nullif(p_media->>'mime', ''), nullif(p_media->>'name', ''), v_media_type,
          v_days is not null, coalesce(v_days, '{1,2,3,4,5}'), coalesce(v_start, '08:00'), coalesce(v_end, '18:00'))
  returning id into v_id;

  -- quem já tem a etiqueta agora fica como "já visto" (a menos que o usuário peça para enviar a eles também)
  if p_kind = 'tag_applied' and not coalesce(p_include_existing, false) then
    insert into public.broadcast_trigger_log (trigger_id, key, period, sent)
    select v_id, coalesce(a.group_id::text, public.phone_key(a.phone)), '', false
      from public.broadcast_audience_for(v_company, jsonb_build_object('target', v_target, 'tag_ids', jsonb_build_array(p_tag_id))) a
    on conflict do nothing;
  end if;

  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary)
  select v_company, p.id, p.email, p.full_name, 'atendimento', 'criou', 'broadcast_triggers', v_id::text,
         'Criou o gatilho de disparo "' || v_name || '"'
    from public.profiles p where p.id = auth.uid();
  return v_id;
end;
$$;
revoke all on function public.broadcast_trigger_save(text, text, uuid, text, text, uuid, text, boolean, boolean, text[], jsonb, jsonb) from public, anon;
grant execute on function public.broadcast_trigger_save(text, text, uuid, text, text, uuid, text, boolean, boolean, text[], jsonb, jsonb) to authenticated;

-- ------------------------------------------------ o worker cria os envios dos gatilhos (agora com o conteúdo completo)
create or replace function public.broadcast_triggers_run()
returns int language plpgsql security definer set search_path = public as $$
declare
  t public.broadcast_triggers;
  v_tz text;
  v_local timestamp;
  v_today date;
  v_year int;
  v_leap boolean;
  v_child uuid;
  v_n int;
  v_made int := 0;
  v_note text;
begin
  for t in
    select * from public.broadcast_triggers where enabled order by created_at for update skip locked
  loop
    select coalesce(nullif(timezone, ''), 'America/Sao_Paulo') into v_tz from public.app_settings where company_id = t.company_id;
    v_tz := coalesce(v_tz, 'America/Sao_Paulo');
    v_local := now() at time zone v_tz;
    v_today := v_local::date;
    v_year := extract(year from v_today)::int;
    v_leap := (v_year % 4 = 0 and (v_year % 100 <> 0 or v_year % 400 = 0));
    v_note := null;
    v_child := null;
    v_n := 0;

    -- o envio nasce já com os destinatários desta rodada; sem ninguém, é apagado
    if t.kind = 'tag_applied' or (t.kind = 'birthday' and v_local::time >= t.send_time::time) then
      insert into public.broadcast_campaigns (company_id, name, target, audience, instance_id, message, status, scheduled_at, created_by,
                                              optout_footer, trigger_id, variants, media_path, media_mime, media_name, media_type,
                                              window_enabled, window_days, window_start, window_end)
      values (t.company_id, t.name || ' · ' || to_char(v_local, 'DD/MM/YYYY HH24:MI'), t.target,
              jsonb_build_object('target', t.target, 'trigger', t.kind), t.instance_id, t.message, 'scheduled', now(), t.created_by,
              t.optout_footer, t.id, t.variants, t.media_path, t.media_mime, t.media_name, t.media_type,
              t.window_enabled, t.window_days, t.window_start, t.window_end)
      returning id into v_child;

      if t.kind = 'tag_applied' then
        insert into public.broadcast_recipients (campaign_id, company_id, kind, group_id, name, phone, jid, instance_id)
        select v_child, t.company_id, a.kind, a.group_id, a.name, a.phone, a.jid,
               case when t.target = 'people' then t.instance_id else a.instance_id end
          from public.broadcast_audience_for(t.company_id, jsonb_build_object('target', t.target, 'tag_ids', jsonb_build_array(t.tag_id))) a
         where not exists (select 1 from public.broadcast_trigger_log l
                            where l.trigger_id = t.id and l.key = coalesce(a.group_id::text, public.phone_key(a.phone)) and l.period = '')
         on conflict do nothing;
      else
        insert into public.broadcast_recipients (campaign_id, company_id, kind, name, phone, instance_id)
        select v_child, t.company_id, 'person', c.name, public.br_phone(c.phone), t.instance_id
          from public.contacts c
         where c.company_id = t.company_id and c.birthday is not null and public.br_phone(c.phone) is not null
           and ((extract(month from c.birthday) = extract(month from v_today) and extract(day from c.birthday) = extract(day from v_today))
                or (not v_leap and extract(month from v_today) = 2 and extract(day from v_today) = 28
                    and extract(month from c.birthday) = 2 and extract(day from c.birthday) = 29))
           and not exists (select 1 from public.broadcast_trigger_log l
                            where l.trigger_id = t.id and l.key = public.phone_key(public.br_phone(c.phone)) and l.period = v_year::text)
           and not exists (select 1 from public.broadcast_optouts o
                            where o.company_id = t.company_id and public.phone_key(o.phone) = public.phone_key(public.br_phone(c.phone)))
         on conflict do nothing;
      end if;
      get diagnostics v_n = row_count;

      if v_n = 0 then
        delete from public.broadcast_campaigns where id = v_child;
      elsif v_n > 5000 then
        delete from public.broadcast_campaigns where id = v_child;
        v_note := 'Pulado: mais de 5000 destinatários de uma vez (' || v_n || ').';
      else
        insert into public.broadcast_trigger_log (trigger_id, key, period)
        select t.id, coalesce(r.group_id::text, public.phone_key(r.phone)), case when t.kind = 'birthday' then v_year::text else '' end
          from public.broadcast_recipients r where r.campaign_id = v_child
        on conflict do nothing;
        v_made := v_made + 1;
        v_note := 'Enviado para ' || v_n || ' destinatário(s).';
      end if;
    end if;

    if v_note is not null then
      update public.broadcast_triggers set last_run_at = now(), last_run_note = v_note where id = t.id;
    end if;
  end loop;
  return v_made;
end;
$$;
revoke all on function public.broadcast_triggers_run() from public, anon, authenticated;
grant execute on function public.broadcast_triggers_run() to service_role;

notify pgrst, 'reload schema';
$mig0154$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0155_activity_log_ignore_last_seen.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0155', $mig0155$
-- =====================================================================
-- Log de atividades: o aviso de presença não é uma alteração do usuário.
--
-- O painel aberto avisa a cada 2 minutos que a pessoa está ativa e isso
-- grava profiles.last_seen_at (0135). Como o campo não estava na lista de
-- colunas ignoradas pelo log (activity_noise, 0050), cada aviso virava uma
-- linha "Alterou o usuário ...: last_seen_at = ..." e escondia as ações
-- reais. Agora last_seen_at é ignorado: uma alteração que mexe só nele não
-- gera linha, e se vier junto de outra, só a outra aparece.
--
-- As linhas antigas continuam no log; para apagá-las, rode
-- supabase/limpar_log_last_seen.sql (opcional, separado).
-- =====================================================================

create or replace function public.activity_noise()
returns text[] language sql immutable as $$
  select array['updated_at', 'created_at', 'last_message_at', 'last_client_message_at', 'last_team_message_at',
               'last_message_preview', 'participants_count', 'pending_count', 'pending_message_id',
               'conversation_started_at', 'closed_at', 'seen_at', 'seen_via', 'seen_by', 'status_changed_at',
               'number', 'id', 'last_seen_at']
$$;
$mig0155$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0156_group_monitoring_admin_only.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0156', $mig0156$
-- =====================================================================
-- Ligar/desligar o monitoramento de um grupo é só do administrador.
--
-- Até aqui, qualquer usuário que enxergasse um grupo podia mudar o campo
-- groups.monitored (a política de edição só olha se o grupo é visível).
-- Agora o banco recusa a mudança de quem não é administrador (ou
-- administrador da plataforma). Não afeta:
--   * o worker e o SQL Editor do Supabase (sem usuário logado);
--   * a regra de limite do plano (0030), que continua valendo;
--   * as demais edições do grupo (setor, responsáveis, SLA, etiquetas).
-- =====================================================================

create or replace function public.guard_group_monitoring()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.monitored is distinct from old.monitored and auth.uid() is not null and not public.is_admin() then
    raise exception 'Só administradores ligam ou desligam o monitoramento dos grupos.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists groups_monitoring_guard on public.groups;
create trigger groups_monitoring_guard before update of monitored on public.groups
  for each row execute function public.guard_group_monitoring();
$mig0156$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0157_keep_messages_unmonitored.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0157', $mig0157$
-- =====================================================================
-- Grupo sem monitoramento continua guardando as mensagens.
--
-- Antes, enquanto o monitoramento de um grupo estava desligado o worker
-- descartava tudo o que chegava, e ligar depois não trazia de volta o que
-- tinha chegado no intervalo (as mensagens só ficavam no celular). Agora a
-- mensagem é guardada (histórico da conversa), mas o grupo continua "fora do
-- jogo": nenhuma pendência aberta, nenhum tempo de resposta, nenhum alerta,
-- demanda, resposta automática ou pesquisa de encerramento (o worker não
-- aciona nada disso; ver worker/src/whatsapp.ts). Só atualiza a última
-- mensagem do grupo. Ao ligar o monitoramento, o grupo começa sem pendência.
--
-- O resultado ganha 'untracked': true nesse caso. Mesma assinatura e mesmas
-- permissões da 0043 (create or replace as mantém).
-- =====================================================================

create or replace function public.ingest_message(
  p_group_id        uuid,
  p_wa_message_id   text,
  p_sender_jid      text,
  p_sender_phone    text,
  p_sender_name     text,
  p_from_me         boolean,
  p_from_team       boolean,
  p_team_member_id  uuid,
  p_message_type    text,
  p_body            text,
  p_sent_at         timestamptz,
  p_opens_pending   boolean default true,  -- false para "ok", "obrigado" etc.
  p_ignored_as_last boolean default false, -- figurinha/emoji desconsiderado
  p_closes         boolean default false   -- mensagem de fechamento da equipe (\fechamento)
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_group     public.groups%rowtype;
  v_msg_id    uuid;
  v_response  int;
  v_answered  uuid;
  v_is_latest boolean;
  v_preview   text;
  v_last_client timestamptz;
  v_ignored   boolean := coalesce(p_ignored_as_last, false) and not p_from_team;
  v_closes    boolean := coalesce(p_closes, false) and p_from_team;
begin
  -- trava o grupo para evitar condições de corrida
  select * into v_group from public.groups where id = p_group_id for update;
  if not found then
    raise exception 'group % not found', p_group_id;
  end if;

  insert into public.messages (
    group_id, wa_message_id, sender_jid, sender_phone, sender_name,
    from_me, from_team, team_member_id, message_type, body, sent_at, opens_pending, ignored_as_last, closes_conversation
  ) values (
    p_group_id, p_wa_message_id, p_sender_jid, p_sender_phone, p_sender_name,
    p_from_me, p_from_team, p_team_member_id, p_message_type, p_body, p_sent_at,
    coalesce(p_opens_pending, true) and not v_ignored and v_group.monitored, v_ignored, v_closes
  )
  on conflict (group_id, wa_message_id) do nothing
  returning id into v_msg_id;

  if v_msg_id is null then
    return jsonb_build_object('inserted', false);
  end if;

  -- grupo sem monitoramento: guarda a mensagem (histórico), sem mexer na situação do grupo:
  -- não abre pendência, não calcula tempo de resposta e não resolve alertas
  if not v_group.monitored then
    if v_group.last_message_at is null or p_sent_at >= v_group.last_message_at then
      update public.groups set
        last_message_at = p_sent_at,
        last_client_message_at = case when p_from_team then last_client_message_at else p_sent_at end,
        last_team_message_at = case when p_from_team then p_sent_at else last_team_message_at end,
        last_message_preview = left(coalesce(p_sender_name || ': ', '') || coalesce(p_body, '[' || p_message_type || ']'), 160)
      where id = p_group_id;
    end if;
    return jsonb_build_object('inserted', true, 'message_id', v_msg_id, 'untracked', true);
  end if;

  -- figurinha/emoji desconsiderado: não muda a situação do grupo
  if v_ignored then
    return jsonb_build_object('inserted', true, 'message_id', v_msg_id, 'ignored', true);
  end if;

  -- mensagens antigas (sincronização de histórico) não alteram o estado atual
  v_is_latest := v_group.last_message_at is null or p_sent_at >= v_group.last_message_at;
  v_preview := left(coalesce(p_sender_name || ': ', '') || coalesce(p_body, '[' || p_message_type || ']'), 160);

  if not v_is_latest then
    return jsonb_build_object('inserted', true, 'message_id', v_msg_id, 'stale', true);
  end if;

  if p_from_team then
    if v_group.pending_since is not null then
      -- tempo desde a última mensagem do cliente (não desconsiderada) antes desta resposta
      select id, sent_at into v_answered, v_last_client
      from public.messages
      where group_id = p_group_id and not from_team and not ignored_as_last
        and sent_at <= p_sent_at and sent_at >= v_group.pending_since
      order by sent_at desc, created_at desc limit 1;
      v_response := greatest(0, extract(epoch from (p_sent_at - coalesce(v_last_client, v_group.pending_since)))::int);
      v_answered := coalesce(v_answered, v_group.pending_message_id);
      update public.messages
         set response_time_seconds = v_response, answered_message_id = v_answered
       where id = v_msg_id;
    end if;

    update public.groups set
      pending_since = null,
      pending_message_id = null,
      pending_count = 0,
      last_message_at = p_sent_at,
      last_team_message_at = p_sent_at,
      last_message_preview = v_preview,
      -- \fechamento encerra a conversa; outra mensagem da equipe não reabre
      closed_at = case when v_closes then p_sent_at else closed_at end
    where id = p_group_id;

    -- resolve automaticamente alertas de "sem resposta" do grupo
    if v_response is not null then
      update public.alerts set status = 'resolved', resolved_at = now()
       where group_id = p_group_id and type = 'no_response' and status <> 'resolved';
    end if;
  elsif not p_opens_pending and v_group.pending_since is null then
    -- agradecimento/confirmação após a resposta (ou após o fechamento): não exige
    -- nova resposta nem reabre a conversa encerrada
    update public.groups set
      last_message_at = p_sent_at,
      last_client_message_at = p_sent_at,
      last_message_preview = v_preview
    where id = p_group_id;
  else
    -- conversa encerrada: esta mensagem do cliente inicia uma nova conversa
    update public.groups set
      conversation_started_at = case when closed_at is not null or pending_since is null then p_sent_at
                                     else conversation_started_at end,
      closed_at = null,
      pending_since = coalesce(pending_since, p_sent_at),
      pending_message_id = coalesce(pending_message_id, v_msg_id),
      pending_count = pending_count + 1,
      last_message_at = p_sent_at,
      last_client_message_at = p_sent_at,
      last_message_preview = v_preview
    where id = p_group_id;
  end if;

  return jsonb_build_object(
    'inserted', true,
    'message_id', v_msg_id,
    'response_time_seconds', v_response,
    'answered_message_id', v_answered
  );
end;
$$;
$mig0157$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0158_automation_steps_sector_responsibles.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0158', $mig0158$
-- =====================================================================
-- Automação: cobranças em etapas e responsável do setor.
--
--  * sectors.responsible_member_ids: as pessoas da equipe responsáveis
--    pelo setor (Configurações › Setores). A automação pode marcá-las.
--  * automation_rules.escalation_steps: uma etapa por cobrança (1ª, 2ª...),
--    cada uma com quem marcar: os responsáveis do grupo do cliente, os
--    responsáveis do setor do grupo e/ou pessoas escolhidas; e, opcional,
--    o tempo daquela cobrança (waitMin). Lista vazia = como antes (todas as
--    cobranças marcam mention_jids). Passando da última etapa, repete a última.
--    Formato de cada etapa:
--      {"waitMin": 15, "mentionGroupResponsibles": true,
--       "mentionSectorResponsibles": false, "mentionJids": ["5551...@s.whatsapp.net"]}
-- =====================================================================

alter table public.sectors
  add column if not exists responsible_member_ids uuid[] not null default '{}';

alter table public.automation_rules
  add column if not exists escalation_steps jsonb not null default '[]';

do $$ begin
  alter table public.automation_rules
    add constraint automation_rules_steps_check check (jsonb_typeof(escalation_steps) = 'array' and jsonb_array_length(escalation_steps) <= 10);
exception when duplicate_object then null; end $$;

-- lista sem repetidos e só com pessoas da equipe da empresa do setor
create or replace function public.sync_sector_responsibles()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  new.responsible_member_ids := coalesce(array(
    select x from (select distinct on (x) x, o from unnest(new.responsible_member_ids) with ordinality u(x, o)
                    where x is not null order by x, o) d order by o), '{}');
  if exists (select 1 from unnest(new.responsible_member_ids) x
             where not exists (select 1 from public.team_members t where t.id = x and t.company_id = new.company_id)) then
    raise exception 'O responsável do setor precisa ser uma pessoa da equipe desta empresa.';
  end if;
  return new;
end;
$$;

drop trigger if exists sectors_sync_responsibles on public.sectors;
create trigger sectors_sync_responsibles before insert or update of responsible_member_ids on public.sectors
  for each row execute function public.sync_sector_responsibles();

-- pessoa removida da equipe sai da lista dos setores (e dos grupos, 0056)
create or replace function public.team_member_drop_sector_responsible()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  update public.sectors set responsible_member_ids = array_remove(responsible_member_ids, old.id)
   where old.id = any(responsible_member_ids);
  return old;
end;
$$;

drop trigger if exists team_members_drop_sector_responsible on public.team_members;
create trigger team_members_drop_sector_responsible before delete on public.team_members
  for each row execute function public.team_member_drop_sector_responsible();
$mig0158$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0159_automation_ack_delay.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0159', $mig0159$
-- =====================================================================
-- Automação: espera antes do acuse de recebimento.
--
-- automation_rules.ack_delay_sec: segundos entre a mensagem do cliente e o
-- acuse no grupo dele (0 = na hora, como sempre). O aviso no grupo interno e
-- o alerta em tela continuam saindo na hora. Se a equipe responder durante a
-- espera, o acuse não é enviado. Máximo de 10 minutos.
-- =====================================================================

alter table public.automation_rules
  add column if not exists ack_delay_sec int not null default 0 check (ack_delay_sec >= 0 and ack_delay_sec <= 600);
$mig0159$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0160_stickers.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0160', $mig0160$
-- =====================================================================
-- Figurinhas: biblioteca da empresa e envio pelo painel.
--
--  * stickers: a biblioteca de figurinhas da empresa (arquivos .webp na pasta
--    <empresa>/stickers/ do Storage). Todos da empresa veem; quem pode responder
--    adiciona e marca favoritas; só administradores excluem.
--  * send_group_message (0147): aceita o tipo 'sticker'. O arquivo pode estar na
--    pasta do grupo (figurinha recebida nele) ou na biblioteca da empresa; até
--    1 MB; sem texto. O worker envia como figurinha de verdade.
-- =====================================================================

create table if not exists public.stickers (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  media_path  text not null,
  media_size  bigint not null default 0 check (media_size >= 0),
  name        text,
  favorite    boolean not null default false,
  source      text not null default 'upload' check (source in ('upload', 'received')),
  created_by  uuid default auth.uid(),
  created_at  timestamptz not null default now(),
  unique (company_id, media_path),
  check (media_path like company_id::text || '/stickers/%')
);
create index if not exists stickers_company_idx on public.stickers (company_id, favorite desc, created_at desc);

alter table public.stickers enable row level security;
drop policy if exists stickers_read on public.stickers;
create policy stickers_read on public.stickers for select
  using ((select public.is_active_user()) and company_id = (select public.current_company_id()));
drop policy if exists stickers_insert on public.stickers;
create policy stickers_insert on public.stickers for insert
  with check ((select public.is_active_user()) and (select public.can_write()) and company_id = (select public.current_company_id()));
drop policy if exists stickers_update on public.stickers;
create policy stickers_update on public.stickers for update
  using ((select public.is_active_user()) and (select public.can_write()) and company_id = (select public.current_company_id()))
  with check (company_id = (select public.current_company_id()));
drop policy if exists stickers_delete on public.stickers;
create policy stickers_delete on public.stickers for delete
  using ((select public.is_admin()) and company_id = (select public.current_company_id()));
grant select, insert, update, delete on public.stickers to authenticated;

create or replace function public.send_group_message(
  p_group_id uuid, p_body text, p_quoted_message_id uuid default null, p_closes boolean default false, p_media jsonb default null,
  p_mentions text[] default null
)
returns public.outgoing_messages
language plpgsql security definer set search_path = public
as $$
declare
  v_settings public.app_settings%rowtype;
  v_group    public.groups%rowtype;
  v_name     text;
  v_body     text := btrim(coalesce(p_body, ''));
  v_path     text;
  v_type     text := 'text';
  v_row      public.outgoing_messages;
  v_mentions text[] := coalesce(p_mentions, '{}');
begin
  if not public.is_active_user() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select * into v_settings from public.app_settings
   where company_id = (select company_id from public.groups where id = p_group_id);
  if not v_settings.reply_enabled then
    raise exception 'Responder pelo sistema está desligado. Um administrador pode ativar em Configurações › Geral.';
  end if;
  if v_settings.reply_allowed = 'admin' and not public.is_admin() then
    raise exception 'Só administradores podem responder pelo sistema.' using errcode = '42501';
  end if;

  select * into v_group from public.groups where id = p_group_id;
  if not found then
    raise exception 'Grupo não encontrado.';
  end if;
  if p_media is not null then
    v_path := p_media->>'path';
    v_type := coalesce(nullif(p_media->>'type', ''),
                       case when coalesce(p_media->>'mime', '') like 'audio/%' then 'audio' else 'document' end);
    if v_type not in ('image', 'video', 'audio', 'document', 'sticker') then
      raise exception 'Tipo de arquivo inválido.';
    end if;
    -- o arquivo precisa estar na pasta deste grupo (figurinha: ou na biblioteca de figurinhas da empresa)
    if v_path is null or not (v_path like v_group.company_id::text || '/' || v_group.id::text || '/%'
                              or (v_type = 'sticker' and v_path like v_group.company_id::text || '/stickers/%')) then
      raise exception 'Arquivo inválido.';
    end if;
    if v_type = 'sticker' then
      if coalesce((p_media->>'size')::bigint, 0) > 1024 * 1024 then
        raise exception 'A figurinha passa de 1 MB.';
      end if;
      v_body := '';
    elsif v_type = 'audio' then
      if coalesce((p_media->>'size')::bigint, 0) > 16 * 1024 * 1024 then
        raise exception 'O áudio passa de 16 MB.';
      end if;
      v_body := '';
    elsif coalesce((p_media->>'size')::bigint, 0) > 50 * 1024 * 1024 then
      raise exception 'O arquivo passa de 50 MB.';
    end if;
  elsif v_body = '' then
    raise exception 'Escreva a mensagem.';
  end if;
  if length(v_body) > 4000 then
    raise exception 'A mensagem passa de 4000 caracteres.';
  end if;
  if cardinality(v_mentions) > 50 then
    raise exception 'Marque no máximo 50 pessoas numa mensagem.';
  end if;
  if exists (select 1 from unnest(v_mentions) j where j !~ '^[0-9]{5,20}@(s\.whatsapp\.net|lid)$') then
    raise exception 'Menção inválida.';
  end if;
  if v_group.removed_at is not null then
    raise exception 'O número conectado não participa mais deste grupo.';
  end if;
  if not v_group.monitored then
    raise exception 'Ative o monitoramento do grupo para responder por aqui.';
  end if;
  if p_quoted_message_id is not null
     and not exists (select 1 from public.messages where id = p_quoted_message_id and group_id = p_group_id) then
    raise exception 'Mensagem citada não pertence a este grupo.';
  end if;

  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name
  from public.profiles where id = auth.uid();

  insert into public.outgoing_messages
    (group_id, instance_id, body, text_to_send, quoted_message_id, sender_name, created_by, closes_conversation,
     message_type, media_path, media_mime, media_size, media_name, voice, mentions)
  values
    (p_group_id, v_group.instance_id, v_body,
     case when v_type = 'audio' or (v_path is not null and v_body = '') then ''
          when v_settings.reply_sign_name then '*' || v_name || ':*' || E'\n' || v_body
          else v_body end,
     p_quoted_message_id, v_name, auth.uid(), coalesce(p_closes, false),
     v_type, v_path, p_media->>'mime', (p_media->>'size')::bigint, left(p_media->>'name', 200),
     v_type = 'audio' and coalesce((p_media->>'voice')::boolean, false), v_mentions)
  returning * into v_row;
  return v_row;
end;
$$;
$mig0160$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0161_history_recovery.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0161', $mig0161$
-- =====================================================================
-- Recuperar mensagens antigas de um grupo (recurso experimental).
--
-- Grupos que ficaram sem monitoramento (antes da 0157) não guardaram o que
-- chegou nesse intervalo. O administrador pede, na conversa do grupo, para
-- recuperar os últimos N dias: o worker pergunta ao celular conectado, em
-- páginas de 50 mensagens (histórico sob demanda do WhatsApp), a partir da
-- mensagem mais recente guardada, e grava o que faltava como HISTÓRICO
-- (não abre pendência, não gera alerta nem aciona automação).
--
--  * history_requests: um pedido por vez em cada grupo, com o andamento
--    (pedidos feitos, mensagens vistas e novas, até onde chegou) e o motivo
--    de ter parado.
--  * request_history_recovery / cancel_history_recovery: só administradores.
--  * request_history_recovery_all (+ _batch_status e cancel_..._batch): o administrador geral da
--    plataforma pede a recuperação de TODOS os grupos ativos da empresa de uma vez (um pedido por
--    grupo, ligados pelo batch_id), acompanha o conjunto e cancela tudo.
--  * O worker (chave de serviço) escreve o andamento.
-- =====================================================================

create table if not exists public.history_requests (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies(id) on delete cascade,
  group_id       uuid not null references public.groups(id) on delete cascade,
  requested_by   uuid default auth.uid(),
  days           int not null check (days between 1 and 30),
  since          timestamptz not null,
  status         text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed', 'cancelled')),
  requests_sent  int not null default 0,
  messages_found int not null default 0,
  messages_added int not null default 0,
  oldest_at      timestamptz,
  note           text,
  batch_id       uuid,
  created_at     timestamptz not null default now(),
  started_at     timestamptz,
  finished_at    timestamptz,
  updated_at     timestamptz not null default now()
);
-- um pedido aberto por grupo
create unique index if not exists history_requests_open_idx on public.history_requests (group_id) where status in ('pending', 'running');
create index if not exists history_requests_group_idx on public.history_requests (group_id, created_at desc);
alter table public.history_requests add column if not exists batch_id uuid;
create index if not exists history_requests_batch_idx on public.history_requests (company_id, batch_id) where batch_id is not null;

alter table public.history_requests enable row level security;
drop policy if exists history_requests_read on public.history_requests;
create policy history_requests_read on public.history_requests for select
  using ((select public.is_admin()) and company_id = (select public.current_company_id()));
grant select on public.history_requests to authenticated;

create or replace function public.request_history_recovery(p_group_id uuid, p_days int)
returns public.history_requests
language plpgsql security definer set search_path = public as $$
declare
  v_group public.groups%rowtype;
  v_row   public.history_requests;
begin
  if not public.is_admin() then
    raise exception 'Só administradores recuperam mensagens antigas.' using errcode = '42501';
  end if;
  if p_days is null or p_days < 1 or p_days > 30 then
    raise exception 'Escolha um período de 1 a 30 dias.';
  end if;
  select * into v_group from public.groups where id = p_group_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Grupo não encontrado.';
  end if;
  if v_group.removed_at is not null then
    raise exception 'O número conectado não participa mais deste grupo.';
  end if;
  begin
    insert into public.history_requests (company_id, group_id, days, since)
    values (v_group.company_id, v_group.id, p_days, now() - make_interval(days => p_days))
    returning * into v_row;
  exception when unique_violation then
    raise exception 'Já existe uma recuperação em andamento neste grupo.';
  end;
  return v_row;
end;
$$;
revoke all on function public.request_history_recovery(uuid, int) from public, anon;
grant execute on function public.request_history_recovery(uuid, int) to authenticated;

create or replace function public.cancel_history_recovery(p_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores cancelam a recuperação.' using errcode = '42501';
  end if;
  update public.history_requests
     set status = 'cancelled', finished_at = now(), updated_at = now(), note = coalesce(note, 'Cancelado por um administrador.')
   where id = p_id and company_id = public.current_company_id() and status in ('pending', 'running');
end;
$$;
revoke all on function public.cancel_history_recovery(uuid) from public, anon;
grant execute on function public.cancel_history_recovery(uuid) to authenticated;

-- ------------------------------------------------ todos os grupos (administrador geral da plataforma)
-- Um pedido por grupo ativo da empresa em que o administrador está, ligados por um mesmo batch_id.
-- Grupos que já têm pedido aberto ficam de fora (contados em skipped). p_only_unmonitored: só os sem monitoramento.
create or replace function public.request_history_recovery_all(p_days int, p_only_unmonitored boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_batch   uuid := gen_random_uuid();
  v_created int;
  v_eligible int;
begin
  if not public.is_platform_admin() then
    raise exception 'Só quem administra a plataforma recupera as mensagens de todos os grupos.' using errcode = '42501';
  end if;
  if p_days is null or p_days < 1 or p_days > 30 then
    raise exception 'Escolha um período de 1 a 30 dias.';
  end if;
  select count(*) into v_eligible from public.groups g
   where g.company_id = public.current_company_id() and g.removed_at is null
     and (not coalesce(p_only_unmonitored, false) or not g.monitored);
  insert into public.history_requests (company_id, group_id, days, since, batch_id)
  select g.company_id, g.id, p_days, now() - make_interval(days => p_days), v_batch
    from public.groups g
   where g.company_id = public.current_company_id() and g.removed_at is null
     and (not coalesce(p_only_unmonitored, false) or not g.monitored)
     and not exists (select 1 from public.history_requests h where h.group_id = g.id and h.status in ('pending', 'running'))
   order by g.last_message_at desc nulls last;
  get diagnostics v_created = row_count;
  return jsonb_build_object('batch_id', v_batch, 'created', v_created, 'skipped', v_eligible - v_created);
end;
$$;
revoke all on function public.request_history_recovery_all(int, boolean) from public, anon;
grant execute on function public.request_history_recovery_all(int, boolean) to authenticated;

-- andamento do pedido em lote mais recente da empresa (null = nunca houve)
create or replace function public.history_recovery_batch_status()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_batch uuid;
  v_out   jsonb;
begin
  if not public.is_platform_admin() then
    raise exception 'Só quem administra a plataforma vê o andamento da recuperação em todos os grupos.' using errcode = '42501';
  end if;
  select batch_id into v_batch from public.history_requests
   where company_id = public.current_company_id() and batch_id is not null
   order by created_at desc limit 1;
  if v_batch is null then
    return null;
  end if;
  select jsonb_build_object(
    'batch_id', v_batch,
    'days', max(days),
    'created_at', min(created_at),
    'total', count(*),
    'pending', count(*) filter (where status = 'pending'),
    'running', count(*) filter (where status = 'running'),
    'done', count(*) filter (where status = 'done'),
    'failed', count(*) filter (where status = 'failed'),
    'cancelled', count(*) filter (where status = 'cancelled'),
    'added', coalesce(sum(messages_added), 0),
    'found', coalesce(sum(messages_found), 0),
    'groups_with_news', count(*) filter (where messages_added > 0),
    'failed_notes', (
      select coalesce(jsonb_agg(jsonb_build_object('note', n.note, 'n', n.c) order by n.c desc), '[]'::jsonb)
      from (select note, count(*) c from public.history_requests
             where batch_id = v_batch and status = 'failed' group by note order by count(*) desc limit 5) n)
  ) into v_out
  from public.history_requests where batch_id = v_batch;
  return v_out;
end;
$$;
revoke all on function public.history_recovery_batch_status() from public, anon;
grant execute on function public.history_recovery_batch_status() to authenticated;

create or replace function public.cancel_history_recovery_batch(p_batch uuid)
returns int
language plpgsql security definer set search_path = public as $$
declare
  v_n int;
begin
  if not public.is_platform_admin() then
    raise exception 'Só quem administra a plataforma cancela a recuperação em todos os grupos.' using errcode = '42501';
  end if;
  update public.history_requests
     set status = 'cancelled', finished_at = now(), updated_at = now(), note = coalesce(note, 'Cancelado por um administrador.')
   where batch_id = p_batch and company_id = public.current_company_id() and status in ('pending', 'running');
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.cancel_history_recovery_batch(uuid) from public, anon;
grant execute on function public.cancel_history_recovery_batch(uuid) to authenticated;
$mig0161$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0162_admins_responsible_all.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0162', $mig0162$
-- =====================================================================
-- Administradores são responsáveis por todos os grupos.
--
--  * app_settings.admins_responsible_all (padrão: ligado): os administradores
--    da empresa passam a valer como responsáveis de TODOS os grupos, além dos
--    responsáveis escolhidos em cada grupo. Efeito:
--      - nas telas, ao lado dos responsáveis do grupo aparece "administradores";
--      - no Painel de grupos, filtrar por um administrador mostra todos os grupos;
--      - na automação de atendimento, a cobrança que marca "os responsáveis do
--        grupo" também marca os administradores (que tenham telefone cadastrado).
--    "Sem responsável" continua querendo dizer "nenhuma pessoa escolhida no
--    grupo" (para achar os grupos sem dono).
--  * admin_team_member_ids(): as pessoas da equipe ligadas, pelo e-mail de
--    acesso, a um administrador ativo da empresa.
-- =====================================================================

alter table public.app_settings
  add column if not exists admins_responsible_all boolean not null default true;

create or replace function public.admin_team_member_ids()
returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct t.id), '{}')
  from public.team_members t
  join public.profiles p on lower(btrim(p.email)) = lower(btrim(t.user_email))
  where t.company_id = public.current_company_id()
    and p.company_id = public.current_company_id()
    and t.active
    and p.active
    and (p.role = 'admin' or p.platform_admin)
$$;
revoke all on function public.admin_team_member_ids() from public, anon;
grant execute on function public.admin_team_member_ids() to authenticated;
$mig0162$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0163_admins_responsible_default_off.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0163', $mig0163$
-- =====================================================================
-- A chave "Administradores são responsáveis por todos os grupos" (0162)
-- passa a vir DESLIGADA.
--
-- Ligada, ela muda quem é marcado nas cobranças da automação (os
-- administradores entram junto dos responsáveis do grupo) e o que o filtro de
-- responsável do Painel de grupos mostra. Não era o que se queria: o pedido era
-- que o Painel de grupos dos administradores abra com o setor "Todos" (isso não
-- depende desta chave). Quem quiser a regra liga em Configurações › Geral.
-- =====================================================================

alter table public.app_settings alter column admins_responsible_all set default false;
update public.app_settings set admins_responsible_all = false where admins_responsible_all;
$mig0163$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0164_private_chat_release.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0164', $mig0164$
-- =====================================================================
-- Conversas privadas: "Liberar conversa" e histórico do atendimento.
--
--  * Liberar (só administradores): tira o responsável e devolve a conversa
--    para "Aguardando". A troca só acontece se a conversa ainda tiver
--    responsável (um único UPDATE com a condição), então dois cliques ou
--    dois administradores ao mesmo tempo não geram estado inconsistente:
--    o segundo recebe "Esta conversa já está sem responsável".
--  * O "sem resposta" não é zerado: nenhuma data de mensagem é tocada; o
--    tempo continua contando da última mensagem do cliente.
--  * Quem perdeu a conversa (released_from) não consegue responder por ela
--    até clicar em "Assumir"; o resto da equipe continua assumindo ao
--    responder, como antes.
--  * Histórico (private_chat_events): assumiu, transferiu, liberou e
--    finalizou, com quem fez, nomes da época, observação e data/hora.
--  * Transferir não devolve mais para "Aguardando" para atendentes: isso
--    passa a ser o "Liberar", dos administradores.
-- =====================================================================

-- ------------------------------------------------ histórico do atendimento
create table if not exists public.private_chat_events (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  chat_id    uuid not null references public.private_chats(id) on delete cascade,
  user_id    uuid references public.profiles(id) on delete set null,
  type       text not null check (type in ('assigned', 'released', 'transferred', 'finished')),
  note       text,
  metadata   jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists private_chat_events_chat_idx on public.private_chat_events (chat_id, created_at);
alter table public.private_chat_events enable row level security;
drop policy if exists private_chat_events_read on public.private_chat_events;
create policy private_chat_events_read on public.private_chat_events for select
  using (company_id = (select public.current_company_id()) and public.private_chat_visible(chat_id));
-- gravado só pelas funções abaixo (security definer)
revoke insert, update, delete on public.private_chat_events from anon, authenticated;
grant select on public.private_chat_events to authenticated;
do $$ begin
  begin alter publication supabase_realtime add table public.private_chat_events; exception when others then null; end;
end $$;

-- quem perdeu a conversa na liberação (bloqueia o envio dele até assumir de novo)
alter table public.private_chats
  add column if not exists released_from uuid references public.profiles(id) on delete set null;

-- qualquer caminho que dê um responsável à conversa tira o bloqueio
create or replace function public.private_chats_clear_released()
returns trigger language plpgsql as $$
begin
  if new.assigned_to is not null then
    new.released_from := null;
  end if;
  return new;
end;
$$;
drop trigger if exists private_chats_clear_released on public.private_chats;
create trigger private_chats_clear_released before update of assigned_to on public.private_chats
  for each row execute function public.private_chats_clear_released();

-- grava um evento com os nomes da época (o histórico não muda se alguém trocar de nome depois)
create or replace function public.log_private_chat_event(
  p_chat uuid, p_type text, p_from uuid default null, p_to uuid default null, p_note text default null, p_extra jsonb default '{}'::jsonb
)
returns void language plpgsql security definer set search_path = public as $$
declare
  c public.private_chats%rowtype;
  v_me uuid := auth.uid();
begin
  select * into c from public.private_chats where id = p_chat;
  if not found then
    return;
  end if;
  insert into public.private_chat_events (company_id, chat_id, user_id, type, note, metadata)
  values (c.company_id, c.id, v_me, p_type, nullif(btrim(coalesce(p_note, '')), ''),
          jsonb_strip_nulls(jsonb_build_object(
            'by_name', case when v_me is not null then public.user_display_name(v_me) end,
            'from', p_from, 'from_name', case when p_from is not null then public.user_display_name(p_from) end,
            'to', p_to, 'to_name', case when p_to is not null then public.user_display_name(p_to) end,
            'customer', coalesce(nullif(btrim(c.name), ''), c.phone)
          )) || coalesce(p_extra, '{}'::jsonb));
end;
$$;
revoke all on function public.log_private_chat_event(uuid, text, uuid, uuid, text, jsonb) from public, anon, authenticated;

-- ------------------------------------------------ liberar (só administradores)
create or replace function public.release_private_chat(p_chat uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  c public.private_chats%rowtype;
  v_prev uuid;
  v_me uuid := auth.uid();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if v_me is null or not public.private_sees_all() then
    raise exception 'Só administradores podem liberar conversas.' using errcode = '42501';
  end if;
  select * into c from public.private_chats where id = p_chat and company_id = public.current_company_id();
  if not found then
    raise exception 'Conversa não encontrada.' using errcode = 'P0002';
  end if;
  if c.closed_at is not null then
    raise exception 'Este atendimento está finalizado. Reabra a conversa antes de liberar.' using errcode = '22023';
  end if;
  -- troca só se ainda tiver responsável: dois cliques ou dois administradores não se atropelam
  update public.private_chats
     set released_from = assigned_to, assigned_to = null, assigned_at = null
   where id = p_chat and assigned_to is not null and closed_at is null
  returning released_from into v_prev;
  if v_prev is null then
    raise exception 'Esta conversa já está sem responsável.' using errcode = '22023';
  end if;
  perform public.log_private_chat_event(p_chat, 'released', v_prev, null, v_note);
  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary, details)
  select c.company_id, p.id, p.email, p.full_name, 'atendimento', 'liberou', 'private_chats', c.id::text,
         'Liberou a conversa com ' || coalesce(nullif(btrim(c.name), ''), c.phone, 'cliente') || ' (era de ' || public.user_display_name(v_prev) || ')',
         jsonb_strip_nulls(jsonb_build_object('motivo', v_note))
    from public.profiles p where p.id = v_me;
  -- quem atendia é avisado
  if v_prev <> v_me then
    perform public.queue_push(
      c.company_id, 'private', 'users',
      '🔓 Conversa liberada',
      coalesce(nullif(btrim(c.name), ''), c.phone, 'Conversa privada') || ' · por ' || public.user_display_name(v_me)
        || coalesce(E'\n' || left(v_note, 160), ''),
      '/private?c=' || c.id, null, array[v_prev], 'private:' || c.id, null);
  end if;
  select * into c from public.private_chats where id = p_chat;
  return to_jsonb(c);
end;
$$;
revoke all on function public.release_private_chat(uuid, text) from public, anon;
grant execute on function public.release_private_chat(uuid, text) to authenticated;

-- ------------------------------------------------ transferir / assumir (com histórico)
create or replace function public.assign_private_chat(p_chat uuid, p_user uuid, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  c public.private_chats%rowtype;
  v_me uuid := auth.uid();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public.private_chat_visible(p_chat) then
    raise exception 'Conversa não encontrada.';
  end if;
  select * into c from public.private_chats where id = p_chat;
  -- devolver para "Aguardando" é o "Liberar", dos administradores
  if p_user is null then
    if c.assigned_to is null and c.closed_at is null then
      return;
    end if;
    perform public.release_private_chat(p_chat, v_note);
    return;
  end if;
  -- sem responsável: qualquer um assume (ou passa para alguém); com responsável: ele ou um administrador
  if c.assigned_to is not null and c.assigned_to <> v_me and not public.private_sees_all() then
    raise exception 'Só o responsável ou um administrador muda o responsável desta conversa.' using errcode = '42501';
  end if;
  if not exists (
       select 1 from public.profiles p
        where p.id = p_user and p.company_id = c.company_id and p.active
          and (p.platform_admin or p.role in ('admin', 'agent'))) then
    raise exception 'Escolha um administrador ou atendente ativo da empresa.';
  end if;
  if p_user is not distinct from c.assigned_to and c.closed_at is null then
    return;
  end if;
  -- transferir uma conversa finalizada reabre o atendimento com quem recebeu
  update public.private_chats
     set assigned_to = p_user, assigned_at = now(), closed_at = null, closed_by = null
   where id = p_chat;
  if c.assigned_to is null and p_user = v_me then
    perform public.log_private_chat_event(p_chat, 'assigned', null, p_user, v_note);
  else
    perform public.log_private_chat_event(p_chat, 'transferred', c.assigned_to, p_user, v_note);
  end if;
  -- quem recebeu a conversa de outra pessoa é avisado
  if p_user <> v_me then
    perform public.queue_push(
      c.company_id, 'private', 'users',
      '💬 Conversa transferida para você',
      coalesce(nullif(btrim(c.name), ''), c.phone, 'Conversa privada') || ' · por ' || public.user_display_name(v_me)
        || coalesce(E'\n' || left(v_note, 160), ''),
      '/private?c=' || c.id, null, array[p_user], 'private:' || c.id, null);
  end if;
end;
$$;
revoke all on function public.assign_private_chat(uuid, uuid, text) from public, anon;
grant execute on function public.assign_private_chat(uuid, uuid, text) to authenticated;

-- ------------------------------------------------ finalizar e reabrir (com histórico)
create or replace function public.finish_private_chat(p_chat uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  c public.private_chats%rowtype;
  v_me uuid := auth.uid();
begin
  if not public.private_chat_visible(p_chat) then
    raise exception 'Conversa não encontrada.';
  end if;
  select * into c from public.private_chats where id = p_chat;
  if c.closed_at is not null then
    return;
  end if;
  if c.assigned_to is not null and c.assigned_to <> v_me and not public.private_sees_all() then
    raise exception 'Só o responsável ou um administrador finaliza este atendimento.' using errcode = '42501';
  end if;
  update public.private_chats
     set closed_at = now(), closed_by = v_me, unread_count = 0,
         assigned_to = coalesce(assigned_to, v_me), assigned_at = coalesce(assigned_at, now())
   where id = p_chat;
  perform public.log_private_chat_event(p_chat, 'finished', c.assigned_to, null, null);
end;
$$;
revoke all on function public.finish_private_chat(uuid) from public, anon;
grant execute on function public.finish_private_chat(uuid) to authenticated;

create or replace function public.reopen_private_chat(p_chat uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.private_chat_visible(p_chat) then
    raise exception 'Conversa não encontrada.';
  end if;
  update public.private_chats
     set closed_at = null, closed_by = null, assigned_to = auth.uid(), assigned_at = now()
   where id = p_chat and closed_at is not null;
  if found then
    perform public.log_private_chat_event(p_chat, 'assigned', null, auth.uid(), null, '{"reopened": true}'::jsonb);
  end if;
end;
$$;
revoke all on function public.reopen_private_chat(uuid) from public, anon;
grant execute on function public.reopen_private_chat(uuid) to authenticated;

-- ------------------------------------------------ envio pelo painel
-- na conversa sem responsável assume (com histórico); na finalizada, reabre com quem enviou;
-- quem perdeu a conversa na liberação precisa clicar em "Assumir" antes
create or replace function public.private_outgoing_owner()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  c public.private_chats%rowtype;
begin
  if auth.uid() is null then
    return new;                                   -- worker / sistema
  end if;
  select * into c from public.private_chats where id = new.chat_id;
  if not public.private_chat_visible(new.chat_id) then
    raise exception 'Esta conversa está com %. Peça para transferir para você.', public.user_display_name(c.assigned_to)
      using errcode = '42501';
  end if;
  if c.assigned_to is null and c.closed_at is null and c.released_from = auth.uid() then
    raise exception 'Esta conversa foi liberada por um administrador. Clique em "Assumir" para responder.'
      using errcode = '42501';
  end if;
  update public.private_chats set assigned_to = auth.uid(), assigned_at = now()
   where id = new.chat_id and assigned_to is null;
  if found then
    perform public.log_private_chat_event(new.chat_id, 'assigned', null, auth.uid(), null, '{"via": "envio"}'::jsonb);
  end if;
  update public.private_chats set closed_at = null, closed_by = null, assigned_to = auth.uid(), assigned_at = now()
   where id = new.chat_id and closed_at is not null;
  if found then
    perform public.log_private_chat_event(new.chat_id, 'assigned', null, auth.uid(), null, '{"reopened": true, "via": "envio"}'::jsonb);
  end if;
  return new;
end;
$$;
$mig0164$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0165_group_receive_diagnosis.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0165', $mig0165$
-- =====================================================================
-- Grupo que "parou de receber": diagnóstico e mensagens que não puderam
-- ser abertas.
--
--  * groups.undecrypted_count / last_undecrypted_at / last_undecrypted_reason:
--    o worker conta as mensagens do grupo que chegaram pelo WhatsApp mas não
--    puderam ser abertas (chave do grupo/sessão) e desconta as que chegam
--    depois pelo reenvio automático. O que sobra na conta foi perdido.
--  * group_receive_diagnosis(grupo), só administradores: o número que
--    monitora o grupo (situação, último sinal, quando recebeu a última
--    mensagem de QUALQUER grupo), as outras cópias do grupo em outros números
--    e a conta acima. Responde "o número parou?" ou "só este grupo?".
--  * O worker também pede sozinho a recuperação do intervalo quando chega
--    uma mensagem num grupo que ficou 24 h ou mais sem nada guardado
--    (history_requests sem requested_by = pedido automático).
-- =====================================================================

alter table public.groups
  add column if not exists undecrypted_count int not null default 0,
  add column if not exists last_undecrypted_at timestamptz,
  add column if not exists last_undecrypted_reason text;

-- só o worker (chave de serviço)
create or replace function public.note_undecrypted_message(p_group_id uuid, p_delta int, p_reason text default null)
returns void language sql security definer set search_path = public as $$
  update public.groups
     set undecrypted_count = greatest(0, undecrypted_count + p_delta),
         last_undecrypted_at = case when p_delta > 0 then now() else last_undecrypted_at end,
         last_undecrypted_reason = case when p_delta > 0 then coalesce(left(p_reason, 200), last_undecrypted_reason) else last_undecrypted_reason end
   where id = p_group_id
$$;
revoke all on function public.note_undecrypted_message(uuid, int, text) from public, anon, authenticated;
grant execute on function public.note_undecrypted_message(uuid, int, text) to service_role;

create or replace function public.group_receive_diagnosis(p_group_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  g public.groups%rowtype;
  v jsonb;
begin
  if not public.is_admin() then
    raise exception 'Só administradores veem o diagnóstico.' using errcode = '42501';
  end if;
  select * into g from public.groups where id = p_group_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Grupo não encontrado.' using errcode = 'P0002';
  end if;
  select jsonb_build_object(
    'group', jsonb_build_object(
      'last_message_at', g.last_message_at,
      'monitored', g.monitored,
      'removed_at', g.removed_at,
      'undecrypted_count', g.undecrypted_count,
      'last_undecrypted_at', g.last_undecrypted_at,
      'last_undecrypted_reason', g.last_undecrypted_reason),
    'instance', (
      select jsonb_build_object(
        'name', i.name, 'phone', i.phone, 'status', i.status, 'last_seen_at', i.last_seen_at,
        'connected_at', i.connected_at, 'last_error', i.last_error,
        'last_message_at', (select max(x.last_message_at) from public.groups x where x.instance_id = i.id and x.removed_at is null),
        'groups_active_24h', (select count(*) from public.groups x where x.instance_id = i.id and x.removed_at is null
                                and x.last_message_at > now() - interval '24 hours'))
        from public.whatsapp_instances i where i.id = g.instance_id),
    'copies', coalesce((
      select jsonb_agg(jsonb_build_object(
               'name', i.name, 'phone', i.phone, 'status', i.status,
               'monitored', c.monitored, 'removed_at', c.removed_at, 'last_message_at', c.last_message_at)
             order by c.last_message_at desc nulls last)
        from public.groups c join public.whatsapp_instances i on i.id = c.instance_id
       where c.jid = g.jid and c.company_id = g.company_id and c.id <> g.id), '[]'::jsonb),
    'auto_request', (
      select jsonb_build_object('status', r.status, 'created_at', r.created_at, 'messages_added', r.messages_added, 'note', r.note)
        from public.history_requests r
       where r.group_id = g.id and r.requested_by is null and r.batch_id is null
       order by r.created_at desc limit 1)
  ) into v;
  return v;
end;
$$;
revoke all on function public.group_receive_diagnosis(uuid) from public, anon;
grant execute on function public.group_receive_diagnosis(uuid) to authenticated;
$mig0165$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0166_group_copy_sync.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0166', $mig0166$
-- =====================================================================
-- Cópias do mesmo grupo em números diferentes: mantém as conversas iguais.
--
-- O mesmo grupo do WhatsApp aparece uma vez por número conectado que
-- participa dele (ex.: Cível e Trabalhista). Se um dos números deixa de
-- receber o grupo (desconectado, chave do grupo desatualizada), a cópia dele
-- fica parada enquanto a outra recebe tudo.
--
--  * sync_group_copies_core: copia para a cópia do grupo as mensagens que as
--    outras cópias têm e ela não (mesmo id do WhatsApp), desde uma data, e
--    recalcula a situação (pendência, última mensagem, tempos de resposta).
--    Mensagem "enviada pelo número" na outra cópia entra como da equipe.
--  * sync_group_copies(grupo, dias): botão do administrador (até 30 dias).
--  * sync_all_group_copies(horas): o worker roda de minuto em minuto (e 30
--    dias ao iniciar), em todos os grupos com mais de uma cópia.
-- Mensagens copiadas não disparam aviso de "mensagem nova" nem automação: o
-- número que recebeu já tratou; a cópia fica com a conversa e a pendência.
-- =====================================================================

create or replace function public.sync_group_copies_core(p_group_id uuid, p_since timestamptz)
returns int language plpgsql security definer set search_path = public as $$
declare
  g public.groups%rowtype;
  v_added int;
begin
  select * into g from public.groups where id = p_group_id and removed_at is null;
  if not found then
    return 0;
  end if;
  insert into public.messages (
    group_id, wa_message_id, sender_jid, sender_phone, sender_name, from_me, from_team, team_member_id,
    message_type, body, sent_at, opens_pending, ignored_as_last, closes_conversation,
    media_path, media_mime, media_size, media_seconds, media_status,
    quoted_wa_id, quoted_body, quoted_sender_jid, quoted_type, forwarded, contact_cards,
    edited_at, original_body, deleted_at)
  select distinct on (m.wa_message_id)
         g.id, m.wa_message_id, m.sender_jid, m.sender_phone, m.sender_name,
         false, m.from_team or m.from_me, m.team_member_id,
         m.message_type, m.body, m.sent_at, coalesce(m.opens_pending, true), coalesce(m.ignored_as_last, false), coalesce(m.closes_conversation, false),
         m.media_path, m.media_mime, m.media_size, m.media_seconds, m.media_status,
         m.quoted_wa_id, m.quoted_body, m.quoted_sender_jid, m.quoted_type, m.forwarded, m.contact_cards,
         m.edited_at, m.original_body, m.deleted_at
    from public.groups s
    join public.messages m on m.group_id = s.id and m.sent_at >= p_since
   where s.company_id = g.company_id and s.jid = g.jid and s.id <> g.id
     and m.anonymized_at is null and m.hidden_at is null
     and not exists (select 1 from public.messages x where x.group_id = g.id and x.wa_message_id = m.wa_message_id)
   order by m.wa_message_id, m.created_at
  on conflict (group_id, wa_message_id) do nothing;
  get diagnostics v_added = row_count;
  if v_added > 0 then
    perform public.rebuild_group_state(g.id, coalesce(g.pending_since, now()));
  end if;
  return v_added;
end;
$$;
revoke all on function public.sync_group_copies_core(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.sync_group_copies_core(uuid, timestamptz) to service_role;

-- botão do administrador: traz agora o que as outras cópias têm (até 30 dias)
create or replace function public.sync_group_copies(p_group_id uuid, p_days int default 30)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  g public.groups%rowtype;
  v_added int;
begin
  if not public.is_admin() then
    raise exception 'Só administradores sincronizam as cópias do grupo.' using errcode = '42501';
  end if;
  select * into g from public.groups where id = p_group_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Grupo não encontrado.' using errcode = 'P0002';
  end if;
  v_added := public.sync_group_copies_core(g.id, now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 30)));
  return jsonb_build_object('added', v_added);
end;
$$;
revoke all on function public.sync_group_copies(uuid, int) from public, anon;
grant execute on function public.sync_group_copies(uuid, int) to authenticated;

-- worker: todos os grupos com mais de uma cópia, nas últimas horas; devolve quantas mensagens e grupos
create or replace function public.sync_all_group_copies(p_hours int default 6)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r record;
  v_n int;
  v_added int := 0;
  v_groups int := 0;
  v_since timestamptz := now() - make_interval(hours => least(greatest(coalesce(p_hours, 6), 1), 24 * 30));
begin
  for r in
    select distinct t.id
      from public.groups t
      join public.groups s on s.company_id = t.company_id and s.jid = t.jid and s.id <> t.id
     where t.removed_at is null
       and s.last_message_at >= v_since
       and (t.last_message_at is null or s.last_message_at > t.last_message_at
            or exists (select 1 from public.messages m
                        where m.group_id = s.id and m.sent_at >= v_since
                          and not exists (select 1 from public.messages x where x.group_id = t.id and x.wa_message_id = m.wa_message_id)))
  loop
    v_n := public.sync_group_copies_core(r.id, v_since);
    if v_n > 0 then
      v_added := v_added + v_n;
      v_groups := v_groups + 1;
    end if;
  end loop;
  return jsonb_build_object('added', v_added, 'groups', v_groups);
end;
$$;
revoke all on function public.sync_all_group_copies(int) from public, anon, authenticated;
grant execute on function public.sync_all_group_copies(int) to service_role;

-- 0165 já aplicada em alguns bancos antes desta permissão explícita para o worker
do $$ begin
  if to_regprocedure('public.note_undecrypted_message(uuid,integer,text)') is not null then
    grant execute on function public.note_undecrypted_message(uuid, int, text) to service_role;
  end if;
end $$;
$mig0166$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0167_conversation_followup.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0167', $mig0167$
-- =====================================================================
-- Pendência da conversa por regras (sem IA): com quem ficou a próxima ação.
--
-- O worker lê as últimas mensagens de cada grupo e grava aqui (ver
-- worker/src/followup.ts):
--  * followup_status: 'company' (a empresa deve: pergunta do cliente sem
--    resposta, promessa da equipe sem entrega, documento do cliente a
--    conferir), 'client' (a equipe pediu algo ao cliente) ou 'resolved'.
--  * followup_kind / reason / excerpt / trigger: o porquê, para a tela.
--  * followup_due_at: prazo citado ("até sexta", "em 2 dias").
--  * "Não está pendente" (dismiss_group_followup): a pessoa marca à mão; só
--    as mensagens seguintes voltam a contar.
-- Configurações › Pendências: liga/desliga e frases de pedido ao cliente e
-- de entrega (as promessas usam os gatilhos de compromisso das demandas).
-- =====================================================================

alter table public.groups
  add column if not exists followup_status text check (followup_status in ('company', 'client', 'resolved')),
  add column if not exists followup_kind text,
  add column if not exists followup_reason text,
  add column if not exists followup_excerpt text,
  add column if not exists followup_trigger text,
  add column if not exists followup_message_id uuid,
  add column if not exists followup_since timestamptz,
  add column if not exists followup_due_at timestamptz,
  add column if not exists followup_actor text,
  add column if not exists followup_updated_at timestamptz,
  add column if not exists followup_dismissed_at timestamptz,
  add column if not exists followup_dismissed_by text;
create index if not exists groups_followup_idx on public.groups (company_id, followup_status) where followup_status in ('company', 'client');

alter table public.app_settings
  add column if not exists followup_enabled boolean not null default true,
  add column if not exists followup_request_phrases text[],
  add column if not exists followup_delivery_phrases text[];

-- "Não está pendente": quem pode ver o grupo e escrever (não vale para o perfil "somente ver painéis")
create or replace function public.dismiss_group_followup(p_group_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_name text;
begin
  if not public.can_write() then
    raise exception 'Seu perfil é somente para ver os painéis.' using errcode = '42501';
  end if;
  if not (p_group_id = any(public.visible_group_ids())) then
    raise exception 'Grupo não encontrado.' using errcode = 'P0002';
  end if;
  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();
  -- no log, uma linha clara em vez de "alterou o grupo: followup_..."
  perform set_config('app.activity_skip', 'on', true);
  update public.groups
     set followup_status = 'resolved', followup_kind = 'manual',
         followup_reason = 'Marcado como sem pendência', followup_excerpt = null, followup_trigger = null,
         followup_message_id = null, followup_since = null, followup_due_at = null,
         followup_actor = v_name, followup_updated_at = now(),
         followup_dismissed_at = now(), followup_dismissed_by = v_name
   where id = p_group_id;
  perform set_config('app.activity_skip', 'off', true);
  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary)
  select g.company_id, p.id, p.email, v_name, 'atendimento', 'alterou', 'groups', g.id::text,
         'Marcou a conversa do grupo ' || g.name || ' como sem pendência'
    from public.groups g, public.profiles p
   where g.id = p_group_id and p.id = auth.uid();
end;
$$;
revoke all on function public.dismiss_group_followup(uuid) from public, anon;
grant execute on function public.dismiss_group_followup(uuid) to authenticated;

-- regras mudaram (Configurações): o worker recalcula a pendência de todos os grupos da empresa aos poucos
create or replace function public.recompute_followups()
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores alteram as regras de pendência.' using errcode = '42501';
  end if;
  perform set_config('app.activity_skip', 'on', true);
  update public.groups set followup_updated_at = null where company_id = public.current_company_id();
  perform set_config('app.activity_skip', 'off', true);
end;
$$;
revoke all on function public.recompute_followups() from public, anon;
grant execute on function public.recompute_followups() to authenticated;
$mig0167$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0168_agenda_event_nature.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0168', $mig0168$
-- =====================================================================
-- Agenda: todo compromisso é "particular" ou "profissional" (obrigatório).
--
--  * agenda_events.nature: 'professional' | 'personal'. Os compromissos que
--    já existiam ficam como profissionais.
--  * save_agenda_event passa a receber p_nature: obrigatório ao criar (sem
--    ele: "Escolha se o compromisso é particular ou profissional."); na
--    edição, vazio mantém o que estava. Numa repetição, vale para este e os
--    próximos quando o escopo é "este e os próximos".
--  * As ocorrências geradas de uma repetição herdam a natureza do
--    compromisso (trigger), sem mexer nas funções da repetição.
-- A função antiga virou save_agenda_event_core (mesma lógica, só que sem a
-- natureza); a nova chama a antiga e grava a natureza em seguida.
-- =====================================================================

alter table public.agenda_events add column if not exists nature text;
update public.agenda_events set nature = 'professional' where nature is null;
alter table public.agenda_events drop constraint if exists agenda_events_nature_check;
alter table public.agenda_events add constraint agenda_events_nature_check check (nature in ('professional', 'personal'));

-- natureza de quem nasce sem ela: a escolhida no salvamento (variável da transação), a da série, ou profissional
create or replace function public.agenda_events_nature_default()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v text := nullif(current_setting('app.agenda_nature', true), '');
begin
  if new.nature is null then
    new.nature := coalesce(
      v,
      (select e.nature from public.agenda_events e where e.series_id is not null and e.series_id = new.series_id and e.nature is not null
        order by e.starts_at desc limit 1),
      'professional');
  end if;
  return new;
end;
$$;
drop trigger if exists agenda_events_nature_default on public.agenda_events;
create trigger agenda_events_nature_default before insert on public.agenda_events
  for each row execute function public.agenda_events_nature_default();

-- a função antiga vira o "miolo"
do $$
begin
  if to_regprocedure('public.save_agenda_event(uuid,text,text,timestamptz,boolean,uuid[],integer[],uuid,jsonb,text)') is not null
     and to_regprocedure('public.save_agenda_event_core(uuid,text,text,timestamptz,boolean,uuid[],integer[],uuid,jsonb,text)') is null then
    alter function public.save_agenda_event(uuid, text, text, timestamptz, boolean, uuid[], int[], uuid, jsonb, text) rename to save_agenda_event_core;
  end if;
end $$;

create or replace function public.save_agenda_event(
  p_id uuid, p_title text, p_notes text, p_starts_at timestamptz, p_all_day boolean, p_people uuid[],
  p_reminders int[] default null, p_type uuid default null, p_repeat jsonb default null, p_scope text default 'one',
  p_nature text default null
)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_id uuid;
  v_series uuid;
  v_start timestamptz;
begin
  if p_nature is not null and p_nature not in ('professional', 'personal') then
    raise exception 'Escolha se o compromisso é particular ou profissional.';
  end if;
  if p_id is null and p_nature is null then
    raise exception 'Escolha se o compromisso é particular ou profissional.';
  end if;
  -- as ocorrências criadas dentro desta chamada nascem com a natureza escolhida
  perform set_config('app.agenda_nature', coalesce(p_nature, ''), true);
  v_id := public.save_agenda_event_core(p_id, p_title, p_notes, p_starts_at, p_all_day, p_people, p_reminders, p_type, p_repeat, p_scope);
  if p_nature is not null then
    select series_id, starts_at into v_series, v_start from public.agenda_events where id = v_id;
    if p_id is not null and v_series is not null and p_scope = 'following' then
      update public.agenda_events set nature = p_nature where series_id = v_series and starts_at >= v_start;
    else
      update public.agenda_events set nature = p_nature where id = v_id;
    end if;
  end if;
  perform set_config('app.agenda_nature', '', true);
  return v_id;
end;
$$;
revoke all on function public.save_agenda_event(uuid, text, text, timestamptz, boolean, uuid[], int[], uuid, jsonb, text, text) from public, anon;
grant execute on function public.save_agenda_event(uuid, text, text, timestamptz, boolean, uuid[], int[], uuid, jsonb, text, text) to authenticated;
$mig0168$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0169_agenda_personal_busy.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0169', $mig0169$
-- =====================================================================
-- Agenda: compromisso particular só aparece como "Ocupado" para os outros.
--
--  * Quem vê os detalhes (título, observação, participantes) de um
--    compromisso particular: quem criou, os participantes e a pessoa da
--    equipe ligada a ele. Administradores NÃO veem o particular dos outros
--    (antes viam tudo): a regra está no banco (can_see / can_edit), então
--    vale para qualquer tela, inclusive o filtro da agenda.
--  * agenda_busy(de, até, usuários): os horários dos compromissos
--    particulares que a pessoa NÃO pode ver, só com início, "dia todo" e de
--    quais usuários pedidos são. Sem título, observação, tipo, nem como
--    abrir. A agenda mostra como "Ocupado".
-- =====================================================================

create or replace function public.can_see_agenda_event(p_event_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.agenda_events e
     where e.id = p_event_id and e.company_id = public.current_company_id() and public.is_active_user()
       and ((public.is_admin() and e.nature is distinct from 'personal') or e.owner_id = auth.uid()
            or e.member_id = any(public.my_team_member_ids())
            or exists (select 1 from public.agenda_event_people x where x.event_id = e.id and x.user_id = auth.uid())))
$$;
grant execute on function public.can_see_agenda_event(uuid) to authenticated;

create or replace function public.can_edit_agenda_event(p_event_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.agenda_events e
     where e.id = p_event_id and e.company_id = public.current_company_id() and public.can_write()
       and ((public.is_admin() and e.nature is distinct from 'personal') or e.owner_id = auth.uid() or e.member_id = any(public.my_team_member_ids())
            -- participante conclui/reabre e edita o que está na própria agenda
            or exists (select 1 from public.agenda_event_people x where x.event_id = e.id and x.user_id = auth.uid())))
$$;
grant execute on function public.can_edit_agenda_event(uuid) to authenticated;

-- horários "Ocupado": particulares dos usuários pedidos que quem pergunta não pode ver
create or replace function public.agenda_busy(p_from timestamptz, p_to timestamptz, p_users uuid[])
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('starts_at', b.starts_at, 'all_day', b.all_day, 'user_ids', b.user_ids)
                            order by b.starts_at), '[]'::jsonb)
    from (
      select e.starts_at, e.all_day, array_agg(distinct x.user_id) as user_ids
        from public.agenda_events e
        join public.agenda_event_people x on x.event_id = e.id
       where public.is_active_user()
         and e.company_id = public.current_company_id()
         and e.nature = 'personal'
         and e.done_at is null
         and x.user_id = any(coalesce(p_users, '{}'))
         and e.starts_at >= p_from and e.starts_at < p_to
         and not public.can_see_agenda_event(e.id)
       group by e.id, e.starts_at, e.all_day
       limit 2000
    ) b
$$;
revoke all on function public.agenda_busy(timestamptz, timestamptz, uuid[]) from public, anon;
grant execute on function public.agenda_busy(timestamptz, timestamptz, uuid[]) to authenticated;
$mig0169$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0170_my_agenda_reminders.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0170', $mig0170$
-- =====================================================================
-- Agenda: alerta dentro do sistema na hora de cada lembrete.
--
-- O push (celular e computador) e o WhatsApp já avisam nos lembretes
-- (queue_scheduled_pushes, 0098/0101). Com o sistema aberto, a tela agora
-- também mostra o alerta, com som e voz, no mesmo horário.
-- my_agenda_reminders(): os lembretes do usuário que tocaram nos últimos 15
-- minutos (mesma regra do push: minutos antes do horário; dia todo, a partir
-- das 8h do dia), dos compromissos de que ele participa (ou da pessoa da
-- equipe ligada a ele) e ainda não concluídos. A tela não repete o mesmo
-- lembrete (guarda o que já mostrou neste navegador).
-- =====================================================================

create or replace function public.my_agenda_reminders()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'event_id', x.id, 'title', x.title, 'starts_at', x.starts_at, 'all_day', x.all_day, 'minutes', x.m,
           'fire_at', x.fire_at, 'nature', x.nature, 'label', public.agenda_reminder_label(x.m, x.all_day))
         order by x.fire_at), '[]'::jsonb)
    from (
      select e.id, e.title, e.starts_at, e.all_day, e.nature, r.m, r.base - make_interval(mins => r.m) as fire_at
        from public.agenda_events e
        left join public.app_settings s on s.company_id = e.company_id
        cross join lateral unnest(e.reminders) as r0(m)
        cross join lateral (
          select r0.m as m,
                 case when e.all_day
                      then (((e.starts_at at time zone coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo'))::date + time '08:00')
                            at time zone coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo'))
                      else e.starts_at end as base
        ) r
       where public.is_active_user()
         and e.company_id = public.current_company_id()
         and e.done_at is null
         and e.starts_at > now() - interval '1 day' and e.starts_at < now() + interval '29 days'
         and (exists (select 1 from public.agenda_event_people p where p.event_id = e.id and p.user_id = auth.uid())
              or e.member_id = any(public.my_team_member_ids()))
         and r.base - make_interval(mins => r.m) <= now()
         and r.base - make_interval(mins => r.m) > now() - interval '15 minutes'
    ) x
$$;
revoke all on function public.my_agenda_reminders() from public, anon;
grant execute on function public.my_agenda_reminders() to authenticated;
$mig0170$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0171_agenda_new_event_realtime.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0171', $mig0171$
-- =====================================================================
-- Agenda: aviso em tela no instante em que alguém coloca um compromisso na
-- agenda de outra pessoa.
--
-- O push (celular e computador) e o WhatsApp já avisavam (agenda_people_push).
-- Com o sistema aberto, a tela agora também avisa na hora, pelo tempo real:
-- cada pessoa recebe só as linhas dela de agenda_event_people (a leitura já é
-- limitada por can_see_agenda_event).
-- =====================================================================

do $$
begin
  begin
    alter publication supabase_realtime add table public.agenda_event_people;
  exception when others then
    null; -- já estava na publicação (ou o banco não tem tempo real)
  end;
end $$;
$mig0171$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0172_agenda_event_end.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0172', $mig0172$
-- =====================================================================
-- Agenda: hora de término do compromisso.
--
--  * agenda_events.ends_at (opcional; "dia todo" não tem). Compromisso sem
--    término continua como antes (só o início).
--  * save_agenda_event ganha p_ends_at: vazio = sem término. O término tem
--    que ser depois do início e no máximo 24 h depois. Em repetição, cada
--    ocorrência guarda a mesma duração (as geradas depois também).
--  * Mudar o início de um compromisso (inclusive "este e os próximos") leva
--    o término junto, mantendo a duração.
--  * agenda_busy (0169) passa a devolver o término dos "Ocupado".
-- =====================================================================

alter table public.agenda_events add column if not exists ends_at timestamptz;

-- término de quem nasce sem ele: a duração escolhida no salvamento (variável da transação; 'none' = sem término) ou a da série
create or replace function public.agenda_events_end_default()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v text := nullif(current_setting('app.agenda_duration_min', true), '');
begin
  if new.ends_at is null and not coalesce(new.all_day, false) then
    if v is null then
      select new.starts_at + (e.ends_at - e.starts_at) into new.ends_at
        from public.agenda_events e
       where e.series_id is not null and e.series_id = new.series_id and e.ends_at is not null
       order by e.starts_at desc limit 1;
    elsif v <> 'none' then
      new.ends_at := new.starts_at + make_interval(mins => v::int);
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists agenda_events_end_default on public.agenda_events;
create trigger agenda_events_end_default before insert on public.agenda_events
  for each row execute function public.agenda_events_end_default();

-- mudou o início (editar, "este e os próximos"): o término acompanha, com a mesma duração
create or replace function public.agenda_events_end_follow()
returns trigger language plpgsql as $$
begin
  if new.starts_at is distinct from old.starts_at and new.ends_at is not null and new.ends_at is not distinct from old.ends_at then
    new.ends_at := new.ends_at + (new.starts_at - old.starts_at);
  end if;
  return new;
end;
$$;
drop trigger if exists agenda_events_end_follow on public.agenda_events;
create trigger agenda_events_end_follow before update of starts_at on public.agenda_events
  for each row execute function public.agenda_events_end_follow();

-- a função de 11 parâmetros (0168) é substituída pela de 12 (mesmos nomes + p_ends_at)
drop function if exists public.save_agenda_event(uuid, text, text, timestamptz, boolean, uuid[], int[], uuid, jsonb, text, text);
create or replace function public.save_agenda_event(
  p_id uuid, p_title text, p_notes text, p_starts_at timestamptz, p_all_day boolean, p_people uuid[],
  p_reminders int[] default null, p_type uuid default null, p_repeat jsonb default null, p_scope text default 'one',
  p_nature text default null, p_ends_at timestamptz default null
)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_id uuid;
  v_series uuid;
  v_start timestamptz;
  v_min int;
begin
  if p_nature is not null and p_nature not in ('professional', 'personal') then
    raise exception 'Escolha se o compromisso é particular ou profissional.';
  end if;
  if p_id is null and p_nature is null then
    raise exception 'Escolha se o compromisso é particular ou profissional.';
  end if;
  if coalesce(p_all_day, false) then
    p_ends_at := null;
  elsif p_ends_at is not null then
    if p_ends_at <= p_starts_at then
      raise exception 'O término deve ser depois do início.';
    end if;
    if p_ends_at > p_starts_at + interval '24 hours' then
      raise exception 'O término pode ser até 24 horas depois do início. Para mais tempo, use "dia todo".';
    end if;
  end if;
  v_min := case when p_ends_at is null then null else (extract(epoch from (p_ends_at - p_starts_at)) / 60)::int end;
  -- as ocorrências criadas dentro desta chamada nascem com a natureza e a duração escolhidas
  perform set_config('app.agenda_nature', coalesce(p_nature, ''), true);
  perform set_config('app.agenda_duration_min', coalesce(v_min::text, 'none'), true);
  v_id := public.save_agenda_event_core(p_id, p_title, p_notes, p_starts_at, p_all_day, p_people, p_reminders, p_type, p_repeat, p_scope);
  select series_id, starts_at into v_series, v_start from public.agenda_events where id = v_id;
  if p_nature is not null then
    if p_id is not null and v_series is not null and p_scope = 'following' then
      update public.agenda_events set nature = p_nature where series_id = v_series and starts_at >= v_start;
    else
      update public.agenda_events set nature = p_nature where id = v_id;
    end if;
  end if;
  -- término: este compromisso (ou este e os próximos) com a duração escolhida; sem término, limpa
  if p_id is not null and v_series is not null and p_scope = 'following' then
    update public.agenda_events
       set ends_at = case when v_min is null then null else starts_at + make_interval(mins => v_min) end
     where series_id = v_series and starts_at >= v_start;
  else
    update public.agenda_events
       set ends_at = case when v_min is null then null else starts_at + make_interval(mins => v_min) end
     where id = v_id;
  end if;
  perform set_config('app.agenda_nature', '', true);
  perform set_config('app.agenda_duration_min', '', true);
  return v_id;
end;
$$;
revoke all on function public.save_agenda_event(uuid, text, text, timestamptz, boolean, uuid[], int[], uuid, jsonb, text, text, timestamptz) from public, anon;
grant execute on function public.save_agenda_event(uuid, text, text, timestamptz, boolean, uuid[], int[], uuid, jsonb, text, text, timestamptz) to authenticated;

-- "Ocupado" (0169) com o término
create or replace function public.agenda_busy(p_from timestamptz, p_to timestamptz, p_users uuid[])
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('starts_at', b.starts_at, 'ends_at', b.ends_at, 'all_day', b.all_day, 'user_ids', b.user_ids)
                            order by b.starts_at), '[]'::jsonb)
    from (
      select e.starts_at, e.ends_at, e.all_day, array_agg(distinct x.user_id) as user_ids
        from public.agenda_events e
        join public.agenda_event_people x on x.event_id = e.id
       where public.is_active_user()
         and e.company_id = public.current_company_id()
         and e.nature = 'personal'
         and e.done_at is null
         and x.user_id = any(coalesce(p_users, '{}'))
         and e.starts_at >= p_from and e.starts_at < p_to
         and not public.can_see_agenda_event(e.id)
       group by e.id, e.starts_at, e.ends_at, e.all_day
       limit 2000
    ) b
$$;
revoke all on function public.agenda_busy(timestamptz, timestamptz, uuid[]) from public, anon;
grant execute on function public.agenda_busy(timestamptz, timestamptz, uuid[]) to authenticated;
$mig0172$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0173_group_sla_admin_only.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0173', $mig0173$
-- =====================================================================
-- O SLA (tempo de resposta) de cada grupo é só do administrador.
--
-- Fica na tela Grupos (só para administradores). O banco também recusa a
-- mudança de groups.sla_minutes por quem não é administrador (ou
-- administrador da plataforma), como já faz com o monitoramento (0156).
-- Não afeta o worker nem o SQL Editor (sem usuário logado).
-- =====================================================================

create or replace function public.guard_group_monitoring()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_admin() then
    if new.monitored is distinct from old.monitored then
      raise exception 'Só administradores ligam ou desligam o monitoramento dos grupos.' using errcode = '42501';
    end if;
    if new.sla_minutes is distinct from old.sla_minutes then
      raise exception 'Só administradores mudam o SLA dos grupos.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists groups_monitoring_guard on public.groups;
create trigger groups_monitoring_guard before update of monitored, sla_minutes on public.groups
  for each row execute function public.guard_group_monitoring();
$mig0173$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0174_monitor_for_admins.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0174', $mig0174$
-- =====================================================================
-- Acompanhamento liberado para os administradores.
--
-- Antes só o administrador da plataforma via a tela (todas as empresas).
-- Agora o administrador de cada empresa também vê o acompanhamento, mas só
-- da PRÓPRIA empresa: usuários online, quem acessa e quem não acessa, números
-- de WhatsApp e movimento. Usuários da plataforma não aparecem para ele.
-- O administrador da plataforma continua vendo todas as empresas.
-- =====================================================================

create or replace function public.platform_monitor()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_today timestamptz := date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
begin
  -- administrador da plataforma: todas as empresas; administrador de uma empresa: só a dele (e sem os usuários da plataforma)
  if not public.is_admin() then
    raise exception 'Somente administradores veem o acompanhamento.' using errcode = '42501';
  end if;
  return coalesce((
    with u as (
      select p.id, p.company_id, coalesce(nullif(btrim(p.full_name), ''), p.email) as name, p.email, p.role,
             p.platform_admin,
             -- último acesso: o painel aberto (last_seen_at) ou o último login
             greatest(p.last_seen_at, a.last_sign_in_at) as last_access,
             p.last_seen_at >= now() - interval '3 minutes' as online
        from public.profiles p
        left join auth.users a on a.id = p.id
       where p.active and p.company_id is not null
         and (public.is_platform_admin() or (p.company_id = public.current_company_id() and not p.platform_admin))
    ),
    msgs as (
      select g.company_id,
             count(*) filter (where m.sent_at >= v_today) as today,
             count(*) as d7
        from public.messages m join public.groups g on g.id = m.group_id
       where m.sent_at >= now() - interval '7 days'
       group by g.company_id
    ),
    pmsgs as (
      select company_id, count(*) filter (where sent_at >= v_today) as today, count(*) as d7
        from public.private_messages where sent_at >= now() - interval '7 days'
       group by company_id
    )
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'active', c.active, 'created_at', c.created_at,
      'users', (select count(*) from u where u.company_id = c.id),
      'online', (select count(*) from u where u.company_id = c.id and u.online),
      'today', (select count(*) from u where u.company_id = c.id and u.last_access >= v_today),
      'week', (select count(*) from u where u.company_id = c.id and u.last_access >= now() - interval '7 days'),
      'idle_7d', (select count(*) from u where u.company_id = c.id and u.last_access < now() - interval '7 days'),
      'never', (select count(*) from u where u.company_id = c.id and u.last_access is null),
      'last_access', (select max(u.last_access) from u where u.company_id = c.id),
      'numbers', (select count(*) from public.whatsapp_instances w where w.company_id = c.id),
      'numbers_connected', (select count(*) from public.whatsapp_instances w where w.company_id = c.id and w.status = 'connected'),
      'numbers_list', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(nullif(w.push_name, ''), w.name), 'phone', w.phone,
                                                                    'status', w.status, 'last_seen_at', w.last_seen_at) order by w.name)
                                  from public.whatsapp_instances w where w.company_id = c.id), '[]'::jsonb),
      'groups', (select count(*) from public.groups g where g.company_id = c.id and g.monitored and g.removed_at is null),
      'groups_waiting', (select count(*) from public.groups g where g.company_id = c.id and g.monitored and g.removed_at is null and g.pending_since is not null),
      'messages_today', coalesce((select today from msgs where msgs.company_id = c.id), 0),
      'messages_7d', coalesce((select d7 from msgs where msgs.company_id = c.id), 0),
      'private_today', coalesce((select today from pmsgs where pmsgs.company_id = c.id), 0),
      'private_7d', coalesce((select d7 from pmsgs where pmsgs.company_id = c.id), 0),
      'private_waiting', (select count(*) from public.private_chats pc where pc.company_id = c.id and pc.assigned_to is null and pc.closed_at is null and pc.last_message_at is not null),
      'alerts_open', (select count(*) from public.alerts al where al.company_id = c.id and al.status <> 'resolved'),
      'demands_open', (select count(*) from public.demands d where d.company_id = c.id and d.status in ('aberta', 'em_andamento')),
      'demands_overdue', (select count(*) from public.demands d where d.company_id = c.id and d.status in ('aberta', 'em_andamento') and d.promised_at < now()),
      'last_activity', (select max(l.created_at) from public.activity_log l where l.company_id = c.id),
      'people', coalesce((select jsonb_agg(jsonb_build_object('name', u.name, 'email', u.email, 'role', u.role,
                                                              'platform_admin', u.platform_admin,
                                                              'last_access', u.last_access, 'online', coalesce(u.online, false))
                                           order by coalesce(u.online, false) desc, u.last_access desc nulls last, u.name)
                            from u where u.company_id = c.id), '[]'::jsonb)
    ) order by c.active desc, c.name)
    from public.companies c
   where public.is_platform_admin() or c.id = public.current_company_id()
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.platform_monitor() from public, anon;
grant execute on function public.platform_monitor() to authenticated;
$mig0174$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0175_agenda_multi_day.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0175', $mig0175$
-- =====================================================================
-- Agenda: compromisso de vários dias (começa num dia e termina em outro).
--
--  * O término pode cair em outro dia (até 31 dias depois do início), também
--    em "dia todo" (de um dia ao outro). Antes só valia até 24 h e não valia
--    em "dia todo".
--  * Em repetição, cada ocorrência guarda a mesma duração (a regra de
--    herdar a duração, 0172, passa a valer também para "dia todo").
-- =====================================================================

-- a duração herdada vale também para "dia todo" com término em outro dia
create or replace function public.agenda_events_end_default()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v text := nullif(current_setting('app.agenda_duration_min', true), '');
begin
  if new.ends_at is null then
    if v is null then
      select new.starts_at + (e.ends_at - e.starts_at) into new.ends_at
        from public.agenda_events e
       where e.series_id is not null and e.series_id = new.series_id and e.ends_at is not null
       order by e.starts_at desc limit 1;
    elsif v <> 'none' then
      new.ends_at := new.starts_at + make_interval(mins => v::int);
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.save_agenda_event(
  p_id uuid, p_title text, p_notes text, p_starts_at timestamptz, p_all_day boolean, p_people uuid[],
  p_reminders int[] default null, p_type uuid default null, p_repeat jsonb default null, p_scope text default 'one',
  p_nature text default null, p_ends_at timestamptz default null
)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_id uuid;
  v_series uuid;
  v_start timestamptz;
  v_min int;
begin
  if p_nature is not null and p_nature not in ('professional', 'personal') then
    raise exception 'Escolha se o compromisso é particular ou profissional.';
  end if;
  if p_id is null and p_nature is null then
    raise exception 'Escolha se o compromisso é particular ou profissional.';
  end if;
  -- término em outro dia (0175): compromisso de vários dias, até 31 dias; "dia todo" vale só de um dia ao outro
  if p_ends_at is not null then
    if p_ends_at <= p_starts_at then
      raise exception 'O término deve ser depois do início.';
    end if;
    if p_ends_at > p_starts_at + interval '31 days' then
      raise exception 'O compromisso pode durar até 31 dias. Para períodos maiores, use a repetição.';
    end if;
  end if;
  v_min := case when p_ends_at is null then null else (extract(epoch from (p_ends_at - p_starts_at)) / 60)::int end;
  -- as ocorrências criadas dentro desta chamada nascem com a natureza e a duração escolhidas
  perform set_config('app.agenda_nature', coalesce(p_nature, ''), true);
  perform set_config('app.agenda_duration_min', coalesce(v_min::text, 'none'), true);
  v_id := public.save_agenda_event_core(p_id, p_title, p_notes, p_starts_at, p_all_day, p_people, p_reminders, p_type, p_repeat, p_scope);
  select series_id, starts_at into v_series, v_start from public.agenda_events where id = v_id;
  if p_nature is not null then
    if p_id is not null and v_series is not null and p_scope = 'following' then
      update public.agenda_events set nature = p_nature where series_id = v_series and starts_at >= v_start;
    else
      update public.agenda_events set nature = p_nature where id = v_id;
    end if;
  end if;
  -- término: este compromisso (ou este e os próximos) com a duração escolhida; sem término, limpa
  if p_id is not null and v_series is not null and p_scope = 'following' then
    update public.agenda_events
       set ends_at = case when v_min is null then null else starts_at + make_interval(mins => v_min) end
     where series_id = v_series and starts_at >= v_start;
  else
    update public.agenda_events
       set ends_at = case when v_min is null then null else starts_at + make_interval(mins => v_min) end
     where id = v_id;
  end if;
  perform set_config('app.agenda_nature', '', true);
  perform set_config('app.agenda_duration_min', '', true);
  return v_id;
end;
$$;
revoke all on function public.save_agenda_event(uuid, text, text, timestamptz, boolean, uuid[], int[], uuid, jsonb, text, text, timestamptz) from public, anon;
grant execute on function public.save_agenda_event(uuid, text, text, timestamptz, boolean, uuid[], int[], uuid, jsonb, text, text, timestamptz) to authenticated;
$mig0175$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0176_agenda_delete_creator_only.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0176', $mig0176$
-- =====================================================================
-- Agenda: só quem criou o compromisso pode excluí-lo.
--
-- Antes, quem podia editar (administrador, participante, pessoa ligada)
-- também excluía. Agora a exclusão é só de quem inseriu (owner_id; nos
-- antigos sem dono, created_by). Editar e concluir continuam como estavam.
-- =====================================================================

create or replace function public.can_delete_agenda_event(p_event_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.can_edit_agenda_event(p_event_id)
     and exists (
       select 1 from public.agenda_events e
        where e.id = p_event_id and coalesce(e.owner_id, e.created_by) = auth.uid())
$$;
revoke all on function public.can_delete_agenda_event(uuid) from public, anon;
grant execute on function public.can_delete_agenda_event(uuid) to authenticated;

-- excluir uma ocorrência ou "este e os próximos": só o criador
create or replace function public.delete_agenda_event(p_id uuid, p_scope text default 'one')
returns void language plpgsql security definer set search_path = public as $$
declare
  e public.agenda_events%rowtype;
begin
  if not public.can_edit_agenda_event(p_id) then
    raise exception 'Compromisso não encontrado.';
  end if;
  if not public.can_delete_agenda_event(p_id) then
    raise exception 'Só quem criou o compromisso pode excluí-lo.';
  end if;
  select * into e from public.agenda_events where id = p_id;
  if p_scope = 'following' and e.series_id is not null then
    perform public.agenda_series_stop(e.series_id, e.starts_at);
    delete from public.agenda_events where series_id = e.series_id and starts_at >= e.starts_at;
  else
    delete from public.agenda_events where id = p_id;
  end if;
end;
$$;
revoke all on function public.delete_agenda_event(uuid, text) from public, anon;
grant execute on function public.delete_agenda_event(uuid, text) to authenticated;

-- exclusão direta na tabela segue a mesma regra
drop policy if exists agenda_events_delete on public.agenda_events;
create policy agenda_events_delete on public.agenda_events for delete using (public.can_delete_agenda_event(id));
$mig0176$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0177_message_search.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0177', $mig0177$
-- =====================================================================
-- Pesquisa de mensagens (grupos e conversas privadas), como no WhatsApp.
--
--  * search_norm(texto): minúsculas e sem acento, para "audiencia" achar
--    "Audiência". Usa a extensão unaccent quando ela existe; sem ela, só
--    minúsculas.
--  * search_group_messages / search_private_messages: devolvem as mensagens
--    que contêm o texto, da mais nova para a mais antiga. Rodam com o
--    usuário que pergunta (security invoker): só aparece o que ele já pode
--    ver (grupos e conversas dos setores dele, as que atende etc.).
--      - p_group / p_chat: pesquisa dentro de uma conversa só; vazio =
--        em todas as que a pessoa vê.
--      - mensagens apagadas, ocultas ("apagar para mim") e anonimizadas
--        não entram.
--  * Índice trigrama (pg_trgm) no texto das mensagens, para a pesquisa
--    geral não varrer a tabela toda. Se a extensão não puder ser criada, a
--    pesquisa continua funcionando, só mais devagar.
-- =====================================================================

do $$
begin
  begin
    create extension if not exists unaccent with schema extensions;
  exception when others then
    begin
      create extension if not exists unaccent;
    exception when others then
      raise notice 'unaccent indisponível: a pesquisa ignora só maiúsculas/minúsculas';
    end;
  end;
  begin
    create extension if not exists pg_trgm with schema extensions;
  exception when others then
    begin
      create extension if not exists pg_trgm;
    exception when others then
      raise notice 'pg_trgm indisponível: a pesquisa geral fica mais lenta';
    end;
  end;
end $$;

-- minúsculas e sem acento (imutável, para poder indexar)
do $$
begin
  if to_regprocedure('extensions.unaccent(text)') is not null or to_regprocedure('public.unaccent(text)') is not null then
    execute $f$
      create or replace function public.search_norm(t text) returns text
      language sql immutable parallel safe set search_path = public, extensions
      as $b$ select lower(unaccent(coalesce(t, ''))) $b$
    $f$;
  else
    execute $f$
      create or replace function public.search_norm(t text) returns text
      language sql immutable parallel safe
      as $b$ select lower(coalesce(t, '')) $b$
    $f$;
  end if;
end $$;
grant execute on function public.search_norm(text) to authenticated;

-- índices trigrama (opcionais)
do $$
begin
  perform set_config('search_path', current_setting('search_path') || ', extensions', true);
  execute 'create index if not exists messages_body_search_idx on public.messages using gin (public.search_norm(body) gin_trgm_ops) where body is not null';
  execute 'create index if not exists private_messages_body_search_idx on public.private_messages using gin (public.search_norm(body) gin_trgm_ops) where body is not null';
exception when others then
  raise notice 'índice de pesquisa não criado (%): a pesquisa funciona, só mais devagar', sqlerrm;
end $$;

-- o texto digitado vira um padrão LIKE seguro (% e _ valem como letras comuns)
create or replace function public.search_pattern(p_term text) returns text
language sql immutable parallel safe as $$
  select '%' || replace(replace(replace(public.search_norm(btrim(p_term)), '\', '\\'), '%', '\%'), '_', '\_') || '%'
$$;
grant execute on function public.search_pattern(text) to authenticated;

-- grupos
create or replace function public.search_group_messages(p_term text, p_group uuid default null, p_limit int default 50)
returns table (id uuid, group_id uuid, group_name text, sender_name text, from_me boolean, message_type text, body text, sent_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select m.id, m.group_id, g.name, m.sender_name, m.from_me, m.message_type, m.body, m.sent_at
    from public.messages m
    join public.groups g on g.id = m.group_id
   where char_length(btrim(coalesce(p_term, ''))) >= 2
     and (p_group is null or m.group_id = p_group)
     and m.body is not null
     and m.deleted_at is null and m.hidden_at is null and m.anonymized_at is null
     and not public.is_technical_message_type(m.message_type)
     and public.search_norm(m.body) like public.search_pattern(p_term)
   order by m.sent_at desc, m.id desc
   limit least(greatest(coalesce(p_limit, 50), 1), 500)
$$;
revoke all on function public.search_group_messages(text, uuid, int) from public, anon;
grant execute on function public.search_group_messages(text, uuid, int) to authenticated;

-- conversas privadas
create or replace function public.search_private_messages(p_term text, p_chat uuid default null, p_limit int default 50)
returns table (id uuid, chat_id uuid, chat_name text, chat_phone text, from_me boolean, message_type text, body text, sent_at timestamptz)
language sql stable security invoker set search_path = public as $$
  select m.id, m.chat_id, c.name, c.phone, m.from_me, m.message_type, m.body, m.sent_at
    from public.private_messages m
    join public.private_chats c on c.id = m.chat_id
   where char_length(btrim(coalesce(p_term, ''))) >= 2
     and (p_chat is null or m.chat_id = p_chat)
     and m.body is not null
     and m.deleted_at is null and m.hidden_at is null and m.anonymized_at is null
     and public.search_norm(m.body) like public.search_pattern(p_term)
   order by m.sent_at desc, m.id desc
   limit least(greatest(coalesce(p_limit, 50), 1), 500)
$$;
revoke all on function public.search_private_messages(text, uuid, int) from public, anon;
grant execute on function public.search_private_messages(text, uuid, int) to authenticated;
$mig0177$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0178_private_history_recovery.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0178', $mig0178$
-- =====================================================================
-- Recuperar mensagens antigas das CONVERSAS PRIVADAS, só para o administrador
-- geral da plataforma (recurso experimental, como o dos grupos, 0161).
--
--  * private_history_requests: um pedido por vez em cada conversa, com o
--    andamento (pedidos feitos, mensagens vistas e novas, até onde chegou).
--  * request_private_history_recovery / cancel_private_history_recovery: só
--    quem administra a plataforma. O worker (chave de serviço) faz o pedido
--    ao celular conectado e grava o andamento.
--  * A recuperação dos GRUPOS (0161) também passa a ser só do administrador
--    geral: o pedido, o cancelamento e a leitura do andamento.
-- =====================================================================

create table if not exists public.private_history_requests (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies(id) on delete cascade,
  chat_id        uuid not null references public.private_chats(id) on delete cascade,
  requested_by   uuid default auth.uid(),
  days           int not null check (days between 1 and 30),
  since          timestamptz not null,
  status         text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed', 'cancelled')),
  requests_sent  int not null default 0,
  messages_found int not null default 0,
  messages_added int not null default 0,
  oldest_at      timestamptz,
  note           text,
  created_at     timestamptz not null default now(),
  started_at     timestamptz,
  finished_at    timestamptz,
  updated_at     timestamptz not null default now()
);
create unique index if not exists private_history_requests_open_idx on public.private_history_requests (chat_id) where status in ('pending', 'running');
create index if not exists private_history_requests_chat_idx on public.private_history_requests (chat_id, created_at desc);

alter table public.private_history_requests enable row level security;
drop policy if exists private_history_requests_read on public.private_history_requests;
create policy private_history_requests_read on public.private_history_requests for select
  using ((select public.is_platform_admin()) and company_id = (select public.current_company_id()));
grant select on public.private_history_requests to authenticated;

create or replace function public.request_private_history_recovery(p_chat_id uuid, p_days int)
returns public.private_history_requests
language plpgsql security definer set search_path = public as $$
declare
  v_chat public.private_chats%rowtype;
  v_row  public.private_history_requests;
begin
  if not public.is_platform_admin() then
    raise exception 'Só quem administra a plataforma recupera mensagens antigas.' using errcode = '42501';
  end if;
  if p_days is null or p_days < 1 or p_days > 30 then
    raise exception 'Escolha um período de 1 a 30 dias.';
  end if;
  select * into v_chat from public.private_chats where id = p_chat_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Conversa não encontrada.';
  end if;
  begin
    insert into public.private_history_requests (company_id, chat_id, days, since)
    values (v_chat.company_id, v_chat.id, p_days, now() - make_interval(days => p_days))
    returning * into v_row;
  exception when unique_violation then
    raise exception 'Já existe uma recuperação em andamento nesta conversa.';
  end;
  return v_row;
end;
$$;
revoke all on function public.request_private_history_recovery(uuid, int) from public, anon;
grant execute on function public.request_private_history_recovery(uuid, int) to authenticated;

create or replace function public.cancel_private_history_recovery(p_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Só quem administra a plataforma cancela a recuperação.' using errcode = '42501';
  end if;
  update public.private_history_requests
     set status = 'cancelled', finished_at = now(), updated_at = now(), note = coalesce(note, 'Cancelado pelo administrador geral.')
   where id = p_id and company_id = public.current_company_id() and status in ('pending', 'running');
end;
$$;
revoke all on function public.cancel_private_history_recovery(uuid) from public, anon;
grant execute on function public.cancel_private_history_recovery(uuid) to authenticated;

-- ------------------------------------------------ grupos (0161): também só o administrador geral
do $$
begin
  if to_regprocedure('public.request_history_recovery(uuid,integer)') is not null then
    execute $f$
      create or replace function public.request_history_recovery(p_group_id uuid, p_days int)
      returns public.history_requests
      language plpgsql security definer set search_path = public as $b$
      declare
        v_group public.groups%rowtype;
        v_row   public.history_requests;
      begin
        if not public.is_platform_admin() then
          raise exception 'Só quem administra a plataforma recupera mensagens antigas.' using errcode = '42501';
        end if;
        if p_days is null or p_days < 1 or p_days > 30 then
          raise exception 'Escolha um período de 1 a 30 dias.';
        end if;
        select * into v_group from public.groups where id = p_group_id and company_id = public.current_company_id();
        if not found then
          raise exception 'Grupo não encontrado.';
        end if;
        if v_group.removed_at is not null then
          raise exception 'O número conectado não participa mais deste grupo.';
        end if;
        begin
          insert into public.history_requests (company_id, group_id, days, since)
          values (v_group.company_id, v_group.id, p_days, now() - make_interval(days => p_days))
          returning * into v_row;
        exception when unique_violation then
          raise exception 'Já existe uma recuperação em andamento neste grupo.';
        end;
        return v_row;
      end;
      $b$
    $f$;
    execute $f$
      create or replace function public.cancel_history_recovery(p_id uuid)
      returns void
      language plpgsql security definer set search_path = public as $b$
      begin
        if not public.is_platform_admin() then
          raise exception 'Só quem administra a plataforma cancela a recuperação.' using errcode = '42501';
        end if;
        update public.history_requests
           set status = 'cancelled', finished_at = now(), updated_at = now(), note = coalesce(note, 'Cancelado pelo administrador geral.')
         where id = p_id and company_id = public.current_company_id() and status in ('pending', 'running');
      end;
      $b$
    $f$;
    drop policy if exists history_requests_read on public.history_requests;
    create policy history_requests_read on public.history_requests for select
      using ((select public.is_platform_admin()) and company_id = (select public.current_company_id()));
  end if;
end $$;
$mig0178$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0179_private_chats_merge_by_phone.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0179', $mig0179$
-- =====================================================================
-- Conversas privadas: uma conversa por pessoa (telefone), não por identificador.
--
-- O WhatsApp identifica a mesma pessoa ora pelo telefone, ora pelo identificador interno
-- (LID). Como a conversa era única por (número conectado, identificador), as mensagens
-- enviadas pelo telefone e as recebidas pelo LID caíam em conversas diferentes e parte do
-- histórico "sumia" (ficava na outra conversa).
--
--  * private_phone_key(telefone): só os dígitos; telefone brasileiro com o 9 extra
--    (55 DDD 9 xxxx-xxxx) vira a forma sem ele, para "5551999786555" e "555199786555"
--    serem a mesma pessoa.
--  * ingest_private_message: se não há conversa com este identificador mas já existe uma do
--    mesmo número conectado e do mesmo telefone, a mensagem entra nela (em vez de abrir outra).
--  * merge_private_chats(mantém, descarta): passa mensagens, respostas na fila, reações, ações,
--    histórico do atendimento e pedidos de recuperação para a conversa mantida e apaga a outra.
--    Soma as não lidas, junta etiquetas, mantém o responsável e reabre se alguma estava aberta.
--  * merge_duplicate_private_chats(): une todas as duplicadas que já existem (mesmo número
--    conectado e mesmo telefone) e roda ao aplicar este script.
-- =====================================================================

create or replace function public.private_phone_key(p text)
returns text language sql immutable parallel safe as $$
  select case when d ~ '^55[0-9]{2}9[0-9]{8}$' then substr(d, 1, 4) || substr(d, 6) else nullif(d, '') end
    from (select regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g') as d) x
$$;
grant execute on function public.private_phone_key(text) to authenticated, service_role;

create index if not exists private_chats_phone_key_idx on public.private_chats (instance_id, public.private_phone_key(phone)) where phone is not null;

-- recebimento: reaproveita a conversa do mesmo telefone
create or replace function public.ingest_private_message(
  p_instance_id uuid, p_jid text, p_phone text, p_name text, p_wa_message_id text,
  p_from_me boolean, p_sender_name text, p_message_type text, p_body text, p_sent_at timestamptz,
  p_count_unread boolean default true
)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_company uuid;
  v_chat public.private_chats%rowtype;
  v_id uuid;
begin
  select company_id into v_company from public.whatsapp_instances where id = p_instance_id;
  if v_company is null or not coalesce((select private_chats_enabled from public.companies where id = v_company), false) then
    return jsonb_build_object('inserted', false, 'disabled', true);
  end if;

  select * into v_chat from public.private_chats where instance_id = p_instance_id and jid = p_jid;
  if not found and public.private_phone_key(p_phone) is not null then
    -- a mesma pessoa por outro identificador (telefone x LID): a mesma conversa
    select * into v_chat from public.private_chats
     where instance_id = p_instance_id and phone is not null
       and public.private_phone_key(phone) = public.private_phone_key(p_phone)
     order by (assigned_to is not null) desc, last_message_at desc nulls last, created_at
     limit 1;
  end if;
  if v_chat.id is null then
    insert into public.private_chats (instance_id, company_id, jid, phone, name)
    values (p_instance_id, v_company, p_jid, p_phone, p_name)
    on conflict (instance_id, jid) do update
      set phone = coalesce(public.private_chats.phone, excluded.phone),
          name = coalesce(excluded.name, public.private_chats.name)
    returning * into v_chat;
  else
    update public.private_chats
       set phone = coalesce(phone, p_phone), name = coalesce(p_name, name)
     where id = v_chat.id
    returning * into v_chat;
  end if;

  insert into public.private_messages (chat_id, company_id, wa_message_id, from_me, sender_name, message_type, body, sent_at)
  values (v_chat.id, v_company, p_wa_message_id, p_from_me, p_sender_name, p_message_type, p_body, p_sent_at)
  on conflict (chat_id, wa_message_id) do nothing
  returning id into v_id;
  if v_id is null then
    return jsonb_build_object('inserted', false, 'chat_id', v_chat.id);
  end if;

  update public.private_chats
     set last_message_at = greatest(coalesce(last_message_at, p_sent_at), p_sent_at),
         last_message_preview = case when last_message_at is null or p_sent_at >= last_message_at
                                     then left(coalesce(p_body, '[' || p_message_type || ']'), 140) else last_message_preview end,
         unread_count = case when p_from_me then 0 when p_count_unread then unread_count + 1 else unread_count end
   where id = v_chat.id;
  return jsonb_build_object('inserted', true, 'chat_id', v_chat.id, 'message_id', v_id);
end;
$$;
revoke all on function public.ingest_private_message(uuid, text, text, text, text, boolean, text, text, text, timestamptz, boolean) from public, anon, authenticated;
grant execute on function public.ingest_private_message(uuid, text, text, text, text, boolean, text, text, text, timestamptz, boolean) to service_role;

-- une duas conversas do mesmo número conectado (a segunda é apagada)
create or replace function public.merge_private_chats(p_keep uuid, p_drop uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare
  k public.private_chats%rowtype;
  d public.private_chats%rowtype;
  v_last record;
begin
  if p_keep = p_drop then return; end if;
  select * into k from public.private_chats where id = p_keep for update;
  select * into d from public.private_chats where id = p_drop for update;
  if k.id is null or d.id is null or k.instance_id <> d.instance_id then
    raise exception 'As conversas precisam existir e ser do mesmo número conectado.';
  end if;

  -- a mesma mensagem nas duas: fica a da conversa mantida
  delete from public.private_messages m
   where m.chat_id = d.id
     and exists (select 1 from public.private_messages x where x.chat_id = k.id and x.wa_message_id = m.wa_message_id);
  update public.private_messages set chat_id = k.id where chat_id = d.id;
  update public.private_reactions set chat_id = k.id where chat_id = d.id;
  update public.private_outgoing set chat_id = k.id where chat_id = d.id;
  update public.private_actions set chat_id = k.id where chat_id = d.id;
  if to_regclass('public.private_chat_events') is not null then
    execute 'update public.private_chat_events set chat_id = $1 where chat_id = $2' using k.id, d.id;
  end if;
  if to_regclass('public.private_history_requests') is not null then
    execute 'delete from public.private_history_requests where chat_id = $1' using d.id;
  end if;

  select sent_at, body, message_type into v_last
    from public.private_messages where chat_id = k.id and hidden_at is null order by sent_at desc limit 1;

  update public.private_chats set
      phone = coalesce(k.phone, d.phone),
      name = coalesce(k.name, d.name),
      tags = coalesce(array(select distinct t from unnest(coalesce(k.tags, '{}') || coalesce(d.tags, '{}')) t), '{}'),
      assigned_to = coalesce(k.assigned_to, d.assigned_to),
      assigned_at = case when k.assigned_to is not null then k.assigned_at else d.assigned_at end,
      unread_count = k.unread_count + d.unread_count,
      -- aberta se alguma das duas estava aberta
      closed_at = case when k.closed_at is null or d.closed_at is null then null else greatest(k.closed_at, d.closed_at) end,
      closed_by = case when k.closed_at is null or d.closed_at is null then null else coalesce(k.closed_by, d.closed_by) end,
      last_message_at = coalesce(v_last.sent_at, greatest(k.last_message_at, d.last_message_at)),
      last_message_preview = case when v_last.sent_at is null then coalesce(k.last_message_preview, d.last_message_preview)
        else left(coalesce(v_last.body, '[' || v_last.message_type || ']'), 140) end
    where id = k.id;
  delete from public.private_chats where id = d.id;
end;
$$;
revoke all on function public.merge_private_chats(uuid, uuid) from public, anon, authenticated;
grant execute on function public.merge_private_chats(uuid, uuid) to service_role;

-- une todas as duplicadas (mesmo número conectado e mesmo telefone); devolve quantas conversas foram unidas
create or replace function public.merge_duplicate_private_chats()
returns int
language plpgsql security definer set search_path = public as $$
declare
  g record;
  keep uuid;
  dup uuid;
  n int := 0;
begin
  for g in
    select instance_id, public.private_phone_key(phone) as pkey
      from public.private_chats
     where phone is not null and public.private_phone_key(phone) is not null
     group by 1, 2 having count(*) > 1
  loop
    -- mantém a que tem responsável, depois a com mais mensagens, depois a mais antiga
    select c.id into keep from public.private_chats c
     where c.instance_id = g.instance_id and public.private_phone_key(c.phone) = g.pkey
     order by (c.assigned_to is not null) desc,
              (select count(*) from public.private_messages m where m.chat_id = c.id) desc,
              c.created_at
     limit 1;
    for dup in
      select c.id from public.private_chats c
       where c.instance_id = g.instance_id and public.private_phone_key(c.phone) = g.pkey and c.id <> keep
    loop
      perform public.merge_private_chats(keep, dup);
      n := n + 1;
    end loop;
  end loop;
  return n;
end;
$$;
revoke all on function public.merge_duplicate_private_chats() from public, anon, authenticated;
grant execute on function public.merge_duplicate_private_chats() to service_role;

-- une as que já existem
select public.merge_duplicate_private_chats();
$mig0179$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0180_user_recent_activity.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0180', $mig0180$
-- =====================================================================
-- Acompanhamento: últimas atividades de um usuário.
--
-- Ao clicar no usuário na tela Acompanhamento, mostra o que ele fez no
-- sistema (a lista do Log: configurações, grupos, respostas enviadas,
-- demandas, alertas...). O Log em si continua só do administrador da
-- plataforma; esta função devolve, de um usuário, as últimas ações:
--  * administrador da plataforma: de qualquer usuário;
--  * administrador de uma empresa: só de usuários da própria empresa, e
--    nunca de quem administra a plataforma.
-- =====================================================================

create or replace function public.user_recent_activity(p_email text, p_limit int default 40)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_target public.profiles%rowtype;
begin
  if not public.is_admin() then
    raise exception 'Só administradores veem as atividades dos usuários.' using errcode = '42501';
  end if;
  select * into v_target from public.profiles where lower(email) = lower(p_email) limit 1;
  if not found then
    return '[]'::jsonb;
  end if;
  if not public.is_platform_admin() and (v_target.company_id is distinct from public.current_company_id() or coalesce(v_target.platform_admin, false)) then
    raise exception 'Usuário não encontrado.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('at', x.created_at, 'category', x.category, 'action', x.action, 'entity', x.entity, 'summary', x.summary) order by x.created_at desc)
      from (
        select l.created_at, l.category, l.action, l.entity, l.summary
          from public.activity_log l
         where (l.user_id = v_target.id or lower(l.user_email) = lower(v_target.email))
         order by l.created_at desc
         limit least(greatest(coalesce(p_limit, 40), 1), 100)
      ) x
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.user_recent_activity(text, int) from public, anon;
grant execute on function public.user_recent_activity(text, int) to authenticated;
$mig0180$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0181_platform_delete_chats.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0181', $mig0181$
-- =====================================================================
-- Excluir conversas privadas pelo sistema (só o administrador geral da
-- plataforma).
--
--  * delete_private_chat(conversa): apaga a conversa privada com mensagens,
--    reações, histórico do atendimento e pedidos de recuperação.
--  Se o contato escrever de novo, começa uma conversa nova. Os arquivos
--  guardados no armazenamento não são apagados por aqui.
-- =====================================================================

create or replace function public.delete_private_chat(p_chat uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Só quem administra a plataforma exclui conversas privadas.' using errcode = '42501';
  end if;
  delete from public.private_chats where id = p_chat and company_id = public.current_company_id();
  if not found then
    raise exception 'Conversa não encontrada.';
  end if;
end;
$$;
revoke all on function public.delete_private_chat(uuid) from public, anon;
grant execute on function public.delete_private_chat(uuid) to authenticated;
$mig0181$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0182_send_contact.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0182', $mig0182$
-- =====================================================================
-- Enviar um contato (cartão do WhatsApp) pela conversa, no grupo e no privado.
--
--  * contact_vcard(nome, telefone): o cartão (vCard) que o WhatsApp abre como
--    contato, com o link para conversar.
--  * send_group_contact / send_private_contact: entram na fila de envio
--    (message_type = 'contact'; o worker monta o cartão). Mesmas regras de
--    quem pode responder pelo sistema que as mensagens de texto.
-- =====================================================================

create or replace function public.contact_vcard(p_name text, p_phone text)
returns text language sql immutable as $$
  select 'BEGIN:VCARD' || E'\n' || 'VERSION:3.0' || E'\n' || 'N:;' || x.n || ';;;' || E'\n' || 'FN:' || x.n || E'\n' ||
         'TEL;type=CELL;type=VOICE;waid=' || x.d || ':+' || x.d || E'\n' || 'END:VCARD'
    from (select btrim(regexp_replace(replace(replace(coalesce(p_name, ''), ';', ' '), ',', ' '), '[[:space:]]+', ' ', 'g')) as n,
                 -- com "+" o número já traz o país; sem ele, DDD + número (10 ou 11 dígitos) é do Brasil
                 case when btrim(coalesce(p_phone, '')) not like '+%' and length(regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g')) in (10, 11)
                      then '55' || regexp_replace(p_phone, '[^0-9]', '', 'g')
                      else regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') end as d) x
$$;

-- nome e telefone válidos (o telefone com DDD; fora do Brasil, com o código do país)
create or replace function public.contact_card_check(p_name text, p_phone text)
returns void language plpgsql immutable as $$
declare
  d text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
begin
  if nullif(btrim(coalesce(p_name, '')), '') is null then
    raise exception 'Informe o nome do contato.';
  end if;
  if length(btrim(p_name)) > 100 then
    raise exception 'O nome do contato passa de 100 caracteres.';
  end if;
  if btrim(coalesce(p_phone, '')) not like '+%' and length(d) between 10 and 11 then
    d := '55' || d;
  end if;
  if length(d) < 12 or length(d) > 15 then
    raise exception 'Informe o telefone com DDD (e o código do país, se não for do Brasil).';
  end if;
end;
$$;

-- grupo
create or replace function public.send_group_contact(p_group_id uuid, p_name text, p_phone text, p_quoted_message_id uuid default null)
returns public.outgoing_messages
language plpgsql security definer set search_path = public as $$
declare
  v_settings public.app_settings%rowtype;
  v_group    public.groups%rowtype;
  v_name     text;
  v_row      public.outgoing_messages;
begin
  if not public.is_active_user() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  perform public.contact_card_check(p_name, p_phone);
  select * into v_group from public.groups where id = p_group_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Grupo não encontrado.';
  end if;
  select * into v_settings from public.app_settings where company_id = v_group.company_id;
  if not v_settings.reply_enabled then
    raise exception 'Responder pelo sistema está desligado. Um administrador pode ativar em Configurações › Geral.';
  end if;
  if v_settings.reply_allowed = 'admin' and not public.is_admin() then
    raise exception 'Só administradores podem responder pelo sistema.' using errcode = '42501';
  end if;
  if v_group.removed_at is not null then
    raise exception 'O número conectado não participa mais deste grupo.';
  end if;
  if not v_group.monitored then
    raise exception 'Ative o monitoramento do grupo para responder por aqui.';
  end if;
  if p_quoted_message_id is not null
     and not exists (select 1 from public.messages where id = p_quoted_message_id and group_id = p_group_id) then
    raise exception 'Mensagem citada não pertence a este grupo.';
  end if;
  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();

  insert into public.outgoing_messages
    (group_id, instance_id, body, text_to_send, quoted_message_id, sender_name, created_by, message_type, media_name)
  values
    (p_group_id, v_group.instance_id, btrim(p_name), public.contact_vcard(p_name, p_phone), p_quoted_message_id, v_name, auth.uid(),
     'contact', left(btrim(p_name), 200))
  returning * into v_row;
  return v_row;
end;
$$;
revoke all on function public.send_group_contact(uuid, text, text, uuid) from public, anon;
grant execute on function public.send_group_contact(uuid, text, text, uuid) to authenticated;

-- privado
create or replace function public.send_private_contact(p_chat_id uuid, p_name text, p_phone text)
returns public.private_outgoing
language plpgsql security definer set search_path = public as $$
declare
  v_chat public.private_chats%rowtype;
  v_row  public.private_outgoing;
begin
  if not public.can_use_private_chats() then
    raise exception 'As conversas privadas não estão liberadas para você nesta empresa.' using errcode = '42501';
  end if;
  perform public.contact_card_check(p_name, p_phone);
  select * into v_chat from public.private_chats where id = p_chat_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Conversa não encontrada.';
  end if;
  insert into public.private_outgoing (chat_id, company_id, instance_id, body, text_to_send, created_by, message_type, media_name)
  values (v_chat.id, v_chat.company_id, v_chat.instance_id, btrim(p_name), public.contact_vcard(p_name, p_phone), auth.uid(), 'contact', left(btrim(p_name), 200))
  returning * into v_row;
  return v_row;
end;
$$;
revoke all on function public.send_private_contact(uuid, text, text) from public, anon;
grant execute on function public.send_private_contact(uuid, text, text) to authenticated;
$mig0182$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0183_private_panel.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0183', $mig0183$
-- =====================================================================
-- Painel de conversas privadas (semelhante ao Painel de grupos).
--
-- private_panel(): uma linha por conversa privada em aberto que o usuário vê
-- (security invoker: as regras de quem vê qual conversa seguem as da lista
-- de conversas privadas), com o que o painel precisa:
--   * aguardando: mensagens do cliente depois da última resposta da equipe
--     (quantas e desde quando);
--   * hoje: mensagens recebidas e respostas no dia (fuso da empresa);
--   * situação: late (esperando além do tempo de resposta padrão da empresa),
--     waiting (esperando), answered (houve conversa hoje e nada espera),
--     neutral (sem mensagens hoje).
-- O tempo de resposta usa o padrão da empresa (app_settings.default_sla_minutes),
-- em tempo corrido.
-- =====================================================================

create or replace function public.private_panel()
returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare
  v_sla int;
  v_tz text;
  v_today timestamptz;
begin
  select coalesce(default_sla_minutes, 30), coalesce(nullif(timezone, ''), 'America/Sao_Paulo') into v_sla, v_tz
    from public.app_settings where company_id = public.current_company_id();
  v_sla := coalesce(v_sla, 30);
  v_tz := coalesce(v_tz, 'America/Sao_Paulo');
  v_today := date_trunc('day', now() at time zone v_tz) at time zone v_tz;

  return coalesce((
    select jsonb_agg(row order by
             case row->>'status' when 'late' then 0 when 'waiting' then 1 when 'answered' then 2 else 3 end,
             coalesce(row->>'waiting_since', row->>'last_message_at') nulls last)
      from (
        select jsonb_build_object(
          'id', c.id, 'name', c.name, 'phone', c.phone, 'instance_id', c.instance_id, 'assigned_to', c.assigned_to,
          'tags', c.tags, 'unread_count', c.unread_count, 'last_message_at', c.last_message_at,
          'last_message_preview', c.last_message_preview,
          'waiting_since', w.since, 'waiting_count', w.n,
          'received_today', t.received, 'sent_today', t.sent,
          'sla_seconds', v_sla * 60,
          'status', case
            when w.since is not null and extract(epoch from (now() - w.since)) > v_sla * 60 then 'late'
            when w.since is not null then 'waiting'
            when t.received + t.sent > 0 then 'answered'
            else 'neutral' end
        ) as row
        from public.private_chats c
        left join lateral (
          -- mensagens do cliente depois da última resposta da equipe
          select min(m.sent_at) as since, count(*)::int as n
            from public.private_messages m
           where m.chat_id = c.id and not m.from_me and m.deleted_at is null and m.hidden_at is null
             and m.sent_at > coalesce((select max(x.sent_at) from public.private_messages x where x.chat_id = c.id and x.from_me), '-infinity'::timestamptz)
        ) w on true
        left join lateral (
          select count(*) filter (where not m.from_me)::int as received, count(*) filter (where m.from_me)::int as sent
            from public.private_messages m
           where m.chat_id = c.id and m.sent_at >= v_today and m.deleted_at is null and m.hidden_at is null
        ) t on true
       where c.closed_at is null
         and c.company_id = public.current_company_id()
      ) q
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.private_panel() from public, anon;
grant execute on function public.private_panel() to authenticated;
$mig0183$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0184_private_panel_today_only.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0184', $mig0184$
-- =====================================================================
-- Painel de conversas privadas: só o que chegou HOJE conta como pendente.
--
-- Mensagens do cliente de dias anteriores, sem resposta, deixam de colorir o
-- cartão de amarelo/vermelho: a situação passa a considerar só as mensagens do
-- dia (fuso da empresa). A conversa continua na lista (neutra, "N dias sem
-- mensagens" ou verde se houve conversa hoje).
-- =====================================================================

create or replace function public.private_panel()
returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare
  v_sla int;
  v_tz text;
  v_today timestamptz;
begin
  select coalesce(default_sla_minutes, 30), coalesce(nullif(timezone, ''), 'America/Sao_Paulo') into v_sla, v_tz
    from public.app_settings where company_id = public.current_company_id();
  v_sla := coalesce(v_sla, 30);
  v_tz := coalesce(v_tz, 'America/Sao_Paulo');
  v_today := date_trunc('day', now() at time zone v_tz) at time zone v_tz;

  return coalesce((
    select jsonb_agg(row order by
             case row->>'status' when 'late' then 0 when 'waiting' then 1 when 'answered' then 2 else 3 end,
             coalesce(row->>'waiting_since', row->>'last_message_at') nulls last)
      from (
        select jsonb_build_object(
          'id', c.id, 'name', c.name, 'phone', c.phone, 'instance_id', c.instance_id, 'assigned_to', c.assigned_to,
          'tags', c.tags, 'unread_count', c.unread_count, 'last_message_at', c.last_message_at,
          'last_message_preview', c.last_message_preview,
          'waiting_since', w.since, 'waiting_count', w.n,
          'received_today', t.received, 'sent_today', t.sent,
          'sla_seconds', v_sla * 60,
          'status', case
            when w.since is not null and extract(epoch from (now() - w.since)) > v_sla * 60 then 'late'
            when w.since is not null then 'waiting'
            when t.received + t.sent > 0 then 'answered'
            else 'neutral' end
        ) as row
        from public.private_chats c
        left join lateral (
          -- mensagens do cliente DE HOJE depois da última resposta da equipe (o que ficou de dias anteriores não conta como
          -- pendente no painel: desconsidera mensagens anteriores ao dia)
          select min(m.sent_at) as since, count(*)::int as n
            from public.private_messages m
           where m.chat_id = c.id and not m.from_me and m.deleted_at is null and m.hidden_at is null
             and m.sent_at >= v_today
             and m.sent_at > coalesce((select max(x.sent_at) from public.private_messages x where x.chat_id = c.id and x.from_me), '-infinity'::timestamptz)
        ) w on true
        left join lateral (
          select count(*) filter (where not m.from_me)::int as received, count(*) filter (where m.from_me)::int as sent
            from public.private_messages m
           where m.chat_id = c.id and m.sent_at >= v_today and m.deleted_at is null and m.hidden_at is null
        ) t on true
       where c.closed_at is null
         and c.company_id = public.current_company_id()
      ) q
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.private_panel() from public, anon;
grant execute on function public.private_panel() to authenticated;
$mig0184$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0185_private_opens_pending.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0185', $mig0185$
-- =====================================================================
-- Conversas privadas: mensagem do cliente que não pede resposta não conta como pendente.
--
-- private_messages.opens_pending: false para o que não pede resposta da equipe
-- ("bom dia", "ok", "obrigado", 👍, "vou verificar", informes). O worker grava
-- ao receber a mensagem e revisa as de hoje ao iniciar. O Painel de privadas
-- (private_panel) só conta como pendentes as mensagens de hoje com opens_pending.
-- =====================================================================

alter table public.private_messages add column if not exists opens_pending boolean not null default true;

create or replace function public.private_panel()
returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare
  v_sla int;
  v_tz text;
  v_today timestamptz;
begin
  select coalesce(default_sla_minutes, 30), coalesce(nullif(timezone, ''), 'America/Sao_Paulo') into v_sla, v_tz
    from public.app_settings where company_id = public.current_company_id();
  v_sla := coalesce(v_sla, 30);
  v_tz := coalesce(v_tz, 'America/Sao_Paulo');
  v_today := date_trunc('day', now() at time zone v_tz) at time zone v_tz;

  return coalesce((
    select jsonb_agg(row order by
             case row->>'status' when 'late' then 0 when 'waiting' then 1 when 'answered' then 2 else 3 end,
             coalesce(row->>'waiting_since', row->>'last_message_at') nulls last)
      from (
        select jsonb_build_object(
          'id', c.id, 'name', c.name, 'phone', c.phone, 'instance_id', c.instance_id, 'assigned_to', c.assigned_to,
          'tags', c.tags, 'unread_count', c.unread_count, 'last_message_at', c.last_message_at,
          'last_message_preview', c.last_message_preview,
          'waiting_since', w.since, 'waiting_count', w.n,
          'received_today', t.received, 'sent_today', t.sent,
          'sla_seconds', v_sla * 60,
          'status', case
            when w.since is not null and extract(epoch from (now() - w.since)) > v_sla * 60 then 'late'
            when w.since is not null then 'waiting'
            when t.received + t.sent > 0 then 'answered'
            else 'neutral' end
        ) as row
        from public.private_chats c
        left join lateral (
          -- mensagens do cliente DE HOJE depois da última resposta da equipe (o que ficou de dias anteriores não conta como
          -- pendente no painel: desconsidera mensagens anteriores ao dia) e, das de hoje, as que não pedem
          -- resposta (agradecimento, "bom dia", "vou verificar"; opens_pending, 0185)
          select min(m.sent_at) as since, count(*)::int as n
            from public.private_messages m
           where m.chat_id = c.id and not m.from_me and m.deleted_at is null and m.hidden_at is null
             and m.sent_at >= v_today and m.opens_pending
             and m.sent_at > coalesce((select max(x.sent_at) from public.private_messages x where x.chat_id = c.id and x.from_me), '-infinity'::timestamptz)
        ) w on true
        left join lateral (
          select count(*) filter (where not m.from_me)::int as received, count(*) filter (where m.from_me)::int as sent
            from public.private_messages m
           where m.chat_id = c.id and m.sent_at >= v_today and m.deleted_at is null and m.hidden_at is null
        ) t on true
       where c.closed_at is null
         and c.company_id = public.current_company_id()
      ) q
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.private_panel() from public, anon;
grant execute on function public.private_panel() to authenticated;
$mig0185$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0186_transfer_keeps_history.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0186', $mig0186$
-- =====================================================================
-- Transferir a conversa privada para alguém de outro setor: mantém o histórico e vira uma conversa só.
--
-- Antes, a conversa ficava no número do setor de origem e quem recebia (de outro setor) atendia por esse número, enquanto
-- o mesmo contato podia ter outra conversa no número do setor dele. Agora, ao transferir para um usuário de outro setor
-- (que tem número conectado próprio), a conversa passa para o número desse setor com todo o histórico; se o contato já
-- tinha conversa nesse número, as duas são unidas em uma só (merge_private_chats, 0179). O evento "transferiu" registra
-- o motivo e a mudança de número. Administradores e quem não tem setor continuam recebendo no mesmo número.
-- =====================================================================

-- une duas conversas do mesmo contato; com p_cross, de números conectados diferentes (transferência para outro setor)
drop function if exists public.merge_private_chats(uuid, uuid);
create or replace function public.merge_private_chats(p_keep uuid, p_drop uuid, p_cross boolean default false)
returns void
language plpgsql security definer set search_path = public as $$
declare
  k public.private_chats%rowtype;
  d public.private_chats%rowtype;
  v_last record;
begin
  if p_keep = p_drop then return; end if;
  select * into k from public.private_chats where id = p_keep for update;
  select * into d from public.private_chats where id = p_drop for update;
  if k.id is null or d.id is null or (k.instance_id <> d.instance_id and not p_cross) then
    raise exception 'As conversas precisam existir e ser do mesmo número conectado.';
  end if;

  -- a mesma mensagem nas duas: fica a da conversa mantida
  delete from public.private_messages m
   where m.chat_id = d.id
     and exists (select 1 from public.private_messages x where x.chat_id = k.id and x.wa_message_id = m.wa_message_id);
  update public.private_messages set chat_id = k.id where chat_id = d.id;
  update public.private_reactions set chat_id = k.id where chat_id = d.id;
  update public.private_outgoing set chat_id = k.id where chat_id = d.id;
  update public.private_actions set chat_id = k.id where chat_id = d.id;
  if to_regclass('public.private_chat_events') is not null then
    execute 'update public.private_chat_events set chat_id = $1 where chat_id = $2' using k.id, d.id;
  end if;
  if to_regclass('public.private_history_requests') is not null then
    execute 'delete from public.private_history_requests where chat_id = $1' using d.id;
  end if;

  select sent_at, body, message_type into v_last
    from public.private_messages where chat_id = k.id and hidden_at is null order by sent_at desc limit 1;

  update public.private_chats set
      phone = coalesce(k.phone, d.phone),
      name = coalesce(k.name, d.name),
      tags = coalesce(array(select distinct t from unnest(coalesce(k.tags, '{}') || coalesce(d.tags, '{}')) t), '{}'),
      assigned_to = coalesce(k.assigned_to, d.assigned_to),
      assigned_at = case when k.assigned_to is not null then k.assigned_at else d.assigned_at end,
      unread_count = k.unread_count + d.unread_count,
      -- aberta se alguma das duas estava aberta
      closed_at = case when k.closed_at is null or d.closed_at is null then null else greatest(k.closed_at, d.closed_at) end,
      closed_by = case when k.closed_at is null or d.closed_at is null then null else coalesce(k.closed_by, d.closed_by) end,
      last_message_at = coalesce(v_last.sent_at, greatest(k.last_message_at, d.last_message_at)),
      last_message_preview = case when v_last.sent_at is null then coalesce(k.last_message_preview, d.last_message_preview)
        else left(coalesce(v_last.body, '[' || v_last.message_type || ']'), 140) end
    where id = k.id;
  delete from public.private_chats where id = d.id;
end;
$$;
revoke all on function public.merge_private_chats(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.merge_private_chats(uuid, uuid, boolean) to service_role;

create or replace function public.assign_private_chat(p_chat uuid, p_user uuid, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  c public.private_chats%rowtype;
  v_me uuid := auth.uid();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_chat uuid := p_chat;
  v_cur_sector uuid;
  v_target uuid;
  v_target_name text;
  v_existing uuid;
begin
  if not public.private_chat_visible(p_chat) then
    raise exception 'Conversa não encontrada.';
  end if;
  select * into c from public.private_chats where id = p_chat;
  -- devolver para "Aguardando" é o "Liberar", dos administradores
  if p_user is null then
    if c.assigned_to is null and c.closed_at is null then
      return;
    end if;
    perform public.release_private_chat(p_chat, v_note);
    return;
  end if;
  -- sem responsável: qualquer um assume (ou passa para alguém); com responsável: ele ou um administrador
  if c.assigned_to is not null and c.assigned_to <> v_me and not public.private_sees_all() then
    raise exception 'Só o responsável ou um administrador muda o responsável desta conversa.' using errcode = '42501';
  end if;
  if not exists (
       select 1 from public.profiles p
        where p.id = p_user and p.company_id = c.company_id and p.active
          and (p.platform_admin or p.role in ('admin', 'agent'))) then
    raise exception 'Escolha um administrador ou atendente ativo da empresa.';
  end if;
  if p_user is not distinct from c.assigned_to and c.closed_at is null then
    return;
  end if;
  -- Quem recebe é de outro setor (a conversa está no número de um setor do qual ele não faz parte) e o setor dele tem
  -- número próprio: a conversa passa para esse número, com todo o histórico. Se o contato já tinha conversa nesse número,
  -- as duas viram uma só (mensagens das duas em ordem). Administradores e quem não tem setor não mudam o número.
  select i.sector_id into v_cur_sector from public.whatsapp_instances i where i.id = c.instance_id;
  if v_cur_sector is not null
     and not exists (select 1 from public.sector_members m where m.user_id = p_user and m.sector_id = v_cur_sector)
     and not exists (select 1 from public.profiles p where p.id = p_user and (p.platform_admin or p.role = 'admin')) then
    select i.id, i.name into v_target, v_target_name
      from public.whatsapp_instances i
      join public.sector_members m on m.sector_id = i.sector_id and m.user_id = p_user
     where i.company_id = c.company_id and i.id <> c.instance_id
     order by (i.status = 'connected') desc, i.created_at
     limit 1;
    if v_target is not null then
      select x.id into v_existing from public.private_chats x
       where x.instance_id = v_target and x.id <> c.id
         and (x.jid = c.jid or (x.phone is not null and c.phone is not null and public.private_phone_key(x.phone) = public.private_phone_key(c.phone)))
       limit 1;
      if v_existing is not null then
        perform public.merge_private_chats(v_existing, c.id, true);
        v_chat := v_existing;
      else
        update public.private_chats set instance_id = v_target where id = c.id;
      end if;
      -- respostas na fila saem pelo número novo
      update public.private_outgoing set instance_id = v_target where chat_id = v_chat and status = 'pending';
      v_note := coalesce(v_note || E'\n', '') || 'A conversa passou para o número ' || coalesce(v_target_name, 'do setor') || ', com o histórico.';
    end if;
  end if;
  -- transferir uma conversa finalizada reabre o atendimento com quem recebeu
  update public.private_chats
     set assigned_to = p_user, assigned_at = now(), closed_at = null, closed_by = null
   where id = v_chat;
  if c.assigned_to is null and p_user = v_me then
    perform public.log_private_chat_event(v_chat, 'assigned', null, p_user, v_note);
  else
    perform public.log_private_chat_event(v_chat, 'transferred', c.assigned_to, p_user, v_note);
  end if;
  -- quem recebeu a conversa de outra pessoa é avisado
  if p_user <> v_me then
    perform public.queue_push(
      c.company_id, 'private', 'users',
      '💬 Conversa transferida para você',
      coalesce(nullif(btrim(c.name), ''), c.phone, 'Conversa privada') || ' · por ' || public.user_display_name(v_me)
        || coalesce(E'\n' || left(v_note, 160), ''),
      '/private?c=' || v_chat, null, array[p_user], 'private:' || v_chat, null);
  end if;
end;
$$;
revoke all on function public.assign_private_chat(uuid, uuid, text) from public, anon;
grant execute on function public.assign_private_chat(uuid, uuid, text) to authenticated;
$mig0186$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0187_pending_ignore_before.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0187', $mig0187$
-- =====================================================================
-- Ignorar mensagens antigas nas pendências.
--
--  * app_settings.pending_ignore_before: mensagens recebidas ANTES desta data/hora
--    não contam como pendentes (aguardando resposta, Pendente empresa/cliente).
--    Vazio = tudo conta, como antes.
--  * apply_pending_cutoff(empresa): marca as mensagens anteriores à data como
--    "não pede resposta" (grupos e conversas privadas) e recalcula os grupos que
--    estavam pendentes por elas, sem descartar as pendências novas.
--  * set_pending_ignore_before(data): administradores definem a data
--    (início do dia, fuso da empresa) em Configurações › Pendências da conversa.
--  * Esta migração define 17/11/2026 para as empresas que ainda não tinham data
--    e aplica o corte uma vez.
-- =====================================================================

alter table public.app_settings add column if not exists pending_ignore_before timestamptz;

create or replace function public.apply_pending_cutoff(p_company uuid)
returns int
language plpgsql security definer set search_path = public as $$
declare
  v_cut timestamptz;
  v_n int;
  v_g record;
begin
  select pending_ignore_before into v_cut from public.app_settings where company_id = p_company;
  if v_cut is null then
    return 0;
  end if;
  update public.messages m set opens_pending = false
    from public.groups g
   where g.id = m.group_id and g.company_id = p_company and not m.from_team and m.opens_pending and m.sent_at < v_cut;
  get diagnostics v_n = row_count;
  if to_regclass('public.private_messages') is not null then
    execute 'update public.private_messages set opens_pending = false where company_id = $1 and not from_me and opens_pending and sent_at < $2'
      using p_company, v_cut;
  end if;
  -- grupos que estavam aguardando por mensagens anteriores ao corte: recalcula (sem data de corte de 24 h do histórico)
  for v_g in select id from public.groups where company_id = p_company and pending_since is not null and pending_since < v_cut loop
    perform public.rebuild_group_state(v_g.id, timestamptz 'epoch');
  end loop;
  -- a pendência da conversa (Pendente empresa/cliente) é refeita pelo worker
  update public.groups set followup_updated_at = null where company_id = p_company and followup_status is not null;
  return v_n;
end;
$$;
revoke all on function public.apply_pending_cutoff(uuid) from public, anon, authenticated;
grant execute on function public.apply_pending_cutoff(uuid) to service_role;

create or replace function public.set_pending_ignore_before(p_date date)
returns int
language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_tz text;
begin
  if not public.is_admin() then
    raise exception 'Só administradores mudam esta configuração.' using errcode = '42501';
  end if;
  select coalesce(nullif(timezone, ''), 'America/Sao_Paulo') into v_tz from public.app_settings where company_id = v_company;
  update public.app_settings
     set pending_ignore_before = case when p_date is null then null else (p_date::timestamp at time zone coalesce(v_tz, 'America/Sao_Paulo')) end,
         updated_at = now()
   where company_id = v_company;
  return public.apply_pending_cutoff(v_company);
end;
$$;
revoke all on function public.set_pending_ignore_before(date) from public, anon;
grant execute on function public.set_pending_ignore_before(date) to authenticated;

-- 17/11/2026 para quem ainda não tinha data, e aplica o corte
update public.app_settings
   set pending_ignore_before = (timestamp '2026-11-17 00:00:00' at time zone coalesce(nullif(timezone, ''), 'America/Sao_Paulo'))
 where pending_ignore_before is null;
select public.apply_pending_cutoff(company_id) from public.app_settings where pending_ignore_before is not null;
$mig0187$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0188_private_panel_order.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0188', $mig0188$
-- =====================================================================
-- Painel de conversas privadas: do último cliente que escreveu para o primeiro.
--
-- private_panel() passa a devolver last_client_message_at (a mensagem mais recente do
-- cliente) e a ordenar por ela, da mais recente para a mais antiga; conversas sem
-- mensagem do cliente ficam no fim. A tela também ordena assim.
-- =====================================================================

create or replace function public.private_panel()
returns jsonb
language plpgsql stable security invoker set search_path = public as $$
declare
  v_sla int;
  v_tz text;
  v_today timestamptz;
begin
  select coalesce(default_sla_minutes, 30), coalesce(nullif(timezone, ''), 'America/Sao_Paulo') into v_sla, v_tz
    from public.app_settings where company_id = public.current_company_id();
  v_sla := coalesce(v_sla, 30);
  v_tz := coalesce(v_tz, 'America/Sao_Paulo');
  v_today := date_trunc('day', now() at time zone v_tz) at time zone v_tz;

  return coalesce((
    select jsonb_agg(row order by
             -- quem escreveu por último primeiro (a mensagem mais recente do cliente); sem mensagem do cliente, no fim
             row->>'last_client_message_at' desc nulls last, row->>'last_message_at' desc nulls last)
      from (
        select jsonb_build_object(
          'id', c.id, 'name', c.name, 'phone', c.phone, 'instance_id', c.instance_id, 'assigned_to', c.assigned_to,
          'tags', c.tags, 'unread_count', c.unread_count, 'last_message_at', c.last_message_at,
          'last_message_preview', c.last_message_preview,
          'last_client_message_at', lc.at,
          'waiting_since', w.since, 'waiting_count', w.n,
          'received_today', t.received, 'sent_today', t.sent,
          'sla_seconds', v_sla * 60,
          'status', case
            when w.since is not null and extract(epoch from (now() - w.since)) > v_sla * 60 then 'late'
            when w.since is not null then 'waiting'
            when t.received + t.sent > 0 then 'answered'
            else 'neutral' end
        ) as row
        from public.private_chats c
        left join lateral (
          select max(m.sent_at) as at
            from public.private_messages m
           where m.chat_id = c.id and not m.from_me and m.deleted_at is null and m.hidden_at is null
        ) lc on true
        left join lateral (
          -- mensagens do cliente DE HOJE depois da última resposta da equipe (o que ficou de dias anteriores não conta como
          -- pendente no painel: desconsidera mensagens anteriores ao dia) e, das de hoje, as que não pedem
          -- resposta (agradecimento, "bom dia", "vou verificar"; opens_pending, 0185)
          select min(m.sent_at) as since, count(*)::int as n
            from public.private_messages m
           where m.chat_id = c.id and not m.from_me and m.deleted_at is null and m.hidden_at is null
             and m.sent_at >= v_today and m.opens_pending
             and m.sent_at > coalesce((select max(x.sent_at) from public.private_messages x where x.chat_id = c.id and x.from_me), '-infinity'::timestamptz)
        ) w on true
        left join lateral (
          select count(*) filter (where not m.from_me)::int as received, count(*) filter (where m.from_me)::int as sent
            from public.private_messages m
           where m.chat_id = c.id and m.sent_at >= v_today and m.deleted_at is null and m.hidden_at is null
        ) t on true
       where c.closed_at is null
         and c.company_id = public.current_company_id()
      ) q
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.private_panel() from public, anon;
grant execute on function public.private_panel() to authenticated;
$mig0188$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0189_platform_notification_status.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0189', $mig0189$
-- =====================================================================
-- Situação das notificações dos usuários (só administrador geral).
--
-- Uma linha por usuário ativo de todas as empresas: se ele desligou os
-- avisos (profiles.alerts_off), quais tipos de push ele escolheu
-- (push_prefs), quantos aparelhos têm push ativo e se estão entregando
-- (último envio com sucesso / falhas) e quando abriu o sistema pela
-- última vez. A tela "Notificações" usa isto.
-- =====================================================================

create or replace function public.platform_notification_status()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then
    raise exception 'Só o administrador geral vê a situação das notificações.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', p.id, 'name', coalesce(nullif(btrim(p.full_name), ''), p.email), 'email', p.email, 'role', p.role,
             'company_id', p.company_id, 'company_name', c.name,
             'alerts_off', coalesce(p.alerts_off, false), 'push_prefs', coalesce(p.push_prefs, '{}'::jsonb),
             'last_seen_at', p.last_seen_at,
             'devices', coalesce(s.devices, 0), 'devices_ok', coalesce(s.devices_ok, 0),
             'last_push_ok_at', s.last_ok, 'max_failures', coalesce(s.max_failures, 0)
           ) order by c.name nulls last, lower(coalesce(nullif(btrim(p.full_name), ''), p.email)))
      from public.profiles p
      left join public.companies c on c.id = p.company_id
      left join lateral (
        select count(*)::int as devices,
               count(*) filter (where ps.failures < 3)::int as devices_ok,
               max(ps.last_ok_at) as last_ok,
               max(ps.failures) as max_failures
          from public.push_subscriptions ps where ps.user_id = p.id
      ) s on true
     where p.active
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.platform_notification_status() from public, anon;
grant execute on function public.platform_notification_status() to authenticated;
$mig0189$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0190_private_contact_not_signed.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0190', $mig0190$
-- =====================================================================
-- Contato enviado pela conversa privada chegava vazio no WhatsApp do cliente.
--
-- O gatilho de assinatura (0116) trocava text_to_send por "*Nome:*" + o texto
-- para todo tipo de mensagem, menos áudio. No contato (0182), text_to_send é o
-- cartão (vCard) pronto; sobrescrito, o cartão saía sem o telefone e o cliente
-- não conseguia usar o contato. Agora o contato também fica de fora da assinatura.
-- (O grupo não tem esse gatilho.)
-- =====================================================================

create or replace function public.private_outgoing_sign()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not coalesce(new.forwarded, false) and coalesce(new.message_type, 'text') not in ('audio', 'contact') then
    new.text_to_send := public.private_sign_text(new.company_id, new.created_by, new.body);
  end if;
  return new;
end;
$$;
$mig0190$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0191_private_history_recovery_all.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0191', $mig0191$
-- =====================================================================
-- Recuperar mensagens antigas de TODAS as conversas privadas de uma vez, só para o
-- administrador geral da plataforma (recurso experimental, como o dos grupos, 0161).
--
--  * private_history_requests.batch_id: liga os pedidos feitos juntos.
--  * request_private_history_recovery_all: um pedido por conversa da empresa (as em aberto,
--    ou todas); conversas que já têm pedido aberto ficam de fora (contadas em skipped). O
--    worker faz um de cada vez, da conversa mais recente para a mais antiga.
--  * private_history_recovery_batch_status / cancel_private_history_recovery_batch: andamento
--    do lote mais recente e cancelamento do que ainda não terminou (mesmo formato dos grupos).
-- =====================================================================

alter table public.private_history_requests add column if not exists batch_id uuid;
create index if not exists private_history_requests_batch_idx on public.private_history_requests (company_id, batch_id) where batch_id is not null;

create or replace function public.request_private_history_recovery_all(p_days int, p_only_open boolean default true)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_batch    uuid := gen_random_uuid();
  v_created  int;
  v_eligible int;
begin
  if not public.is_platform_admin() then
    raise exception 'Só quem administra a plataforma recupera as mensagens de todas as conversas.' using errcode = '42501';
  end if;
  if p_days is null or p_days < 1 or p_days > 30 then
    raise exception 'Escolha um período de 1 a 30 dias.';
  end if;
  select count(*) into v_eligible from public.private_chats c
   where c.company_id = public.current_company_id()
     and (not coalesce(p_only_open, true) or c.closed_at is null);
  insert into public.private_history_requests (company_id, chat_id, days, since, batch_id)
  select c.company_id, c.id, p_days, now() - make_interval(days => p_days), v_batch
    from public.private_chats c
   where c.company_id = public.current_company_id()
     and (not coalesce(p_only_open, true) or c.closed_at is null)
     and not exists (select 1 from public.private_history_requests h where h.chat_id = c.id and h.status in ('pending', 'running'))
   order by c.last_message_at desc nulls last;
  get diagnostics v_created = row_count;
  return jsonb_build_object('batch_id', v_batch, 'created', v_created, 'skipped', v_eligible - v_created);
end;
$$;
revoke all on function public.request_private_history_recovery_all(int, boolean) from public, anon;
grant execute on function public.request_private_history_recovery_all(int, boolean) to authenticated;

-- andamento do lote mais recente da empresa (null = nunca houve); mesmo formato do dos grupos
create or replace function public.private_history_recovery_batch_status()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_batch uuid;
  v_out   jsonb;
begin
  if not public.is_platform_admin() then
    raise exception 'Só quem administra a plataforma vê o andamento da recuperação em todas as conversas.' using errcode = '42501';
  end if;
  select batch_id into v_batch from public.private_history_requests
   where company_id = public.current_company_id() and batch_id is not null
   order by created_at desc limit 1;
  if v_batch is null then
    return null;
  end if;
  select jsonb_build_object(
    'batch_id', v_batch,
    'days', max(days),
    'created_at', min(created_at),
    'total', count(*),
    'pending', count(*) filter (where status = 'pending'),
    'running', count(*) filter (where status = 'running'),
    'done', count(*) filter (where status = 'done'),
    'failed', count(*) filter (where status = 'failed'),
    'cancelled', count(*) filter (where status = 'cancelled'),
    'added', coalesce(sum(messages_added), 0),
    'found', coalesce(sum(messages_found), 0),
    'groups_with_news', count(*) filter (where messages_added > 0),
    'failed_notes', (
      select coalesce(jsonb_agg(jsonb_build_object('note', n.note, 'n', n.c) order by n.c desc), '[]'::jsonb)
      from (select note, count(*) c from public.private_history_requests
             where batch_id = v_batch and status = 'failed' group by note order by count(*) desc limit 5) n)
  ) into v_out
  from public.private_history_requests where batch_id = v_batch;
  return v_out;
end;
$$;
revoke all on function public.private_history_recovery_batch_status() from public, anon;
grant execute on function public.private_history_recovery_batch_status() to authenticated;

create or replace function public.cancel_private_history_recovery_batch(p_batch uuid)
returns int
language plpgsql security definer set search_path = public as $$
declare
  v_n int;
begin
  if not public.is_platform_admin() then
    raise exception 'Só quem administra a plataforma cancela a recuperação em todas as conversas.' using errcode = '42501';
  end if;
  update public.private_history_requests
     set status = 'cancelled', finished_at = now(), updated_at = now(), note = coalesce(note, 'Cancelado por um administrador.')
   where batch_id = p_batch and company_id = public.current_company_id() and status in ('pending', 'running');
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.cancel_private_history_recovery_batch(uuid) from public, anon;
grant execute on function public.cancel_private_history_recovery_batch(uuid) to authenticated;
$mig0191$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0192_user_screen_access.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0192', $mig0192$
-- =====================================================================
-- Acesso às telas por usuário (Configurações › Pessoas).
--
-- O padrão de cada pessoa vem do perfil e dos menus da empresa (0031). O administrador pode liberar ou
-- bloquear telas só para uma pessoa: profiles.screen_access guarda só o que difere do padrão, por exemplo
-- {"/alerts": false, "/reports": true}. Nulo = vale o padrão. Quem altera é o administrador da empresa
-- (a política profiles_admin_update, 0030, já cobre a coluna nova).
-- =====================================================================

alter table public.profiles
  add column if not exists screen_access jsonb;

notify pgrst, 'reload schema';
$mig0192$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0193_monitor_for_granted_users.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0193', $mig0193$
-- =====================================================================
-- Acompanhamento liberado, pelo administrador, para quem não é administrador (Configurações › Pessoas).
--
--  * has_screen_access(href): a pessoa logada recebeu esta tela? (profiles.screen_access, 0192)
--  * platform_monitor(): além dos administradores, abre para quem recebeu a tela Acompanhamento. Quem não é administrador vê
--    só a PRÓPRIA empresa (e sem os usuários da plataforma), como o administrador da empresa. O histórico de atividades de cada
--    pessoa (user_recent_activity, 0180) continua só para administradores.
-- =====================================================================

create or replace function public.has_screen_access(p_href text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select p.screen_access -> p_href = 'true'::jsonb from public.profiles p where p.id = auth.uid() and p.active), false)
$$;
revoke all on function public.has_screen_access(text) from public, anon;
grant execute on function public.has_screen_access(text) to authenticated;

create or replace function public.platform_monitor()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_today timestamptz := date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
begin
  -- administrador da plataforma: todas as empresas; administrador de uma empresa: só a dele (e sem os usuários da plataforma)
  if not (public.is_admin() or public.has_screen_access('/acompanhamento')) then
    raise exception 'Somente administradores, ou quem recebeu a tela, veem o acompanhamento.' using errcode = '42501';
  end if;
  return coalesce((
    with u as (
      select p.id, p.company_id, coalesce(nullif(btrim(p.full_name), ''), p.email) as name, p.email, p.role,
             p.platform_admin,
             -- último acesso: o painel aberto (last_seen_at) ou o último login
             greatest(p.last_seen_at, a.last_sign_in_at) as last_access,
             p.last_seen_at >= now() - interval '3 minutes' as online
        from public.profiles p
        left join auth.users a on a.id = p.id
       where p.active and p.company_id is not null
         and (public.is_platform_admin() or (p.company_id = public.current_company_id() and not p.platform_admin))
    ),
    msgs as (
      select g.company_id,
             count(*) filter (where m.sent_at >= v_today) as today,
             count(*) as d7
        from public.messages m join public.groups g on g.id = m.group_id
       where m.sent_at >= now() - interval '7 days'
       group by g.company_id
    ),
    pmsgs as (
      select company_id, count(*) filter (where sent_at >= v_today) as today, count(*) as d7
        from public.private_messages where sent_at >= now() - interval '7 days'
       group by company_id
    )
    select jsonb_agg(jsonb_build_object(
      'id', c.id, 'name', c.name, 'active', c.active, 'created_at', c.created_at,
      'users', (select count(*) from u where u.company_id = c.id),
      'online', (select count(*) from u where u.company_id = c.id and u.online),
      'today', (select count(*) from u where u.company_id = c.id and u.last_access >= v_today),
      'week', (select count(*) from u where u.company_id = c.id and u.last_access >= now() - interval '7 days'),
      'idle_7d', (select count(*) from u where u.company_id = c.id and u.last_access < now() - interval '7 days'),
      'never', (select count(*) from u where u.company_id = c.id and u.last_access is null),
      'last_access', (select max(u.last_access) from u where u.company_id = c.id),
      'numbers', (select count(*) from public.whatsapp_instances w where w.company_id = c.id),
      'numbers_connected', (select count(*) from public.whatsapp_instances w where w.company_id = c.id and w.status = 'connected'),
      'numbers_list', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(nullif(w.push_name, ''), w.name), 'phone', w.phone,
                                                                    'status', w.status, 'last_seen_at', w.last_seen_at) order by w.name)
                                  from public.whatsapp_instances w where w.company_id = c.id), '[]'::jsonb),
      'groups', (select count(*) from public.groups g where g.company_id = c.id and g.monitored and g.removed_at is null),
      'groups_waiting', (select count(*) from public.groups g where g.company_id = c.id and g.monitored and g.removed_at is null and g.pending_since is not null),
      'messages_today', coalesce((select today from msgs where msgs.company_id = c.id), 0),
      'messages_7d', coalesce((select d7 from msgs where msgs.company_id = c.id), 0),
      'private_today', coalesce((select today from pmsgs where pmsgs.company_id = c.id), 0),
      'private_7d', coalesce((select d7 from pmsgs where pmsgs.company_id = c.id), 0),
      'private_waiting', (select count(*) from public.private_chats pc where pc.company_id = c.id and pc.assigned_to is null and pc.closed_at is null and pc.last_message_at is not null),
      'alerts_open', (select count(*) from public.alerts al where al.company_id = c.id and al.status <> 'resolved'),
      'demands_open', (select count(*) from public.demands d where d.company_id = c.id and d.status in ('aberta', 'em_andamento')),
      'demands_overdue', (select count(*) from public.demands d where d.company_id = c.id and d.status in ('aberta', 'em_andamento') and d.promised_at < now()),
      'last_activity', (select max(l.created_at) from public.activity_log l where l.company_id = c.id),
      'people', coalesce((select jsonb_agg(jsonb_build_object('name', u.name, 'email', u.email, 'role', u.role,
                                                              'platform_admin', u.platform_admin,
                                                              'last_access', u.last_access, 'online', coalesce(u.online, false))
                                           order by coalesce(u.online, false) desc, u.last_access desc nulls last, u.name)
                            from u where u.company_id = c.id), '[]'::jsonb)
    ) order by c.active desc, c.name)
    from public.companies c
   where public.is_platform_admin() or c.id = public.current_company_id()
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.platform_monitor() from public, anon;
grant execute on function public.platform_monitor() to authenticated;
$mig0193$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0194_private_send_failed_alert.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0194', $mig0194$
-- =====================================================================
-- Alerta em tela quando uma mensagem privada do painel não é entregue (o WhatsApp recusou mesmo depois dos reenvios
-- automáticos do worker).
--
--  * alerts.private_chat_id: a conversa privada do alerta (o alerta abre a conversa).
--  * alerts.user_ids: quem recebe o alerta (quem escreveu a mensagem e o responsável pela conversa). Alerta com destinatários
--    só aparece para eles (na tela de Alertas e no aviso em tela); nem os outros usuários da empresa o veem.
--  * as políticas de leitura/atualização dos alertas passam a respeitar user_ids; sem user_ids valem as regras de antes
--    (alertas de grupo pelos grupos que a pessoa vê, e alertas sem grupo para todos da empresa).
-- =====================================================================

alter table public.alerts add column if not exists private_chat_id uuid references public.private_chats(id) on delete cascade;
alter table public.alerts add column if not exists user_ids uuid[];
create index if not exists alerts_private_chat_idx on public.alerts (private_chat_id) where private_chat_id is not null;

drop policy if exists alerts_read on public.alerts;
create policy alerts_read on public.alerts for select
  using (
    case
      when user_ids is not null then (select auth.uid()) = any (user_ids)
      else group_id in (select unnest(public.visible_group_ids()))
           or (group_id is null and (select public.is_active_user()) and company_id = (select public.current_company_id()))
    end
  );

drop policy if exists alerts_update on public.alerts;
create policy alerts_update on public.alerts for update
  using (
    case
      when user_ids is not null then (select auth.uid()) = any (user_ids)
      else group_id in (select unnest(public.visible_group_ids()))
           or (group_id is null and (select public.is_active_user()) and company_id = (select public.current_company_id()))
    end
  )
  with check (
    case
      when user_ids is not null then (select auth.uid()) = any (user_ids)
      else group_id in (select unnest(public.visible_group_ids()))
           or (group_id is null and (select public.is_active_user()) and company_id = (select public.current_company_id()))
    end
  );

notify pgrst, 'reload schema';
$mig0194$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0195_connection_log.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0195', $mig0195$
-- =====================================================================
-- Histórico de desconexões dos números de WhatsApp (Configurações › WhatsApp).
--
--  * whatsapp_connection_log: um registro por período fora do ar (do momento em que o número deixou de estar conectado até
--    voltar a conectar; ended_at vazio = ainda desconectado), com o motivo informado pela conexão.
--  * um gatilho em whatsapp_instances abre e fecha os períodos sozinho a cada mudança de situação: vale para qualquer caminho
--    do worker (queda, reconexão, sessão encerrada no celular, QR expirado, reinício do serviço).
--  * quando o worker reinicia com o número marcado como conectado (ficou fora sem avisar), o período começa na última
--    atividade registrada (last_seen_at), não na hora em que o serviço voltou.
--  * só administradores leem (da própria empresa; o administrador da plataforma lê todas).
-- =====================================================================

create table if not exists public.whatsapp_connection_log (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid references public.companies(id) on delete cascade,
  instance_id uuid not null references public.whatsapp_instances(id) on delete cascade,
  started_at  timestamptz not null default now(),
  ended_at    timestamptz,
  reason      text,
  created_at  timestamptz not null default now()
);
create index if not exists whatsapp_connection_log_instance_idx on public.whatsapp_connection_log (instance_id, started_at desc);
create index if not exists whatsapp_connection_log_open_idx on public.whatsapp_connection_log (instance_id) where ended_at is null;

alter table public.whatsapp_connection_log enable row level security;
drop policy if exists connection_log_read on public.whatsapp_connection_log;
create policy connection_log_read on public.whatsapp_connection_log for select
  using ((select public.is_admin()) and (company_id = (select public.current_company_id()) or (select public.is_platform_admin())));

create or replace function public.whatsapp_connection_log_track()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status is not distinct from old.status then
    -- sem mudança de situação, mas já fora do ar: guarda o motivo mais recente
    if new.status <> 'connected' and new.last_error is not null and new.last_error is distinct from old.last_error then
      update public.whatsapp_connection_log set reason = new.last_error where instance_id = new.id and ended_at is null;
    end if;
    return new;
  end if;
  if new.status = 'connected' then
    -- voltou: fecha o período aberto
    update public.whatsapp_connection_log set ended_at = now() where instance_id = new.id and ended_at is null;
  elsif old.status = 'connected' then
    -- caiu: abre um período (se o serviço ficou parado, começa na última atividade registrada)
    insert into public.whatsapp_connection_log (company_id, instance_id, started_at, reason)
    values (
      new.company_id,
      new.id,
      case when old.last_seen_at is not null and old.last_seen_at < now() - interval '3 minutes' then old.last_seen_at else now() end,
      new.last_error
    );
  elsif new.last_error is not null then
    update public.whatsapp_connection_log set reason = new.last_error where instance_id = new.id and ended_at is null;
  end if;
  return new;
end;
$$;

drop trigger if exists whatsapp_connection_log_track on public.whatsapp_instances;
create trigger whatsapp_connection_log_track after update of status, last_error on public.whatsapp_instances
  for each row execute function public.whatsapp_connection_log_track();

notify pgrst, 'reload schema';
$mig0195$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0196_start_private_chat_reuse.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0196', $mig0196$
-- =====================================================================
-- "Nova conversa" não abre mais uma conversa vazia quando a pessoa já tem conversa (Conversas privadas).
--
-- Antes, start_private_chat só reaproveitava a conversa com o mesmo número conectado E o mesmo identificador (jid). Se o histórico
-- estava sob outro identificador (o novo @lid do WhatsApp, em vez do telefone) ou em outro número conectado, criava uma conversa
-- nova, vazia, duplicando o contato. Agora procura primeiro a conversa da mesma pessoa (pelo telefone, sem o 9 do celular, ou pelo
-- identificador): a do mesmo número conectado; senão a de outro número que já tenha mensagens. As duplicadas que já existem não
-- são mescladas.
-- =====================================================================

create or replace function public.start_private_chat(p_jid text default null, p_phone text default null, p_name text default null)
returns public.private_chats language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_instance uuid;
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_jid text := nullif(btrim(coalesce(p_jid, '')), '');
  v_contact public.wa_contacts%rowtype;
  v_row public.private_chats;
begin
  if not public.can_use_private_chats() then
    raise exception 'As conversas privadas não estão liberadas para você nesta empresa.' using errcode = '42501';
  end if;
  -- o número do setor do usuário (0121), mesmo desconectado (a mensagem sai quando ele voltar, e não
  -- por outro número); depois um sem setor; conectado antes de desconectado
  select i.id into v_instance from public.whatsapp_instances i
   where i.company_id = v_company
   order by (i.sector_id is not null and exists (select 1 from public.sector_members m
                                                  where m.sector_id = i.sector_id and m.user_id = auth.uid())) desc,
            (i.sector_id is null) desc, (i.status = 'connected') desc, i.created_at
   limit 1;
  if v_instance is null then
    raise exception 'Conecte um WhatsApp em Configurações › WhatsApp.';
  end if;
  if v_jid is null then
    if length(v_phone) between 10 and 11 then
      v_phone := '55' || v_phone;              -- DDD + número: Brasil
    end if;
    if length(v_phone) < 12 or length(v_phone) > 15 then
      raise exception 'Informe o número com DDD (e o código do país, se não for do Brasil).';
    end if;
    v_jid := v_phone || '@s.whatsapp.net';
    -- número digitado: o nome salvo na agenda (com ou sem o 9 do celular)
    select * into v_contact from public.wa_contacts
     where instance_id = v_instance and public.phone_key(phone) = public.phone_key(v_phone)
     order by (name is not null) desc limit 1;
  else
    select * into v_contact from public.wa_contacts where instance_id = v_instance and jid = v_jid;
    if v_contact.name is null and v_contact.phone is not null then
      select coalesce(v_contact.name, w.name) into v_contact.name from public.wa_contacts w
       where w.instance_id = v_instance and w.name is not null and public.phone_key(w.phone) = public.phone_key(v_contact.phone)
       limit 1;
    end if;
    v_phone := coalesce(v_contact.phone, nullif(split_part(v_jid, '@', 1), ''));
    if v_jid like '%@lid' and v_contact.phone is null then
      v_phone := null;
    end if;
  end if;

  -- a pessoa já tem conversa com a empresa (0196)? Reaproveita em vez de abrir outra vazia: a do mesmo número conectado, com o
  -- telefone ou o identificador @lid; senão a de outro número conectado que já tenha mensagens (o histórico fica onde está).
  -- O telefone compara sem o 9 do celular. Uma conversa de outro número SEM mensagens não conta: começa uma nova neste.
  select c.* into v_row from public.private_chats c
   where c.company_id = v_company
     and (c.jid = v_jid or public.phone_key(c.phone) = public.phone_key(v_phone))
     and (c.instance_id = v_instance or c.last_message_at is not null)
   order by (c.instance_id = v_instance) desc, (c.closed_at is null) desc, c.last_message_at desc nulls last, c.created_at
   limit 1;
  if v_row.id is not null then
    update public.private_chats
       set name = coalesce(name, nullif(btrim(p_name), ''), v_contact.name, v_contact.notify),
           phone = coalesce(phone, v_phone)
     where id = v_row.id
     returning * into v_row;
  else
    insert into public.private_chats (instance_id, company_id, jid, phone, name)
    values (v_instance, v_company, v_jid, v_phone,
            coalesce(nullif(btrim(p_name), ''), v_contact.name, v_contact.notify))
    on conflict (instance_id, jid) do update
      set name = coalesce(public.private_chats.name, excluded.name),
          phone = coalesce(public.private_chats.phone, excluded.phone)
    returning * into v_row;
  end if;
  -- quem inicia a conversa fica com ela; a de outro usuário só o administrador abre
  if v_row.assigned_to is null then
    update public.private_chats set assigned_to = auth.uid(), assigned_at = now()
     where id = v_row.id returning * into v_row;
  elsif v_row.assigned_to <> auth.uid() and not public.private_sees_all() then
    raise exception 'Esta conversa está com %. Peça para transferir para você.', public.user_display_name(v_row.assigned_to);
  end if;
  return v_row;
end;
$$
;
revoke all on function public.start_private_chat(text, text, text) from public, anon;
grant execute on function public.start_private_chat(text, text, text) to authenticated;

notify pgrst, 'reload schema';
$mig0196$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0197_merge_empty_duplicate_private_chats.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0197', $mig0197$
-- =====================================================================
-- Limpeza das conversas privadas vazias que duplicam outra do mesmo contato.
--
-- Antes da 0196, "Nova conversa" criava uma conversa nova e vazia quando o histórico estava sob outro identificador (@lid) ou em
-- outro número conectado. Esta função junta cada uma dessas conversas vazias na conversa do mesmo contato que tem mensagens:
--
--  * só mexe em conversa SEM nenhuma mensagem e sem envio pendente, e só quando existe outra conversa do mesmo telefone (sem o 9
--    do celular) COM mensagens: conversa vazia sem par é mantida;
--  * a conversa mantida é a do mesmo número conectado, senão a mais recente em atividade;
--  * o que a vazia tinha de útil passa para a mantida: o histórico de atendimento (transferências, etc.), os alertas, as etiquetas e,
--    quando alguém TRANSFERIU a vazia depois da última atribuição da mantida, o responsável (quem só abriu a conversa, sem
--    transferir, não muda o responsável da outra);
--  * depois apaga a vazia. Pode rodar de novo: só encontra o que ainda sobrou.
-- Só o banco chama (sem permissão para usuários); o script roda uma vez no fim desta migration e devolve a lista do que juntou.
-- =====================================================================

create or replace function public.cleanup_empty_duplicate_private_chats()
returns table (empty_chat_id uuid, name text, phone text, kept_chat_id uuid, assignee_carried boolean)
language plpgsql security definer set search_path = public as $$
declare
  e public.private_chats%rowtype;
  m public.private_chats%rowtype;
  v_carry boolean;
begin
  for e in
    select c.* from public.private_chats c
     where c.last_message_at is null
       and public.phone_key(c.phone) is not null
       and not exists (select 1 from public.private_messages x where x.chat_id = c.id)
       and not exists (select 1 from public.private_outgoing o where o.chat_id = c.id and o.status in ('pending', 'sending'))
     order by c.created_at
  loop
    select k.* into m from public.private_chats k
     where k.company_id = e.company_id
       and k.id <> e.id
       and public.phone_key(k.phone) = public.phone_key(e.phone)
       and exists (select 1 from public.private_messages y where y.chat_id = k.id)
     order by (k.instance_id = e.instance_id) desc, k.last_message_at desc nulls last, k.created_at
     limit 1;
    if m.id is null then
      continue; -- sem par com mensagens: fica
    end if;

    -- responsável: só passa quando houve transferência da vazia mais nova que a atribuição da mantida
    v_carry := e.assigned_to is not null
      and exists (
        select 1 from public.private_chat_events ev
         where ev.chat_id = e.id and ev.type = 'transferred'
           and ev.created_at > coalesce(m.assigned_at, '-infinity'::timestamptz));
    update public.private_chats set
        tags = array(select distinct t from unnest(coalesce(m.tags, '{}') || coalesce(e.tags, '{}')) as t),
        assigned_to = case when v_carry then e.assigned_to else m.assigned_to end,
        assigned_at = case when v_carry then coalesce(e.assigned_at, now()) else m.assigned_at end,
        closed_at = case when v_carry then null else m.closed_at end,
        name = coalesce(m.name, e.name)
     where id = m.id;

    update public.private_chat_events set chat_id = m.id where chat_id = e.id;
    update public.alerts set private_chat_id = m.id where private_chat_id = e.id;
    delete from public.private_chats where id = e.id;

    empty_chat_id := e.id; name := e.name; phone := e.phone; kept_chat_id := m.id; assignee_carried := v_carry;
    return next;
  end loop;
end;
$$;
revoke all on function public.cleanup_empty_duplicate_private_chats() from public, anon, authenticated;

-- junta as que já existem e mostra o que foi feito (nenhuma linha = nada para juntar)
select * from public.cleanup_empty_duplicate_private_chats();

notify pgrst, 'reload schema';
$mig0197$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0198_messages_by_period.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0198', $mig0198$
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
$mig0198$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0199_resend_private_message.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0199', $mig0199$
-- Botão "Reenviar" nas mensagens privadas que não foram entregues.
-- Aceita a mensagem da fila que falhou (p_outgoing_id) ou a mensagem que o WhatsApp recusou (p_message_id).
-- No segundo caso cria um novo envio igual ao anterior e esconde a mensagem recusada da conversa.
create or replace function public.resend_private_message(p_outgoing_id uuid default null, p_message_id uuid default null)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_out public.private_outgoing;
  v_msg public.private_messages;
  v_new uuid;
begin
  if not public.can_use_private_chats() then
    raise exception 'As conversas privadas não estão liberadas para você nesta empresa.' using errcode = '42501';
  end if;
  if p_outgoing_id is not null then
    select * into v_out from public.private_outgoing
      where id = p_outgoing_id and company_id = public.current_company_id() and status = 'failed' for update;
    if not found then
      raise exception 'Esta mensagem não está mais com falha.';
    end if;
    update public.private_outgoing set status = 'pending', error = null, wa_message_id = null, sent_at = null
      where id = v_out.id;
    return v_out.id;
  end if;
  select * into v_msg from public.private_messages
    where id = p_message_id and company_id = public.current_company_id() and from_me and wa_status = 0 and hidden_at is null;
  if not found then
    raise exception 'Esta mensagem não está marcada como não entregue.';
  end if;
  select * into v_out from public.private_outgoing
    where wa_message_id = v_msg.wa_message_id and company_id = v_msg.company_id and chat_id = v_msg.chat_id
    order by created_at desc limit 1;
  if not found then
    raise exception 'Esta mensagem foi enviada pelo celular; envie de novo por lá.';
  end if;
  insert into public.private_outgoing
    (chat_id, company_id, instance_id, body, created_by, message_type, media_path, media_mime, media_name, media_size,
     quoted_message_id, voice, text_to_send, forwarded, quoted_group_message_id)
  values
    (v_out.chat_id, v_out.company_id, v_out.instance_id, v_out.body, auth.uid(), v_out.message_type, v_out.media_path,
     v_out.media_mime, v_out.media_name, v_out.media_size, v_out.quoted_message_id, v_out.voice, v_out.text_to_send, v_out.forwarded, v_out.quoted_group_message_id)
  returning id into v_new;
  update public.private_messages set hidden_at = now() where id = v_msg.id;
  return v_new;
end;
$$;
revoke all on function public.resend_private_message(uuid, uuid) from public, anon;
grant execute on function public.resend_private_message(uuid, uuid) to authenticated;
$mig0199$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0200_resend_unconfirmed.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0200', $mig0200$
-- Reenviar também as mensagens sem nenhum tique (o WhatsApp nunca confirmou o envio), além das recusadas (wa_status 0).
-- Aceita a mensagem da fila que falhou (p_outgoing_id) ou a mensagem que o WhatsApp recusou (p_message_id).
-- No segundo caso cria um novo envio igual ao anterior e esconde a mensagem recusada da conversa.
create or replace function public.resend_private_message(p_outgoing_id uuid default null, p_message_id uuid default null)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_out public.private_outgoing;
  v_msg public.private_messages;
  v_new uuid;
begin
  if not public.can_use_private_chats() then
    raise exception 'As conversas privadas não estão liberadas para você nesta empresa.' using errcode = '42501';
  end if;
  if p_outgoing_id is not null then
    select * into v_out from public.private_outgoing
      where id = p_outgoing_id and company_id = public.current_company_id() and status = 'failed' for update;
    if not found then
      raise exception 'Esta mensagem não está mais com falha.';
    end if;
    update public.private_outgoing set status = 'pending', error = null, wa_message_id = null, sent_at = null
      where id = v_out.id;
    return v_out.id;
  end if;
  select * into v_msg from public.private_messages
    where id = p_message_id and company_id = public.current_company_id() and from_me and coalesce(wa_status, 0) < 2 and hidden_at is null and deleted_at is null;
  if not found then
    raise exception 'Esta mensagem não está sem confirmação de entrega.';
  end if;
  select * into v_out from public.private_outgoing
    where wa_message_id = v_msg.wa_message_id and company_id = v_msg.company_id and chat_id = v_msg.chat_id
    order by created_at desc limit 1;
  if not found then
    raise exception 'Esta mensagem foi enviada pelo celular; envie de novo por lá.';
  end if;
  insert into public.private_outgoing
    (chat_id, company_id, instance_id, body, created_by, message_type, media_path, media_mime, media_name, media_size,
     quoted_message_id, voice, text_to_send, forwarded, quoted_group_message_id)
  values
    (v_out.chat_id, v_out.company_id, v_out.instance_id, v_out.body, auth.uid(), v_out.message_type, v_out.media_path,
     v_out.media_mime, v_out.media_name, v_out.media_size, v_out.quoted_message_id, v_out.voice, v_out.text_to_send, v_out.forwarded, v_out.quoted_group_message_id)
  returning id into v_new;
  update public.private_messages set hidden_at = now() where id = v_msg.id;
  return v_new;
end;
$$;
revoke all on function public.resend_private_message(uuid, uuid) from public, anon;
grant execute on function public.resend_private_message(uuid, uuid) to authenticated;
$mig0200$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0201_resend_as_responsible.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0201', $mig0201$
-- O reenvio sai com o nome (e a assinatura) de quem é responsável pela conversa, não de quem clicou.
-- Sem responsável, mantém o autor da mensagem original.
-- Aceita a mensagem da fila que falhou (p_outgoing_id) ou a mensagem que o WhatsApp recusou (p_message_id).
-- No segundo caso cria um novo envio igual ao anterior e esconde a mensagem recusada da conversa.
create or replace function public.resend_private_message(p_outgoing_id uuid default null, p_message_id uuid default null)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_out public.private_outgoing;
  v_msg public.private_messages;
  v_new uuid;
  v_user uuid;
begin
  if not public.can_use_private_chats() then
    raise exception 'As conversas privadas não estão liberadas para você nesta empresa.' using errcode = '42501';
  end if;
  if p_outgoing_id is not null then
    select * into v_out from public.private_outgoing
      where id = p_outgoing_id and company_id = public.current_company_id() and status = 'failed' for update;
    if not found then
      raise exception 'Esta mensagem não está mais com falha.';
    end if;
    select coalesce((select assigned_to from public.private_chats where id = v_out.chat_id), v_out.created_by, auth.uid()) into v_user;
    update public.private_outgoing set status = 'pending', error = null, wa_message_id = null, sent_at = null,
        created_by = v_user,
        text_to_send = case when v_out.text_to_send is not null and not coalesce(v_out.forwarded, false) and coalesce(v_out.message_type, 'text') <> 'audio'
                            then coalesce(public.private_sign_text(v_out.company_id, v_user, v_out.body), v_out.text_to_send)
                            else v_out.text_to_send end
      where id = v_out.id;
    return v_out.id;
  end if;
  select * into v_msg from public.private_messages
    where id = p_message_id and company_id = public.current_company_id() and from_me and coalesce(wa_status, 0) < 2 and hidden_at is null and deleted_at is null;
  if not found then
    raise exception 'Esta mensagem não está sem confirmação de entrega.';
  end if;
  select * into v_out from public.private_outgoing
    where wa_message_id = v_msg.wa_message_id and company_id = v_msg.company_id and chat_id = v_msg.chat_id
    order by created_at desc limit 1;
  if not found then
    raise exception 'Esta mensagem foi enviada pelo celular; envie de novo por lá.';
  end if;
  select coalesce((select assigned_to from public.private_chats where id = v_out.chat_id), v_out.created_by, auth.uid()) into v_user;
  insert into public.private_outgoing
    (chat_id, company_id, instance_id, body, created_by, message_type, media_path, media_mime, media_name, media_size,
     quoted_message_id, voice, text_to_send, forwarded, quoted_group_message_id)
  values
    (v_out.chat_id, v_out.company_id, v_out.instance_id, v_out.body, v_user, v_out.message_type, v_out.media_path,
     v_out.media_mime, v_out.media_name, v_out.media_size, v_out.quoted_message_id, v_out.voice, v_out.text_to_send, v_out.forwarded, v_out.quoted_group_message_id)
  returning id into v_new;
  update public.private_messages set hidden_at = now() where id = v_msg.id;
  return v_new;
end;
$$;
revoke all on function public.resend_private_message(uuid, uuid) from public, anon;
grant execute on function public.resend_private_message(uuid, uuid) to authenticated;
$mig0201$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0202_private_send_duplicate_guard.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0202', $mig0202$
-- Envio privado: trava contra a mesma mensagem enviada duas vezes em 8 segundos (p_allow_duplicate libera).
-- A função antiga (4 parâmetros) sai para não haver duas versões com o mesmo nome.
drop function if exists public.send_private_message(uuid, text, uuid, jsonb);

create or replace function public.send_private_message(
  p_chat_id uuid, p_body text default null, p_quoted_message_id uuid default null, p_media jsonb default null,
  p_allow_duplicate boolean default false
)
returns public.private_outgoing
language plpgsql security definer set search_path = public
as $$
declare
  v_chat public.private_chats%rowtype;
  v_body text := nullif(btrim(coalesce(p_body, '')), '');
  v_type text := 'text';
  v_path text;
  v_row  public.private_outgoing;
begin
  if not public.can_use_private_chats() then
    raise exception 'As conversas privadas não estão liberadas para você nesta empresa.' using errcode = '42501';
  end if;
  select * into v_chat from public.private_chats where id = p_chat_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Conversa não encontrada.';
  end if;
  if p_media is not null then
    v_path := p_media->>'path';
    v_type := coalesce(p_media->>'type', 'document');
    if v_type not in ('image', 'video', 'audio', 'document') then
      raise exception 'Tipo de arquivo inválido.';
    end if;
    -- o arquivo precisa estar na pasta desta conversa
    if v_path is null or v_path not like v_chat.company_id::text || '/private/' || v_chat.id::text || '/%' then
      raise exception 'Arquivo inválido.';
    end if;
    if coalesce((p_media->>'size')::bigint, 0) > 50 * 1024 * 1024 then
      raise exception 'O arquivo passa de 50 MB.';
    end if;
  elsif v_body is null then
    raise exception 'Escreva a mensagem.';
  end if;
  if length(coalesce(v_body, '')) > 4000 then
    raise exception 'A mensagem passa de 4000 caracteres.';
  end if;
  if p_quoted_message_id is not null
     and not exists (select 1 from public.private_messages where id = p_quoted_message_id and chat_id = v_chat.id) then
    raise exception 'A mensagem citada não é desta conversa.';
  end if;

  -- trava contra envio repetido: a mesma mensagem de texto, da mesma pessoa, na mesma conversa, nos últimos 8 segundos
  -- (clique duplo, duas abas, reenvio por achar que não foi). Quem quer repetir de propósito confirma na tela.
  if not p_allow_duplicate and p_media is null and v_body is not null and exists (
       select 1 from public.private_outgoing o
        where o.chat_id = v_chat.id and o.created_by = auth.uid() and o.body = v_body
          and o.message_type = 'text' and o.created_at > now() - interval '8 seconds') then
    raise exception 'Você acabou de enviar esta mesma mensagem.' using errcode = 'P0001', hint = 'duplicate';
  end if;

  insert into public.private_outgoing
    (chat_id, company_id, instance_id, body, created_by, message_type, media_path, media_mime, media_name, media_size,
     quoted_message_id, voice)
  values
    (v_chat.id, v_chat.company_id, v_chat.instance_id, case when v_type = 'audio' then null else v_body end, auth.uid(),
     v_type, v_path, p_media->>'mime', left(p_media->>'name', 200), (p_media->>'size')::bigint, p_quoted_message_id,
     v_type = 'audio' and coalesce((p_media->>'voice')::boolean, false))
  returning * into v_row;
  return v_row;
end;
$$;
revoke all on function public.send_private_message(uuid, text, uuid, jsonb, boolean) from public, anon;
grant execute on function public.send_private_message(uuid, text, uuid, jsonb, boolean) to authenticated;
$mig0202$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0203_send_timing.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0203', $mig0203$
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
$mig0203$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0204_realtime_client_log.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0204', $mig0204$
-- Registro das quedas do tempo real vistas pelo navegador (a tela reconecta sozinha; aqui fica o que aconteceu).
create table if not exists public.realtime_client_log (
  id         bigserial primary key,
  company_id uuid not null default public.current_company_id(),
  user_id    uuid default auth.uid(),
  channel    text not null,
  event      text not null check (event in ('error', 'timeout', 'closed', 'stale', 'recovered', 'resync_visible', 'resync_online')),
  detail     text,
  down_ms    integer,
  created_at timestamptz not null default now()
);
create index if not exists realtime_client_log_idx on public.realtime_client_log (company_id, created_at desc);
alter table public.realtime_client_log enable row level security; -- sem políticas: só as funções abaixo mexem

create or replace function public.log_realtime_event(p_channel text, p_event text, p_detail text default null, p_down_ms integer default null)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null or p_event not in ('error', 'timeout', 'closed', 'stale', 'recovered', 'resync_visible', 'resync_online') then
    return;
  end if;
  insert into public.realtime_client_log (company_id, user_id, channel, event, detail, down_ms)
  values (public.current_company_id(), auth.uid(), left(p_channel, 80), p_event, left(p_detail, 200), least(p_down_ms, 86400000));
  -- limpeza: guarda 14 dias (de vez em quando, no próprio registro)
  if random() < 0.01 then
    delete from public.realtime_client_log where created_at < now() - interval '14 days';
  end if;
end;
$$;
revoke all on function public.log_realtime_event(text, text, text, integer) from public, anon;
grant execute on function public.log_realtime_event(text, text, text, integer) to authenticated;

-- resumo por tipo de evento e canal nas últimas p_hours horas (só administradores)
create or replace function public.realtime_client_log_stats(p_hours integer default 24)
returns table (event text, channel text, n integer, users integer, avg_down_ms integer, max_down_ms integer)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores veem o registro.' using errcode = '42501';
  end if;
  return query
  select l.event, l.channel, count(*)::integer, count(distinct l.user_id)::integer,
         round(avg(l.down_ms))::integer, max(l.down_ms)::integer
    from public.realtime_client_log l
   where l.company_id = public.current_company_id()
     and l.created_at >= now() - make_interval(hours => greatest(p_hours, 1))
   group by l.event, l.channel
   order by count(*) desc
   limit 40;
end;
$$;
revoke all on function public.realtime_client_log_stats(integer) from public, anon;
grant execute on function public.realtime_client_log_stats(integer) to authenticated;
$mig0204$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0205_private_broadcast.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0205', $mig0205$
-- Aviso rápido das conversas privadas por Broadcast do Supabase (canal privado 'private:<empresa>').
--
-- O aviso por postgres_changes passa pela checagem de permissão do banco para cada usuário conectado e chegou a levar mais
-- de 10 s com muita gente. Aqui o próprio banco manda a linha alterada (a mesma que a tela receberia) por Broadcast, que
-- não refaz essa checagem a cada mensagem. É só o aviso rápido: a tela continua se recuperando sozinha (reconexão, busca do que
-- faltou e conferência a cada 15 s), então um aviso perdido nunca deixa mensagem sem aparecer.
--   * Mensagens antigas (importação de histórico) não geram aviso: só as dos últimos 10 minutos (atualizações, do último dia).
--   * Falha ao avisar nunca atrapalha a gravação da mensagem.

create or replace function public.private_broadcast()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_company uuid := nullif(v_row->>'company_id', '')::uuid;
begin
  if v_company is null then
    return null;
  end if;
  if tg_table_name = 'private_messages' then
    if tg_op = 'INSERT' and (v_row->>'sent_at')::timestamptz < now() - interval '10 minutes' then return null; end if;
    if tg_op = 'UPDATE' and (v_row->>'sent_at')::timestamptz < now() - interval '1 day' then return null; end if;
  end if;
  begin
    perform realtime.send(jsonb_build_object('table', tg_table_name, 'op', tg_op, 'row', v_row), 'chg', 'private:' || v_company::text, true);
  exception when others then
    null; -- o aviso é só um acelerador
  end;
  return null;
end;
$$;
revoke all on function public.private_broadcast() from public, anon, authenticated;

do $$
declare
  t text;
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then
    raise notice 'realtime.send não existe neste projeto: o aviso por Broadcast fica desligado (a tela segue funcionando).';
    return;
  end if;
  foreach t in array array['private_messages', 'private_outgoing', 'private_chats', 'private_reactions'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_broadcast', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.private_broadcast()', t || '_broadcast', t);
  end loop;
end $$;

-- quem pode ouvir o canal: usuários com as conversas privadas liberadas, só o da própria empresa
do $$
begin
  if to_regclass('realtime.messages') is null then
    return;
  end if;
  execute 'drop policy if exists private_broadcast_read on realtime.messages';
  execute $p$
    create policy private_broadcast_read on realtime.messages for select to authenticated
    using (
      realtime.messages.extension = 'broadcast'
      and (select public.can_use_private_chats())
      and (select realtime.topic()) = 'private:' || (select public.current_company_id())::text
    )
  $p$;
end $$;
$mig0205$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0206_followup_transparency.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0206', $mig0206$
-- Pendência da conversa: motivo à vista, regras versionadas e aprendizado com a equipe.
--
--  * groups.followup_why: a frase que explica por que a conversa está pendente (qual regra decidiu).
--  * groups.followup_rules_version: versão das regras com que a pendência foi calculada; o worker recalcula sozinho
--    as conversas calculadas com uma versão mais antiga (sem precisar mexer nas Configurações).
--  * followup_feedback: o que a equipe corrigiu à mão ("Não está pendente") e o que a regra de resposta curta tratou como
--    cortesia, para revisar. A mesma mensagem dispensada à mão por duas pessoas diferentes entra sozinha em "Mensagens a
--    ignorar" (app_settings.ignore_phrases); pode ser desfeita em "Era pedido".
--  * app_settings.followup_not_courtesy: frases que nunca contam como cortesia (aprendidas em "Era pedido").

alter table public.groups
  add column if not exists followup_why text,
  add column if not exists followup_rules_version integer;
alter table public.app_settings add column if not exists followup_not_courtesy text[] not null default '{}';

-- texto comparável: minúsculas, sem acento, só letras e números separados por um espaço
create or replace function public.followup_norm(p_text text)
returns text language sql immutable as $$
  select btrim(regexp_replace(regexp_replace(
    translate(lower(coalesce(p_text, '')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'),
    '[^a-z0-9]+', ' ', 'g'), '\s+', ' ', 'g'))
$$;

create table if not exists public.followup_feedback (
  id              bigserial primary key,
  company_id      uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  group_id        uuid references public.groups(id) on delete cascade,
  message_id      uuid references public.messages(id) on delete set null,
  kind            text not null check (kind in ('not_pending', 'soft_courtesy')),
  body            text,
  norm            text not null,
  created_by      uuid default auth.uid(),
  created_by_name text,
  learned_at      timestamptz,
  reverted_at     timestamptz,
  created_at      timestamptz not null default now()
);
create unique index if not exists followup_feedback_soft_uidx on public.followup_feedback (message_id) where kind = 'soft_courtesy';
create index if not exists followup_feedback_company_idx on public.followup_feedback (company_id, created_at desc);
alter table public.followup_feedback enable row level security;
drop policy if exists followup_feedback_read on public.followup_feedback;
create policy followup_feedback_read on public.followup_feedback for select
  using (company_id = (select public.current_company_id()) and (select public.is_admin()));

create or replace function public.dismiss_group_followup(p_group_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_name text;
  v_msg public.messages;
begin
  if not public.can_write() then
    raise exception 'Seu perfil é somente para ver os painéis.' using errcode = '42501';
  end if;
  if not (p_group_id = any(public.visible_group_ids())) then
    raise exception 'Grupo não encontrado.' using errcode = 'P0002';
  end if;
  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();
  -- a mensagem que estava marcada como pendente: guarda o texto para a revisão e para o sistema aprender as cortesias (0206)
  select m.* into v_msg from public.groups g join public.messages m on m.id = g.followup_message_id where g.id = p_group_id and not m.from_team;
  if v_msg.id is not null and nullif(btrim(v_msg.body), '') is not null then
    insert into public.followup_feedback (company_id, group_id, message_id, kind, body, norm, created_by, created_by_name)
    values (v_msg.company_id, p_group_id, v_msg.id, 'not_pending', btrim(v_msg.body), public.followup_norm(v_msg.body), auth.uid(), v_name);
  end if;
  -- no log, uma linha clara em vez de "alterou o grupo: followup_..."
  perform set_config('app.activity_skip', 'on', true);
  update public.groups
     set followup_status = 'resolved', followup_kind = 'manual',
         followup_reason = 'Marcado como sem pendência', followup_excerpt = null, followup_trigger = null,
         followup_message_id = null, followup_since = null, followup_due_at = null,
         followup_actor = v_name, followup_updated_at = now(),
         followup_dismissed_at = now(), followup_dismissed_by = v_name
   where id = p_group_id;
  perform set_config('app.activity_skip', 'off', true);
  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary)
  select g.company_id, p.id, p.email, v_name, 'atendimento', 'alterou', 'groups', g.id::text,
         'Marcou a conversa do grupo ' || g.name || ' como sem pendência'
    from public.groups g, public.profiles p
   where g.id = p_group_id and p.id = auth.uid();
end;
$$;


-- aprende: a mesma frase curta dispensada à mão por duas pessoas diferentes passa a ser ignorada (Mensagens a ignorar)
create or replace function public.followup_learn()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_people integer;
begin
  if new.kind <> 'not_pending' or new.norm = '' then
    return new;
  end if;
  -- só frases curtas e sem sinal de pergunta, número ou endereço: o que dá para tratar como cortesia sem risco
  if cardinality(string_to_array(new.norm, ' ')) > 8 or length(new.norm) > 60 or coalesce(new.body, '') ~ '[?@]|[0-9]|https?:|www\.' then
    return new;
  end if;
  select count(distinct f.created_by) into v_people
    from public.followup_feedback f
   where f.company_id = new.company_id and f.kind = 'not_pending' and f.norm = new.norm
     and f.reverted_at is null and f.created_at > now() - interval '60 days';
  if v_people >= 2 then
    update public.app_settings s
       set ignore_phrases = array_append(s.ignore_phrases, btrim(new.body))
     where s.company_id = new.company_id
       and not exists (select 1 from unnest(s.ignore_phrases) p where public.followup_norm(p) = new.norm)
       and not exists (select 1 from unnest(s.followup_not_courtesy) p where public.followup_norm(p) = new.norm);
    update public.followup_feedback set learned_at = now()
     where company_id = new.company_id and kind = 'not_pending' and norm = new.norm and learned_at is null and reverted_at is null;
  end if;
  return new;
end;
$$;
revoke all on function public.followup_learn() from public, anon, authenticated;
drop trigger if exists followup_feedback_learn on public.followup_feedback;
create trigger followup_feedback_learn after insert on public.followup_feedback
  for each row execute function public.followup_learn();

-- revisão (só administradores): o que a equipe dispensou à mão e o que a regra curta tratou como cortesia
create or replace function public.followup_review(p_days integer default 14)
returns table (id bigint, kind text, group_id uuid, group_name text, body text, created_at timestamptz, by_name text, learned_at timestamptz, reverted_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores veem a revisão.' using errcode = '42501';
  end if;
  return query
  select f.id, f.kind, f.group_id, g.name, f.body, f.created_at, f.created_by_name, f.learned_at, f.reverted_at
    from public.followup_feedback f
    left join public.groups g on g.id = f.group_id
   where f.company_id = public.current_company_id() and f.created_at >= now() - make_interval(days => greatest(p_days, 1))
   order by f.created_at desc
   limit 300;
end;
$$;
revoke all on function public.followup_review(integer) from public, anon;
grant execute on function public.followup_review(integer) to authenticated;

-- "Era pedido": a mensagem não era cortesia. A frase deixa de ser ignorada, passa a valer como pedido e a conversa é recalculada
create or replace function public.followup_mark_request(p_feedback_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare
  f public.followup_feedback;
begin
  if not public.is_admin() then
    raise exception 'Só administradores corrigem a regra.' using errcode = '42501';
  end if;
  select * into f from public.followup_feedback where id = p_feedback_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Registro não encontrado.';
  end if;
  update public.followup_feedback set reverted_at = now()
   where company_id = f.company_id and norm = f.norm and reverted_at is null;
  update public.app_settings s
     set ignore_phrases = coalesce((select array_agg(p) from unnest(s.ignore_phrases) p where public.followup_norm(p) <> f.norm), '{}'),
         followup_not_courtesy = case when exists (select 1 from unnest(s.followup_not_courtesy) p where public.followup_norm(p) = f.norm)
                                      then s.followup_not_courtesy else array_append(s.followup_not_courtesy, btrim(f.body)) end
   where s.company_id = f.company_id;
  if f.group_id is not null then
    -- a mensagem volta a pedir resposta no "aguardando resposta" (a regra de cortesia a tinha liberado) e o grupo é recalculado
    if f.message_id is not null then
      update public.messages set opens_pending = true where id = f.message_id and not from_team;
      begin
        perform public.rebuild_group_state(f.group_id, '1970-01-01T00:00:00Z');
      exception when undefined_function then
        null;
      end;
    end if;
    perform set_config('app.activity_skip', 'on', true);
    update public.groups set followup_updated_at = null where id = f.group_id;
    perform set_config('app.activity_skip', 'off', true);
  end if;
end;
$$;
revoke all on function public.followup_mark_request(bigint) from public, anon;
grant execute on function public.followup_mark_request(bigint) to authenticated;
$mig0206$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0207_pending_review.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0207', $mig0207$
-- "Sem resposta" (Aguardando resposta) no mesmo formato da pendência da conversa (0206): revisão e aprendizado.
--
--  * "Marcar como respondida" (mark_group_answered) passa a guardar o texto da mensagem que estava sem resposta
--    (followup_feedback, kind 'no_reply'), para aparecer na Revisão das pendências.
--  * A mesma frase curta marcada como respondida por duas pessoas diferentes entra sozinha em Mensagens a ignorar
--    (followup_learn conta os dois tipos de dispensa juntos).
--  * "Era pedido" na revisão devolve a mensagem ao "aguardando resposta" e remove a frase das ignoradas.

alter table public.followup_feedback drop constraint if exists followup_feedback_kind_check;
alter table public.followup_feedback
  add constraint followup_feedback_kind_check check (kind in ('not_pending', 'soft_courtesy', 'no_reply'));

create or replace function public.mark_group_answered(p_group_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_msg  public.messages;
  v_name text;
begin
  if not public.is_active_user() then
    raise exception 'not authorized';
  end if;
  -- a mensagem do cliente que estava sem resposta: o texto fica para a revisão e para o sistema aprender as cortesias
  select m.* into v_msg from public.groups g join public.messages m on m.id = g.pending_message_id
   where g.id = p_group_id and not m.from_team;
  if v_msg.id is not null and nullif(btrim(v_msg.body), '') is not null then
    select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();
    insert into public.followup_feedback (company_id, group_id, message_id, kind, body, norm, created_by, created_by_name)
    values (v_msg.company_id, p_group_id, v_msg.id, 'no_reply', btrim(v_msg.body), public.followup_norm(v_msg.body), auth.uid(), v_name);
  end if;
  update public.groups set pending_since = null, pending_message_id = null, pending_count = 0
   where id = p_group_id;
  update public.alerts set status = 'resolved', resolved_at = now()
   where group_id = p_group_id and type = 'no_response' and status <> 'resolved';
end;
$$;
grant execute on function public.mark_group_answered(uuid) to authenticated;

-- aprende com os dois tipos de dispensa à mão
create or replace function public.followup_learn()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_people integer;
begin
  if new.kind not in ('not_pending', 'no_reply') or new.norm = '' then
    return new;
  end if;
  if cardinality(string_to_array(new.norm, ' ')) > 8 or length(new.norm) > 60 or coalesce(new.body, '') ~ '[?@]|[0-9]|https?:|www\.' then
    return new;
  end if;
  select count(distinct f.created_by) into v_people
    from public.followup_feedback f
   where f.company_id = new.company_id and f.kind in ('not_pending', 'no_reply') and f.norm = new.norm
     and f.reverted_at is null and f.created_at > now() - interval '60 days';
  if v_people >= 2 then
    update public.app_settings s
       set ignore_phrases = array_append(s.ignore_phrases, btrim(new.body))
     where s.company_id = new.company_id
       and not exists (select 1 from unnest(s.ignore_phrases) p where public.followup_norm(p) = new.norm)
       and not exists (select 1 from unnest(s.followup_not_courtesy) p where public.followup_norm(p) = new.norm);
    update public.followup_feedback set learned_at = now()
     where company_id = new.company_id and kind in ('not_pending', 'no_reply') and norm = new.norm and learned_at is null and reverted_at is null;
  end if;
  return new;
end;
$$;
revoke all on function public.followup_learn() from public, anon, authenticated;
$mig0207$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0208_mark_answered_durable.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0208', $mig0208$
-- "Marcar como respondida" (mark_group_answered): corrige para valer de verdade e nunca falhar por causa do registro.
--
--  * Antes só zerava as colunas do grupo; as mensagens do cliente continuavam contando como "pedem resposta" e qualquer
--    recálculo do grupo (rebuild_group_state) trazia o "Sem resposta há N horas" de volta. Agora as mensagens que sustentam o
--    "sem resposta" (a partir de pending_since) deixam de pedir resposta.
--  * O registro para a revisão/aprendizado (0207) fica num bloco à parte: se falhar por qualquer motivo, a marcação segue.

create or replace function public.mark_group_answered(p_group_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_since timestamptz;
  v_msg   public.messages;
  v_name  text;
begin
  if not public.is_active_user() then
    raise exception 'not authorized';
  end if;
  select pending_since into v_since from public.groups where id = p_group_id;

  -- guarda o texto da mensagem que estava sem resposta (revisão e aprendizado); nunca impede a marcação
  begin
    select m.* into v_msg from public.groups g join public.messages m on m.id = g.pending_message_id
     where g.id = p_group_id and not m.from_team;
    if v_msg.id is not null and nullif(btrim(v_msg.body), '') is not null and v_msg.company_id is not null then
      select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();
      insert into public.followup_feedback (company_id, group_id, message_id, kind, body, norm, created_by, created_by_name)
      values (v_msg.company_id, p_group_id, v_msg.id, 'no_reply', btrim(v_msg.body), public.followup_norm(v_msg.body), auth.uid(), v_name);
    end if;
  exception when others then
    null;
  end;

  -- as mensagens que sustentam o "sem resposta" deixam de pedir resposta (senão um recálculo do grupo o traz de volta)
  if v_since is not null then
    update public.messages set opens_pending = false
     where group_id = p_group_id and not from_team and opens_pending and sent_at >= v_since;
  end if;

  update public.groups set pending_since = null, pending_message_id = null, pending_count = 0
   where id = p_group_id;
  update public.alerts set status = 'resolved', resolved_at = now()
   where group_id = p_group_id and type = 'no_response' and status <> 'resolved';
end;
$$;
grant execute on function public.mark_group_answered(uuid) to authenticated;
$mig0208$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0209_fix_feedback_company.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0209', $mig0209$
-- Corrige o registro da revisão (0206/0207/0208): a tabela messages não tem company_id (a empresa vem do grupo), então
-- "Não está pendente" e "Marcar como respondida" falhavam com: record "v_msg" has no field "company_id".
-- As duas funções passam a ler a empresa do grupo e o registro nunca impede a marcação.

create or replace function public.dismiss_group_followup(p_group_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_name text;
  v_msg public.messages;
  v_company uuid;
begin
  if not public.can_write() then
    raise exception 'Seu perfil é somente para ver os painéis.' using errcode = '42501';
  end if;
  if not (p_group_id = any(public.visible_group_ids())) then
    raise exception 'Grupo não encontrado.' using errcode = 'P0002';
  end if;
  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();
  -- a mensagem que estava marcada como pendente: guarda o texto para a revisão e para o sistema aprender as cortesias (0206).
  -- Nunca impede a marcação: se o registro falhar por qualquer motivo, segue sem ele.
  begin
    select g.company_id into v_company from public.groups g where g.id = p_group_id;
    select m.* into v_msg from public.groups g join public.messages m on m.id = g.followup_message_id where g.id = p_group_id and not m.from_team;
    if v_company is not null and v_msg.id is not null and nullif(btrim(v_msg.body), '') is not null then
      insert into public.followup_feedback (company_id, group_id, message_id, kind, body, norm, created_by, created_by_name)
      values (v_company, p_group_id, v_msg.id, 'not_pending', btrim(v_msg.body), public.followup_norm(v_msg.body), auth.uid(), v_name);
    end if;
  exception when others then
    null;
  end;
  -- no log, uma linha clara em vez de "alterou o grupo: followup_..."
  perform set_config('app.activity_skip', 'on', true);
  update public.groups
     set followup_status = 'resolved', followup_kind = 'manual',
         followup_reason = 'Marcado como sem pendência', followup_excerpt = null, followup_trigger = null,
         followup_message_id = null, followup_since = null, followup_due_at = null,
         followup_actor = v_name, followup_updated_at = now(),
         followup_dismissed_at = now(), followup_dismissed_by = v_name
   where id = p_group_id;
  perform set_config('app.activity_skip', 'off', true);
  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary)
  select g.company_id, p.id, p.email, v_name, 'atendimento', 'alterou', 'groups', g.id::text,
         'Marcou a conversa do grupo ' || g.name || ' como sem pendência'
    from public.groups g, public.profiles p
   where g.id = p_group_id and p.id = auth.uid();
end;
$$;

create or replace function public.mark_group_answered(p_group_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_since   timestamptz;
  v_msg     public.messages;
  v_company uuid;
  v_name    text;
begin
  if not public.is_active_user() then
    raise exception 'not authorized';
  end if;
  select pending_since, company_id into v_since, v_company from public.groups where id = p_group_id;

  -- guarda o texto da mensagem que estava sem resposta (revisão e aprendizado); nunca impede a marcação
  begin
    select m.* into v_msg from public.groups g join public.messages m on m.id = g.pending_message_id
     where g.id = p_group_id and not m.from_team;
    if v_company is not null and v_msg.id is not null and nullif(btrim(v_msg.body), '') is not null then
      select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();
      insert into public.followup_feedback (company_id, group_id, message_id, kind, body, norm, created_by, created_by_name)
      values (v_company, p_group_id, v_msg.id, 'no_reply', btrim(v_msg.body), public.followup_norm(v_msg.body), auth.uid(), v_name);
    end if;
  exception when others then
    null;
  end;

  -- as mensagens que sustentam o "sem resposta" deixam de pedir resposta (senão um recálculo do grupo o traz de volta)
  if v_since is not null then
    update public.messages set opens_pending = false
     where group_id = p_group_id and not from_team and opens_pending and sent_at >= v_since;
  end if;

  update public.groups set pending_since = null, pending_message_id = null, pending_count = 0
   where id = p_group_id;
  update public.alerts set status = 'resolved', resolved_at = now()
   where group_id = p_group_id and type = 'no_response' and status <> 'resolved';
end;
$$;
grant execute on function public.mark_group_answered(uuid) to authenticated;
$mig0209$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0210_conversation_ai.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0210', $mig0210$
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
$mig0210$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0211_group_send_phase2.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0211', $mig0211$
-- Envio no grupo como no privado (fase 2).
--
--  * send_group_message: trava contra a mesma mensagem de texto da mesma pessoa em 8 segundos (p_allow_duplicate libera). A
--    versão antiga (6 parâmetros) sai para não haver duas com o mesmo nome.
--  * resend_group_message: "Reenviar" numa mensagem do grupo que o WhatsApp recusou (tique de erro, p_message_id) ou num envio que
--    nunca voltou do WhatsApp (mais de 5 minutos na fila como enviado, p_outgoing_id): cria um novo envio igual (mesmo texto, arquivo,
--    citação e assinatura) e esconde a mensagem antiga (ou tira o envio antigo da fila).
--  * Aviso rápido por Broadcast (canal privado `group:<id do grupo>`): o banco manda a linha alterada de mensagens e da fila de envio
--    para quem está com o grupo aberto, sem a checagem de permissão por usuário do postgres_changes. É só o aviso rápido: a tela
--    segue se recuperando sozinha. Mensagens antigas (importação de histórico) não avisam; falha ao avisar nunca atrapalha a gravação.

drop function if exists public.send_group_message(uuid, text, uuid, boolean, jsonb, text[]);

create or replace function public.send_group_message(
  p_group_id uuid, p_body text, p_quoted_message_id uuid default null, p_closes boolean default false, p_media jsonb default null,
  p_mentions text[] default null, p_allow_duplicate boolean default false
)
returns public.outgoing_messages
language plpgsql security definer set search_path = public
as $$
declare
  v_settings public.app_settings%rowtype;
  v_group    public.groups%rowtype;
  v_name     text;
  v_body     text := btrim(coalesce(p_body, ''));
  v_path     text;
  v_type     text := 'text';
  v_row      public.outgoing_messages;
  v_mentions text[] := coalesce(p_mentions, '{}');
begin
  if not public.is_active_user() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select * into v_settings from public.app_settings
   where company_id = (select company_id from public.groups where id = p_group_id);
  if not v_settings.reply_enabled then
    raise exception 'Responder pelo sistema está desligado. Um administrador pode ativar em Configurações › Geral.';
  end if;
  if v_settings.reply_allowed = 'admin' and not public.is_admin() then
    raise exception 'Só administradores podem responder pelo sistema.' using errcode = '42501';
  end if;

  select * into v_group from public.groups where id = p_group_id;
  if not found then
    raise exception 'Grupo não encontrado.';
  end if;
  if p_media is not null then
    v_path := p_media->>'path';
    v_type := coalesce(nullif(p_media->>'type', ''),
                       case when coalesce(p_media->>'mime', '') like 'audio/%' then 'audio' else 'document' end);
    if v_type not in ('image', 'video', 'audio', 'document', 'sticker') then
      raise exception 'Tipo de arquivo inválido.';
    end if;
    -- o arquivo precisa estar na pasta deste grupo (figurinha: ou na biblioteca de figurinhas da empresa)
    if v_path is null or not (v_path like v_group.company_id::text || '/' || v_group.id::text || '/%'
                              or (v_type = 'sticker' and v_path like v_group.company_id::text || '/stickers/%')) then
      raise exception 'Arquivo inválido.';
    end if;
    if v_type = 'sticker' then
      if coalesce((p_media->>'size')::bigint, 0) > 1024 * 1024 then
        raise exception 'A figurinha passa de 1 MB.';
      end if;
      v_body := '';
    elsif v_type = 'audio' then
      if coalesce((p_media->>'size')::bigint, 0) > 16 * 1024 * 1024 then
        raise exception 'O áudio passa de 16 MB.';
      end if;
      v_body := '';
    elsif coalesce((p_media->>'size')::bigint, 0) > 50 * 1024 * 1024 then
      raise exception 'O arquivo passa de 50 MB.';
    end if;
  elsif v_body = '' then
    raise exception 'Escreva a mensagem.';
  end if;
  if length(v_body) > 4000 then
    raise exception 'A mensagem passa de 4000 caracteres.';
  end if;
  if cardinality(v_mentions) > 50 then
    raise exception 'Marque no máximo 50 pessoas numa mensagem.';
  end if;
  if exists (select 1 from unnest(v_mentions) j where j !~ '^[0-9]{5,20}@(s\.whatsapp\.net|lid)$') then
    raise exception 'Menção inválida.';
  end if;
  if v_group.removed_at is not null then
    raise exception 'O número conectado não participa mais deste grupo.';
  end if;
  if not v_group.monitored then
    raise exception 'Ative o monitoramento do grupo para responder por aqui.';
  end if;
  if p_quoted_message_id is not null
     and not exists (select 1 from public.messages where id = p_quoted_message_id and group_id = p_group_id) then
    raise exception 'Mensagem citada não pertence a este grupo.';
  end if;

  -- trava contra envio repetido: a mesma mensagem de texto, da mesma pessoa, no mesmo grupo, nos últimos 8 segundos (clique duplo,
  -- duas abas, reenvio por achar que não foi). Quem quer repetir de propósito confirma na tela.
  if not coalesce(p_allow_duplicate, false) and p_media is null and v_body <> '' and exists (
       select 1 from public.outgoing_messages o
        where o.group_id = p_group_id and o.created_by = auth.uid() and o.body = v_body
          and coalesce(o.message_type, 'text') = 'text' and o.created_at > now() - interval '8 seconds') then
    raise exception 'Você acabou de enviar esta mesma mensagem.' using errcode = 'P0001', hint = 'duplicate';
  end if;

  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name
  from public.profiles where id = auth.uid();

  insert into public.outgoing_messages
    (group_id, instance_id, body, text_to_send, quoted_message_id, sender_name, created_by, closes_conversation,
     message_type, media_path, media_mime, media_size, media_name, voice, mentions)
  values
    (p_group_id, v_group.instance_id, v_body,
     case when v_type = 'audio' or (v_path is not null and v_body = '') then ''
          when v_settings.reply_sign_name then '*' || v_name || ':*' || E'\n' || v_body
          else v_body end,
     p_quoted_message_id, v_name, auth.uid(), coalesce(p_closes, false),
     v_type, v_path, p_media->>'mime', (p_media->>'size')::bigint, left(p_media->>'name', 200),
     v_type = 'audio' and coalesce((p_media->>'voice')::boolean, false), v_mentions)
  returning * into v_row;
  return v_row;
end;
$$;
revoke all on function public.send_group_message(uuid, text, uuid, boolean, jsonb, text[], boolean) from public, anon;
grant execute on function public.send_group_message(uuid, text, uuid, boolean, jsonb, text[], boolean) to authenticated;

create or replace function public.resend_group_message(p_message_id uuid default null, p_outgoing_id uuid default null)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_msg public.messages;
  v_out public.outgoing_messages;
  v_new uuid;
  v_group uuid;
begin
  if not public.is_active_user() then
    raise exception 'not authorized' using errcode = '42501';
  end if;

  if p_outgoing_id is not null then
    -- envio que o worker diz ter feito, mas a mensagem nunca voltou do WhatsApp (mais de 5 minutos): vai de novo e o antigo sai da fila
    select * into v_out from public.outgoing_messages o
     where o.id = p_outgoing_id and o.status = 'sent' and o.sent_at < now() - interval '5 minutes'
       and not exists (select 1 from public.messages m where m.group_id = o.group_id and m.wa_message_id = o.wa_message_id);
    if not found then
      raise exception 'Este envio não está sem confirmação.';
    end if;
  else
    select * into v_msg from public.messages where id = p_message_id and from_me and hidden_at is null and deleted_at is null
       and coalesce(wa_status, 0) < 2;
    if not found then
      raise exception 'Esta mensagem não está sem confirmação de entrega.';
    end if;
    if not (v_msg.group_id = any(public.visible_group_ids())) or not public.has_group_permission(v_msg.group_id, 'reply') then
      raise exception 'Você não pode responder neste grupo.' using errcode = '42501';
    end if;
    select * into v_out from public.outgoing_messages
     where group_id = v_msg.group_id and wa_message_id = v_msg.wa_message_id order by created_at desc limit 1;
    if not found then
      raise exception 'Esta mensagem foi enviada pelo celular; envie de novo por lá.';
    end if;
  end if;
  v_group := v_out.group_id;
  if not (v_group = any(public.visible_group_ids())) or not public.has_group_permission(v_group, 'reply') then
    raise exception 'Você não pode responder neste grupo.' using errcode = '42501';
  end if;

  insert into public.outgoing_messages
    (group_id, instance_id, body, text_to_send, quoted_message_id, sender_name, created_by, closes_conversation,
     message_type, media_path, media_mime, media_size, media_name, voice, mentions, forwarded, quoted_private_message_id)
  values
    (v_out.group_id, v_out.instance_id, v_out.body, v_out.text_to_send, v_out.quoted_message_id, v_out.sender_name, auth.uid(), false,
     v_out.message_type, v_out.media_path, v_out.media_mime, v_out.media_size, v_out.media_name, v_out.voice, v_out.mentions,
     v_out.forwarded, v_out.quoted_private_message_id)
  returning id into v_new;
  if p_outgoing_id is not null then
    delete from public.outgoing_messages where id = p_outgoing_id;
  else
    update public.messages set hidden_at = now() where id = v_msg.id;
  end if;
  return v_new;
end;
$$;
revoke all on function public.resend_group_message(uuid, uuid) from public, anon;
grant execute on function public.resend_group_message(uuid, uuid) to authenticated;

-- aviso rápido por Broadcast
create or replace function public.group_broadcast()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_row jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  v_group text := v_row->>'group_id';
begin
  if v_group is null then
    return null;
  end if;
  if tg_table_name = 'messages' then
    if tg_op = 'INSERT' and (v_row->>'sent_at')::timestamptz < now() - interval '10 minutes' then return null; end if;
    if tg_op = 'UPDATE' and (v_row->>'sent_at')::timestamptz < now() - interval '1 day' then return null; end if;
  end if;
  begin
    perform realtime.send(jsonb_build_object('table', tg_table_name, 'op', tg_op, 'row', v_row), 'chg', 'group:' || v_group, true);
  exception when others then
    null; -- o aviso é só um acelerador
  end;
  return null;
end;
$$;
revoke all on function public.group_broadcast() from public, anon, authenticated;

do $$
declare
  t text;
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then
    raise notice 'realtime.send não existe neste projeto: o aviso por Broadcast dos grupos fica desligado (a tela segue funcionando).';
    return;
  end if;
  foreach t in array array['messages', 'outgoing_messages'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_group_broadcast', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.group_broadcast()', t || '_group_broadcast', t);
  end loop;
end $$;

-- quem pode ouvir o canal de um grupo: quem vê esse grupo
do $$
begin
  if to_regclass('realtime.messages') is null then
    return;
  end if;
  execute 'drop policy if exists group_broadcast_read on realtime.messages';
  execute $p$
    create policy group_broadcast_read on realtime.messages for select to authenticated
    using (
      realtime.messages.extension = 'broadcast'
      and (select realtime.topic()) in (select 'group:' || g::text from unnest((select public.visible_group_ids())) g)
    )
  $p$;
end $$;
$mig0211$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0212_realtime_log_null_fix.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0212', $mig0212$
-- (0212) Registro das quedas do tempo real (0204): corrige o tempo fora do ar das quedas sem tempo informado.
-- O least() do Postgres ignora NULL, então "sem tempo" virava o teto (86400000 ms = 24 h) e o quadro mostrava "86400 s".
-- Agora sem tempo fica em branco, e as linhas já gravadas com o teto nesses tipos de evento voltam a ficar em branco
-- (só "voltou sozinho" e "voltou à aba" trazem tempo de verdade).

create or replace function public.log_realtime_event(p_channel text, p_event text, p_detail text default null, p_down_ms integer default null)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if auth.uid() is null or p_event not in ('error', 'timeout', 'closed', 'stale', 'recovered', 'resync_visible', 'resync_online') then
    return;
  end if;
  insert into public.realtime_client_log (company_id, user_id, channel, event, detail, down_ms)
  values (public.current_company_id(), auth.uid(), left(p_channel, 80), p_event, left(p_detail, 200),
          case when p_down_ms is null then null else least(greatest(p_down_ms, 0), 86400000) end);
  if random() < 0.01 then
    delete from public.realtime_client_log where created_at < now() - interval '14 days';
  end if;
end;
$$;
grant execute on function public.log_realtime_event(text, text, text, integer) to authenticated;

update public.realtime_client_log set down_ms = null
 where down_ms = 86400000 and event in ('error', 'timeout', 'closed', 'stale', 'resync_online');
$mig0212$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0213_search_private_chats.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0213', $mig0213$
-- Pesquisa de conversas privadas pelo nome ou telefone, no banco: acha também as conversas que a tela não carregou (finalizadas,
-- mais antigas que as 300 abertas mais recentes) e ignora acento ("jose" acha "José") e o 9 do celular brasileiro.
-- Respeita as regras de leitura de private_chats (security invoker): cada pessoa só recebe o que já poderia ler.

create or replace function public.search_private_chats(p_term text, p_limit integer default 100)
returns setof public.private_chats
language sql stable security invoker set search_path = public
as $$
  with t as (
    select
      btrim(public.followup_norm(p_term)) as words,
      regexp_replace(coalesce(p_term, ''), '\D', '', 'g') as d
  ), k as (
    select words, d,
           -- o número digitado sem o 9 do celular (55 + DDD + 9 + 8 dígitos ou DDD + 9 + 8 dígitos)
           regexp_replace(d, '^(55)?(\d{2})9(\d{8})$', '\1\2\3') as d2
      from t
  )
  select c.*
    from public.private_chats c, k
   where (
           length(k.words) >= 2 and k.words ~ '[a-z]'   -- só números: vale a busca por telefone, abaixo
           and not exists (
             -- cada palavra digitada precisa aparecer no nome ou no telefone da conversa
             select 1 from unnest(string_to_array(k.words, ' ')) w
              where w <> '' and position(w in public.followup_norm(coalesce(c.name, '') || ' ' || coalesce(c.phone, ''))) = 0
           )
         )
      or (
           length(k.d) >= 3
           and (
             regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') like '%' || k.d || '%'
             or regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') like '%' || k.d2 || '%'
             or public.phone_key(c.phone) like '%' || k.d2 || '%'
           )
         )
   order by c.last_message_at desc nulls last
   limit least(greatest(coalesce(p_limit, 100), 1), 300)
$$;
revoke all on function public.search_private_chats(text, integer) from public, anon;
grant execute on function public.search_private_chats(text, integer) to authenticated;
$mig0213$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0214_realtime_log_details.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0214', $mig0214$
-- Quadro "Conexão do tempo real": o motivo das quedas.
-- O navegador já grava o texto do erro (detail) em realtime_client_log, mas o resumo só mostrava contagens. Esta função resume
-- as quedas (erro, canal que não respondeu, fechado, parado) pelo motivo, para dar para ver o que mais derruba a conexão.
-- O detalhe traz a mensagem do erro e o contexto do navegador (aba oculta ou visível, sem internet, token vencido).
create or replace function public.realtime_client_log_details(p_hours integer default 24)
returns table (event text, detail text, n integer, users integer, channels text)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores veem o registro.' using errcode = '42501';
  end if;
  return query
  select l.event, coalesce(nullif(btrim(l.detail), ''), '(sem detalhe)'), count(*)::integer, count(distinct l.user_id)::integer,
         (array_agg(distinct l.channel order by l.channel))[1:4]::text
    from public.realtime_client_log l
   where l.company_id = public.current_company_id()
     and l.created_at >= now() - make_interval(hours => greatest(p_hours, 1))
     and l.event in ('error', 'timeout', 'closed', 'stale')
   group by l.event, coalesce(nullif(btrim(l.detail), ''), '(sem detalhe)')
   order by count(*) desc
   limit 20;
end;
$$;
revoke all on function public.realtime_client_log_details(integer) from public, anon;
grant execute on function public.realtime_client_log_details(integer) to authenticated;
$mig0214$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0215_app_broadcast.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0215', $mig0215$
-- Aviso rápido das telas (contadores, alertas, configurações) por Broadcast do Supabase, no canal privado 'app:<empresa>'.
--
-- O canal 'app-realtime' de todas as telas ouvia sete tabelas por postgres_changes. Esse aviso passa pela checagem de permissão
-- do banco para cada pessoa conectada a cada mudança (a 0205 já registra que chegou a levar mais de 10 s com muita gente), e a
-- tabela groups muda o tempo todo por causa do worker. Aqui o próprio banco manda um aviso mínimo por Broadcast: só a tabela e a
-- operação, sem nenhum dado da linha (a tela só precisa saber que algo mudou para atualizar os contadores).
--   * Atualização que não muda nada (o worker regrava a mesma linha) não avisa.
--   * Falha ao avisar nunca atrapalha a gravação.
--   * Só quem é usuário ativo da empresa ouve o canal da própria empresa.

create or replace function public.app_broadcast()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_company uuid;
begin
  if tg_op = 'DELETE' then
    v_company := old.company_id;
  else
    v_company := new.company_id;
  end if;
  if v_company is null then
    return null;
  end if;
  begin
    perform realtime.send(jsonb_build_object('table', tg_table_name, 'op', tg_op), 'chg', 'app:' || v_company::text, true);
  exception when others then
    null; -- o aviso é só um acelerador
  end;
  return null;
end;
$$;
revoke all on function public.app_broadcast() from public, anon, authenticated;

do $$
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then
    raise notice 'realtime.send não existe neste projeto: o aviso por Broadcast fica desligado (as telas se atualizam a cada minuto).';
    return;
  end if;
  -- as mesmas mudanças que o canal ouvia por postgres_changes
  drop trigger if exists alerts_app_broadcast on public.alerts;
  create trigger alerts_app_broadcast after insert on public.alerts
    for each row execute function public.app_broadcast();
  drop trigger if exists groups_app_broadcast on public.groups;
  create trigger groups_app_broadcast after update on public.groups
    for each row when (old.* is distinct from new.*) execute function public.app_broadcast();
  drop trigger if exists app_settings_app_broadcast on public.app_settings;
  create trigger app_settings_app_broadcast after update on public.app_settings
    for each row when (old.* is distinct from new.*) execute function public.app_broadcast();
  drop trigger if exists company_indicators_app_broadcast on public.company_indicators;
  create trigger company_indicators_app_broadcast after insert or update or delete on public.company_indicators
    for each row execute function public.app_broadcast();
  drop trigger if exists company_indicator_blocks_app_broadcast on public.company_indicator_blocks;
  create trigger company_indicator_blocks_app_broadcast after insert or update or delete on public.company_indicator_blocks
    for each row execute function public.app_broadcast();
  drop trigger if exists holidays_app_broadcast on public.holidays;
  create trigger holidays_app_broadcast after insert or update or delete on public.holidays
    for each row execute function public.app_broadcast();
  drop trigger if exists demands_app_broadcast on public.demands;
  create trigger demands_app_broadcast after insert or update or delete on public.demands
    for each row execute function public.app_broadcast();
end $$;

-- quem pode ouvir o canal: usuário ativo, só o da própria empresa
do $$
begin
  if to_regclass('realtime.messages') is null then
    return;
  end if;
  execute 'drop policy if exists app_broadcast_read on realtime.messages';
  execute $p$
    create policy app_broadcast_read on realtime.messages for select to authenticated
    using (
      realtime.messages.extension = 'broadcast'
      and (select public.is_active_user())
      and (select realtime.topic()) = 'app:' || (select public.current_company_id())::text
    )
  $p$;
end $$;
$mig0215$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0216_pending_daily_summary.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0216', $mig0216$
-- =====================================================================
-- Resumo diário dos grupos pendentes no WhatsApp da equipe.
--
--  * No fim do dia (horário escolhido em Configurações › Avisos
--    automáticos) cada pessoa recebe, no WhatsApp dela, a lista dos grupos
--    que ainda aguardam resposta e o link da tela "Aguardando resposta".
--  * Cada pessoa recebe só os grupos que ela enxerga (os mesmos da tela:
--    administrador e setor Geral veem todos; os demais, os do setor e os
--    em que são responsáveis). Quem não tem pendência não recebe nada.
--  * Usa a mesma fila dos outros avisos da equipe (0106); o worker chama
--    queue_pending_daily() a cada minuto. Um resumo por pessoa por dia, só
--    na janela de 2 horas a partir do horário escolhido.
--  * Começa desligado.
-- =====================================================================

alter table public.app_settings
  add column if not exists pending_daily_whats boolean not null default false,
  add column if not exists pending_daily_whats_template text,
  add column if not exists pending_daily_whats_time text not null default '18:00';
alter table public.app_settings drop constraint if exists app_settings_pending_daily_time_chk;
alter table public.app_settings add constraint app_settings_pending_daily_time_chk
  check (pending_daily_whats_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');

-- "5h 20min", "45min"
create or replace function public.pending_wait_label(p_since timestamptz)
returns text language sql stable set search_path = public as $$
  select case
    when m >= 60 then (m / 60)::text || 'h' || case when m % 60 > 0 then ' ' || (m % 60)::text || 'min' else '' end
    else m::text || 'min'
  end
  from (select greatest(0, floor(extract(epoch from (now() - p_since)) / 60))::int as m) x
$$;
revoke all on function public.pending_wait_label(timestamptz) from public, anon, authenticated;

-- o worker chama a cada minuto; devolve quantos resumos entraram na fila
create or replace function public.queue_pending_daily()
returns int language plpgsql security definer set search_path = public as $$
declare
  s record;
  u record;
  v_tz text;
  v_local timestamp;
  v_start timestamp;
  v_day text;
  v_ids uuid[];
  v_total int;
  v_overdue int;
  v_list text;
  v_body text;
  v_count int := 0;
  c_max constant int := 15;
begin
  for s in select * from public.app_settings where pending_daily_whats loop
    v_tz := coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo');
    v_local := now() at time zone v_tz;
    v_start := v_local::date + s.pending_daily_whats_time::time;
    continue when v_local < v_start or v_local >= v_start + interval '2 hours';
    v_day := to_char(v_local, 'YYYY-MM-DD');

    for u in
      select p.id from public.profiles p
       where p.company_id = s.company_id and p.active
         and public.user_whatsapp_phone(p.id) is not null
         and not exists (select 1 from public.team_whatsapp_queue q
                          where q.dedupe_key = 'pending-daily:' || s.company_id || ':' || v_day || ':' || p.id)
    loop
      -- os grupos que esta pessoa enxerga: as regras de visible_group_ids() usam o usuário da sessão
      perform set_config('request.jwt.claim.sub', u.id::text, true);
      perform set_config('request.jwt.claims', json_build_object('sub', u.id)::text, true);
      v_ids := public.visible_group_ids();

      select count(*), count(*) filter (where (now() - g.pending_since) > make_interval(mins => coalesce(g.sla_minutes, s.default_sla_minutes)))
        into v_total, v_overdue
        from public.groups g
       where g.id = any(v_ids) and g.company_id = s.company_id
         and g.monitored and g.removed_at is null and g.pending_since is not null;
      continue when v_total = 0;

      select string_agg(x.line, E'\n' order by x.since)
        into v_list
        from (
          select g.pending_since as since,
                 '• *' || g.name || '* — ' || g.pending_count || ' msg, há ' || public.pending_wait_label(g.pending_since)
                   || case when (now() - g.pending_since) > make_interval(mins => coalesce(g.sla_minutes, s.default_sla_minutes)) then ' 🔴' else '' end as line
            from public.groups g
           where g.id = any(v_ids) and g.company_id = s.company_id
             and g.monitored and g.removed_at is null and g.pending_since is not null
           order by g.pending_since
           limit c_max
        ) x;
      if v_total > c_max then
        v_list := v_list || E'\n… e mais ' || (v_total - c_max) || ' grupo(s)';
      end if;

      v_body := replace(replace(replace(replace(
        coalesce(nullif(btrim(s.pending_daily_whats_template), ''),
                 E'🌙 *Pendências do dia*\n{total} grupo(s) ainda aguardando resposta{fora_sla}:\n\n{grupos}\n\nVer no painel: {link}'),
        '{total}', v_total::text),
        '{fora_sla}', case when v_overdue > 0 then ' (' || v_overdue || ' fora do SLA)' else '' end),
        '{grupos}', v_list),
        '{data}', to_char(v_local, 'DD/MM/YYYY'));

      perform public.queue_team_whatsapp(s.company_id, u.id, v_body, '/pending', 'pending-daily:' || s.company_id || ':' || v_day || ':' || u.id);
      v_count := v_count + 1;
    end loop;
  end loop;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v_count;
end;
$$;
revoke all on function public.queue_pending_daily() from public, anon, authenticated;
grant execute on function public.queue_pending_daily() to service_role;
$mig0216$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0217_pending_daily_phones.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0217', $mig0217$
-- =====================================================================
-- Resumo diário de pendências: números escolhidos.
--
--  * Além da equipe (cada pessoa com os grupos que enxerga), o resumo pode ir
--    para números digitados em Configurações › Avisos automáticos — um ou
--    vários, mesmo de quem não usa o sistema. Esses números recebem o resumo
--    com todos os grupos pendentes da empresa.
--  * "Enviar para a equipe" liga/desliga o envio individual (padrão: ligado,
--    como já era).
--  * Substitui queue_pending_daily() da 0216 (mesmas regras de janela e de
--    um resumo por destinatário por dia).
-- =====================================================================

alter table public.app_settings
  add column if not exists pending_daily_whats_phones text[] not null default '{}',
  add column if not exists pending_daily_whats_team boolean not null default true;

-- número só com dígitos, com 55 no Brasil; nulo se não parecer um telefone
create or replace function public.normalize_whats_phone(p text)
returns text language sql immutable set search_path = public as $$
  select case when length(d) between 10 and 11 then '55' || d
              when length(d) between 12 and 15 then d end
    from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
$$;
revoke all on function public.normalize_whats_phone(text) from public, anon, authenticated;

-- texto do resumo para um conjunto de grupos; nulo se não há pendência
create or replace function public.pending_daily_body(s public.app_settings, p_ids uuid[], p_local timestamp)
returns text language plpgsql stable security definer set search_path = public as $$
declare
  v_total int;
  v_overdue int;
  v_list text;
  c_max constant int := 15;
begin
  select count(*), count(*) filter (where (now() - g.pending_since) > make_interval(mins => coalesce(g.sla_minutes, s.default_sla_minutes)))
    into v_total, v_overdue
    from public.groups g
   where g.id = any(p_ids) and g.company_id = s.company_id
     and g.monitored and g.removed_at is null and g.pending_since is not null;
  if v_total = 0 then
    return null;
  end if;

  select string_agg(x.line, E'\n' order by x.since)
    into v_list
    from (
      select g.pending_since as since,
             '• *' || g.name || '* — ' || g.pending_count || ' msg, há ' || public.pending_wait_label(g.pending_since)
               || case when (now() - g.pending_since) > make_interval(mins => coalesce(g.sla_minutes, s.default_sla_minutes)) then ' 🔴' else '' end as line
        from public.groups g
       where g.id = any(p_ids) and g.company_id = s.company_id
         and g.monitored and g.removed_at is null and g.pending_since is not null
       order by g.pending_since
       limit c_max
    ) x;
  if v_total > c_max then
    v_list := v_list || E'\n… e mais ' || (v_total - c_max) || ' grupo(s)';
  end if;

  return replace(replace(replace(replace(
    coalesce(nullif(btrim(s.pending_daily_whats_template), ''),
             E'🌙 *Pendências do dia*\n{total} grupo(s) ainda aguardando resposta{fora_sla}:\n\n{grupos}\n\nVer no painel: {link}'),
    '{total}', v_total::text),
    '{fora_sla}', case when v_overdue > 0 then ' (' || v_overdue || ' fora do SLA)' else '' end),
    '{grupos}', v_list),
    '{data}', to_char(p_local, 'DD/MM/YYYY'));
end;
$$;
revoke all on function public.pending_daily_body(public.app_settings, uuid[], timestamp) from public, anon, authenticated;

-- o worker chama a cada minuto; devolve quantos resumos entraram na fila
create or replace function public.queue_pending_daily()
returns int language plpgsql security definer set search_path = public as $$
declare
  s public.app_settings%rowtype;
  u record;
  v_tz text;
  v_local timestamp;
  v_start timestamp;
  v_day text;
  v_body text;
  v_phone text;
  v_key text;
  v_count int := 0;
begin
  for s in select * from public.app_settings where pending_daily_whats loop
    v_tz := coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo');
    v_local := now() at time zone v_tz;
    v_start := v_local::date + s.pending_daily_whats_time::time;
    continue when v_local < v_start or v_local >= v_start + interval '2 hours';
    v_day := to_char(v_local, 'YYYY-MM-DD');

    -- a equipe: cada pessoa com os grupos que enxerga (visible_group_ids() usa o usuário da sessão)
    if s.pending_daily_whats_team then
      for u in
        select p.id from public.profiles p
         where p.company_id = s.company_id and p.active
           and public.user_whatsapp_phone(p.id) is not null
           and not exists (select 1 from public.team_whatsapp_queue q
                            where q.dedupe_key = 'pending-daily:' || s.company_id || ':' || v_day || ':' || p.id)
      loop
        perform set_config('request.jwt.claim.sub', u.id::text, true);
        perform set_config('request.jwt.claims', json_build_object('sub', u.id)::text, true);
        v_body := public.pending_daily_body(s, public.visible_group_ids(), v_local);
        if v_body is not null then
          perform public.queue_team_whatsapp(s.company_id, u.id, v_body, '/pending', 'pending-daily:' || s.company_id || ':' || v_day || ':' || u.id);
          v_count := v_count + 1;
        end if;
      end loop;
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claims', '', true);
    end if;

    -- os números escolhidos: todos os grupos pendentes da empresa
    if coalesce(array_length(s.pending_daily_whats_phones, 1), 0) > 0 then
      v_body := public.pending_daily_body(s, array(select g.id from public.groups g where g.company_id = s.company_id), v_local);
      if v_body is not null then
        for v_phone in select distinct public.normalize_whats_phone(x) from unnest(s.pending_daily_whats_phones) x loop
          continue when v_phone is null;
          v_key := 'pending-daily:' || s.company_id || ':' || v_day || ':tel:' || v_phone;
          insert into public.team_whatsapp_queue (company_id, user_id, phone, body, link_path, dedupe_key)
          values (s.company_id, null, v_phone, left(v_body, 4000), '/pending', v_key)
          on conflict (dedupe_key) do nothing;
          if found then
            v_count := v_count + 1;
          end if;
        end loop;
      end if;
    end if;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.queue_pending_daily() from public, anon, authenticated;
grant execute on function public.queue_pending_daily() to service_role;
$mig0217$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0218_pending_daily_test.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0218', $mig0218$
-- =====================================================================
-- Resumo diário de pendências: botão "Testar agora".
--
--  * Só administrador. Manda agora, sem esperar o horário e sem a trava de
--    um por dia, o resumo (com o texto e os números já salvos) para quem
--    clicou — com os grupos que ele enxerga — e para os números digitados
--    (todos os grupos pendentes). A equipe não recebe o teste.
--  * Entra na mesma fila dos outros avisos (0106); o texto começa com
--    "🧪 Teste". Devolve quantos foram para a fila e quantos grupos há.
-- =====================================================================

create or replace function public.send_pending_daily_test()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.app_settings%rowtype;
  v_local timestamp;
  v_body text;
  v_all text;
  v_phone text;
  v_stamp text := floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text;
  v_queued int := 0;
  v_groups int;
begin
  if not public.is_admin() then
    raise exception 'Só administradores testam o resumo.' using errcode = '42501';
  end if;
  select * into s from public.app_settings where company_id = public.current_company_id();
  if s.company_id is null then
    raise exception 'Configurações não encontradas.';
  end if;
  v_local := now() at time zone coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo');

  select count(*) into v_groups from public.groups g
   where g.company_id = s.company_id and g.monitored and g.removed_at is null and g.pending_since is not null;
  if v_groups = 0 then
    return jsonb_build_object('queued', 0, 'groups', 0);
  end if;

  -- quem clicou (precisa de telefone no perfil ou na equipe)
  v_body := public.pending_daily_body(s, public.visible_group_ids(), v_local);
  if v_body is not null and public.user_whatsapp_phone(auth.uid()) is not null then
    perform public.queue_team_whatsapp(s.company_id, auth.uid(), E'🧪 *Teste*\n' || v_body, '/pending', 'pending-daily-test:' || auth.uid() || ':' || v_stamp);
    v_queued := v_queued + 1;
  end if;

  -- os números digitados
  v_all := public.pending_daily_body(s, array(select g.id from public.groups g where g.company_id = s.company_id), v_local);
  if v_all is not null then
    for v_phone in select distinct public.normalize_whats_phone(x) from unnest(s.pending_daily_whats_phones) x loop
      continue when v_phone is null;
      insert into public.team_whatsapp_queue (company_id, user_id, phone, body, link_path, dedupe_key)
      values (s.company_id, null, v_phone, left(E'🧪 *Teste*\n' || v_all, 4000), '/pending', 'pending-daily-test:tel:' || v_phone || ':' || v_stamp)
      on conflict (dedupe_key) do nothing;
      v_queued := v_queued + 1;
    end loop;
  end if;
  return jsonb_build_object('queued', v_queued, 'groups', v_groups);
end;
$$;
revoke all on function public.send_pending_daily_test() from public, anon;
grant execute on function public.send_pending_daily_test() to authenticated;
$mig0218$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0219_pending_daily_dedupe.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0219', $mig0219$
-- =====================================================================
-- Resumo diário de pendências: sem a quantidade de mensagens e sem repetir
-- o mesmo grupo.
--
--  * A linha de cada grupo traz só o tempo sem resposta ("há 5h 20min").
--  * O mesmo grupo do WhatsApp aparece uma vez por número conectado que
--    participa dele (ex.: Cível e Trabalhista, veja a 0166). No resumo ele
--    entra uma vez só, com o maior tempo de espera entre as cópias, e conta
--    uma vez no total.
--  * Substitui pending_daily_body() da 0217.
-- =====================================================================

create or replace function public.pending_daily_body(s public.app_settings, p_ids uuid[], p_local timestamp)
returns text language plpgsql stable security definer set search_path = public as $$
declare
  v_total int;
  v_overdue int;
  v_list text;
  c_max constant int := 15;
begin
  -- uma linha por grupo do WhatsApp (mesmo jid = cópias em números diferentes): a espera mais antiga
  with p as (
    select x.name, x.pending_since as since,
           (now() - x.pending_since) > make_interval(mins => coalesce(x.sla_minutes, s.default_sla_minutes)) as late
      from (
        select distinct on (coalesce(g.jid, g.id::text)) g.name, g.pending_since, g.sla_minutes
          from public.groups g
         where g.id = any(p_ids) and g.company_id = s.company_id
           and g.monitored and g.removed_at is null and g.pending_since is not null
         order by coalesce(g.jid, g.id::text), g.pending_since
      ) x
  )
  select count(*), count(*) filter (where late),
         (select string_agg(l.line, E'\n' order by l.since)
            from (select r.since, '• *' || r.name || '* — há ' || public.pending_wait_label(r.since) || case when r.late then ' 🔴' else '' end as line
                    from p r order by r.since limit c_max) l)
    into v_total, v_overdue, v_list
    from p;
  if v_total = 0 then
    return null;
  end if;
  if v_total > c_max then
    v_list := v_list || E'\n… e mais ' || (v_total - c_max) || ' grupo(s)';
  end if;

  return replace(replace(replace(replace(
    coalesce(nullif(btrim(s.pending_daily_whats_template), ''),
             E'🌙 *Pendências do dia*\n{total} grupo(s) ainda aguardando resposta{fora_sla}:\n\n{grupos}\n\nVer no painel: {link}'),
    '{total}', v_total::text),
    '{fora_sla}', case when v_overdue > 0 then ' (' || v_overdue || ' fora do SLA)' else '' end),
    '{grupos}', v_list),
    '{data}', to_char(p_local, 'DD/MM/YYYY'));
end;
$$;
revoke all on function public.pending_daily_body(public.app_settings, uuid[], timestamp) from public, anon, authenticated;
$mig0219$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0220_pending_daily_groups_times.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0220', $mig0220$
-- =====================================================================
-- Resumo diário de pendências: vários horários e grupos de destino.
--
--  * Horários: em vez de um só, até 6 por dia (pending_daily_whats_times,
--    "HH:MM"). Cada horário vale da hora marcada até 2 horas depois ou até
--    o próximo horário, o que vier antes; cada destinatário recebe um
--    resumo por horário. A coluna antiga pending_daily_whats_time fica,
--    espelhando o primeiro horário.
--  * Grupos: o resumo também pode ir para um ou mais grupos do WhatsApp
--    (pending_daily_whats_group_ids), com todos os grupos pendentes da
--    empresa. Sai pelo número conectado que participa do grupo escolhido,
--    como o aviso de alertas fora do expediente (0139).
--  * A fila de avisos da equipe (0106) ganha group_id; o worker envia ao
--    grupo quando ele está preenchido (phone fica vazio).
--  * Substitui queue_pending_daily() (0217) e send_pending_daily_test()
--    (0218): o "Testar agora" também vai para os grupos escolhidos.
-- =====================================================================

create or replace function public.pending_daily_times_ok(p text[])
returns boolean language sql immutable as $$
  select cardinality(p) between 1 and 6 and not exists (select 1 from unnest(p) t where t is null or t !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
$$;

alter table public.app_settings
  add column if not exists pending_daily_whats_times text[] not null default array['18:00'],
  add column if not exists pending_daily_whats_group_ids uuid[] not null default '{}';
update public.app_settings set pending_daily_whats_times = array[pending_daily_whats_time]
 where pending_daily_whats_times = array['18:00'] and pending_daily_whats_time <> '18:00';
alter table public.app_settings drop constraint if exists app_settings_pending_daily_times_chk;
alter table public.app_settings add constraint app_settings_pending_daily_times_chk
  check (public.pending_daily_times_ok(pending_daily_whats_times));

alter table public.team_whatsapp_queue
  add column if not exists group_id uuid references public.groups(id) on delete cascade;
alter table public.team_whatsapp_queue alter column phone drop not null;

-- o horário em vigor agora (o início, "HH:MM"), ou nulo
create or replace function public.pending_daily_slot(p_times text[], p_local timestamp)
returns text language sql immutable set search_path = public as $$
  select x.t
    from (select t, lead(t) over (order by t) as nxt from (select distinct unnest(p_times) as t) d) x
   where p_local >= p_local::date + x.t::time
     and p_local < least(p_local::date + x.t::time + interval '2 hours',
                         coalesce(p_local::date + x.nxt::time, 'infinity'::timestamp))
   limit 1
$$;

create or replace function public.queue_pending_daily()
returns int language plpgsql security definer set search_path = public as $$
declare
  s public.app_settings%rowtype;
  u record;
  v_gid uuid;
  v_tz text;
  v_local timestamp;
  v_slot text;
  v_day text;
  v_body text;
  v_phone text;
  v_key text;
  v_count int := 0;
begin
  for s in select * from public.app_settings where pending_daily_whats loop
    v_tz := coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo');
    v_local := now() at time zone v_tz;
    v_slot := public.pending_daily_slot(s.pending_daily_whats_times, v_local);
    continue when v_slot is null;
    v_day := to_char(v_local, 'YYYY-MM-DD') || ':' || v_slot;

    -- a equipe: cada pessoa com os grupos que enxerga (visible_group_ids() usa o usuário da sessão)
    if s.pending_daily_whats_team then
      for u in
        select p.id from public.profiles p
         where p.company_id = s.company_id and p.active
           and public.user_whatsapp_phone(p.id) is not null
           and not exists (select 1 from public.team_whatsapp_queue q
                            where q.dedupe_key = 'pending-daily:' || s.company_id || ':' || v_day || ':' || p.id)
      loop
        perform set_config('request.jwt.claim.sub', u.id::text, true);
        perform set_config('request.jwt.claims', json_build_object('sub', u.id)::text, true);
        v_body := public.pending_daily_body(s, public.visible_group_ids(), v_local);
        if v_body is not null then
          perform public.queue_team_whatsapp(s.company_id, u.id, v_body, '/pending', 'pending-daily:' || s.company_id || ':' || v_day || ':' || u.id);
          v_count := v_count + 1;
        end if;
      end loop;
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claims', '', true);
    end if;

    -- números e grupos escolhidos: todos os grupos pendentes da empresa
    if coalesce(array_length(s.pending_daily_whats_phones, 1), 0) > 0 or coalesce(array_length(s.pending_daily_whats_group_ids, 1), 0) > 0 then
      v_body := public.pending_daily_body(s, array(select g.id from public.groups g where g.company_id = s.company_id), v_local);
      if v_body is not null then
        for v_phone in select distinct public.normalize_whats_phone(x) from unnest(s.pending_daily_whats_phones) x loop
          continue when v_phone is null;
          insert into public.team_whatsapp_queue (company_id, user_id, phone, body, link_path, dedupe_key)
          values (s.company_id, null, v_phone, left(v_body, 4000), '/pending', 'pending-daily:' || s.company_id || ':' || v_day || ':tel:' || v_phone)
          on conflict (dedupe_key) do nothing;
          if found then
            v_count := v_count + 1;
          end if;
        end loop;
        for v_gid in
          select g.id from public.groups g
           where g.id = any(s.pending_daily_whats_group_ids) and g.company_id = s.company_id and g.removed_at is null
        loop
          insert into public.team_whatsapp_queue (company_id, user_id, phone, group_id, body, link_path, dedupe_key)
          values (s.company_id, null, null, v_gid, left(v_body, 4000), '/pending', 'pending-daily:' || s.company_id || ':' || v_day || ':grp:' || v_gid)
          on conflict (dedupe_key) do nothing;
          if found then
            v_count := v_count + 1;
          end if;
        end loop;
      end if;
    end if;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.queue_pending_daily() from public, anon, authenticated;
grant execute on function public.queue_pending_daily() to service_role;

create or replace function public.send_pending_daily_test()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.app_settings%rowtype;
  v_local timestamp;
  v_body text;
  v_all text;
  v_phone text;
  v_gid uuid;
  v_stamp text := floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text;
  v_queued int := 0;
  v_groups int;
begin
  if not public.is_admin() then
    raise exception 'Só administradores testam o resumo.' using errcode = '42501';
  end if;
  select * into s from public.app_settings where company_id = public.current_company_id();
  if s.company_id is null then
    raise exception 'Configurações não encontradas.';
  end if;
  v_local := now() at time zone coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo');

  select count(*) into v_groups from public.groups g
   where g.company_id = s.company_id and g.monitored and g.removed_at is null and g.pending_since is not null;
  if v_groups = 0 then
    return jsonb_build_object('queued', 0, 'groups', 0);
  end if;

  -- quem clicou (precisa de telefone no perfil ou na equipe)
  v_body := public.pending_daily_body(s, public.visible_group_ids(), v_local);
  if v_body is not null and public.user_whatsapp_phone(auth.uid()) is not null then
    perform public.queue_team_whatsapp(s.company_id, auth.uid(), E'🧪 *Teste*\n' || v_body, '/pending', 'pending-daily-test:' || auth.uid() || ':' || v_stamp);
    v_queued := v_queued + 1;
  end if;

  -- os números e os grupos escolhidos
  v_all := public.pending_daily_body(s, array(select g.id from public.groups g where g.company_id = s.company_id), v_local);
  if v_all is not null then
    for v_phone in select distinct public.normalize_whats_phone(x) from unnest(s.pending_daily_whats_phones) x loop
      continue when v_phone is null;
      insert into public.team_whatsapp_queue (company_id, user_id, phone, body, link_path, dedupe_key)
      values (s.company_id, null, v_phone, left(E'🧪 *Teste*\n' || v_all, 4000), '/pending', 'pending-daily-test:tel:' || v_phone || ':' || v_stamp)
      on conflict (dedupe_key) do nothing;
      v_queued := v_queued + 1;
    end loop;
    for v_gid in
      select g.id from public.groups g
       where g.id = any(s.pending_daily_whats_group_ids) and g.company_id = s.company_id and g.removed_at is null
    loop
      insert into public.team_whatsapp_queue (company_id, user_id, phone, group_id, body, link_path, dedupe_key)
      values (s.company_id, null, null, v_gid, left(E'🧪 *Teste*\n' || v_all, 4000), '/pending', 'pending-daily-test:grp:' || v_gid || ':' || v_stamp)
      on conflict (dedupe_key) do nothing;
      v_queued := v_queued + 1;
    end loop;
  end if;
  return jsonb_build_object('queued', v_queued, 'groups', v_groups);
end;
$$;
revoke all on function public.send_pending_daily_test() from public, anon;
grant execute on function public.send_pending_daily_test() to authenticated;
$mig0220$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0221_pending_daily_instance_internal.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0221', $mig0221$
-- =====================================================================
-- Resumo diário de pendências: número que envia e só grupos internos.
--
--  * Número de envio: pending_daily_whats_instance_id escolhe por qual
--    número conectado o resumo sai para a equipe e para os números
--    digitados (vazio = o primeiro conectado, como antes). Com um número
--    escolhido, os grupos de destino são os dele. A fila de avisos (0106)
--    ganha instance_id; o worker envia por esse número e, se ele não está
--    conectado, o envio falha (não troca de número sozinho).
--  * Só grupos internos: um grupo é interno quando tem participantes e todos
--    são da equipe (Pessoas, pelo telefone ou identificador) ou números
--    conectados da empresa — nenhum cliente. internal_group_ids() lista;
--    pending_daily_group_options() entrega a lista à tela (administrador).
--    A conferência vale também na hora de enviar: um grupo que passou a ter
--    cliente deixa de receber o resumo.
--  * Substitui queue_pending_daily() e send_pending_daily_test() (0220); os
--    destinos (números e grupos) saem de pending_daily_targets().
-- =====================================================================

alter table public.app_settings
  add column if not exists pending_daily_whats_instance_id uuid references public.whatsapp_instances(id) on delete set null;
alter table public.team_whatsapp_queue
  add column if not exists instance_id uuid references public.whatsapp_instances(id) on delete set null;

-- grupos internos da empresa: com participantes e só gente da equipe (ou os números conectados)
create or replace function public.internal_group_ids(p_company uuid)
returns setof uuid language sql stable security definer set search_path = public as $$
  select g.id
    from public.groups g
   where g.company_id = p_company and g.removed_at is null
     and exists (select 1 from public.group_participants gp where gp.group_id = g.id and gp.left_at is null)
     and not exists (
       select 1 from public.group_participants gp
        where gp.group_id = g.id and gp.left_at is null
          and not exists (
            select 1 from public.team_members t
             where t.company_id = g.company_id and t.active
               and (t.jid in (gp.jid, gp.lid)
                    or (gp.phone is not null and regexp_replace(coalesce(t.phone, ''), '\D', '', 'g') = regexp_replace(gp.phone, '\D', '', 'g')))
          )
          and not exists (
            select 1 from public.whatsapp_instances w
             where w.company_id = g.company_id and gp.phone is not null
               and regexp_replace(coalesce(w.phone, ''), '\D', '', 'g') = regexp_replace(gp.phone, '\D', '', 'g')
          )
     )
$$;
revoke all on function public.internal_group_ids(uuid) from public, anon, authenticated;

-- a lista de grupos que a tela oferece como destino
create or replace function public.pending_daily_group_options()
returns table (id uuid, name text, instance_id uuid) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores configuram o resumo.' using errcode = '42501';
  end if;
  return query
    select g.id, g.name, g.instance_id
      from public.groups g
     where g.id in (select public.internal_group_ids(public.current_company_id()))
     order by g.name;
end;
$$;
revoke all on function public.pending_daily_group_options() from public, anon;
grant execute on function public.pending_daily_group_options() to authenticated;

-- números e grupos escolhidos (fora a equipe): só números válidos e grupos internos do número escolhido
create or replace function public.pending_daily_targets(s public.app_settings)
returns table (kind text, phone text, group_id uuid) language sql stable security definer set search_path = public as $$
  select 'tel'::text, n.p, null::uuid
    from (select distinct public.normalize_whats_phone(x) as p from unnest(s.pending_daily_whats_phones) x) n
   where n.p is not null
  union all
  select 'grp'::text, null::text, g.id
    from public.groups g
   where g.id = any(s.pending_daily_whats_group_ids) and g.company_id = s.company_id and g.removed_at is null
     and (s.pending_daily_whats_instance_id is null or g.instance_id = s.pending_daily_whats_instance_id)
     and g.id in (select public.internal_group_ids(s.company_id))
$$;
revoke all on function public.pending_daily_targets(public.app_settings) from public, anon, authenticated;

create or replace function public.queue_pending_daily()
returns int language plpgsql security definer set search_path = public as $$
declare
  s public.app_settings%rowtype;
  u record;
  t record;
  v_tz text;
  v_local timestamp;
  v_slot text;
  v_day text;
  v_body text;
  v_key text;
  v_count int := 0;
begin
  for s in select * from public.app_settings where pending_daily_whats loop
    v_tz := coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo');
    v_local := now() at time zone v_tz;
    v_slot := public.pending_daily_slot(s.pending_daily_whats_times, v_local);
    continue when v_slot is null;
    v_day := to_char(v_local, 'YYYY-MM-DD') || ':' || v_slot;

    -- a equipe: cada pessoa com os grupos que enxerga (visible_group_ids() usa o usuário da sessão)
    if s.pending_daily_whats_team then
      for u in
        select p.id from public.profiles p
         where p.company_id = s.company_id and p.active
           and public.user_whatsapp_phone(p.id) is not null
           and not exists (select 1 from public.team_whatsapp_queue q
                            where q.dedupe_key = 'pending-daily:' || s.company_id || ':' || v_day || ':' || p.id)
      loop
        perform set_config('request.jwt.claim.sub', u.id::text, true);
        perform set_config('request.jwt.claims', json_build_object('sub', u.id)::text, true);
        v_body := public.pending_daily_body(s, public.visible_group_ids(), v_local);
        if v_body is not null then
          v_key := 'pending-daily:' || s.company_id || ':' || v_day || ':' || u.id;
          perform public.queue_team_whatsapp(s.company_id, u.id, v_body, '/pending', v_key);
          update public.team_whatsapp_queue set instance_id = s.pending_daily_whats_instance_id where dedupe_key = v_key;
          v_count := v_count + 1;
        end if;
      end loop;
      perform set_config('request.jwt.claim.sub', '', true);
      perform set_config('request.jwt.claims', '', true);
    end if;

    -- números e grupos escolhidos: todos os grupos pendentes da empresa
    v_body := public.pending_daily_body(s, array(select g.id from public.groups g where g.company_id = s.company_id), v_local);
    if v_body is not null then
      for t in select * from public.pending_daily_targets(s) loop
        insert into public.team_whatsapp_queue (company_id, user_id, phone, group_id, instance_id, body, link_path, dedupe_key)
        values (s.company_id, null, t.phone, t.group_id, case when t.kind = 'tel' then s.pending_daily_whats_instance_id end,
                left(v_body, 4000), '/pending',
                'pending-daily:' || s.company_id || ':' || v_day || ':' || t.kind || ':' || coalesce(t.phone, t.group_id::text))
        on conflict (dedupe_key) do nothing;
        if found then
          v_count := v_count + 1;
        end if;
      end loop;
    end if;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.queue_pending_daily() from public, anon, authenticated;
grant execute on function public.queue_pending_daily() to service_role;

create or replace function public.send_pending_daily_test()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s public.app_settings%rowtype;
  t record;
  v_local timestamp;
  v_body text;
  v_all text;
  v_key text;
  v_stamp text := floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text;
  v_queued int := 0;
  v_groups int;
begin
  if not public.is_admin() then
    raise exception 'Só administradores testam o resumo.' using errcode = '42501';
  end if;
  select * into s from public.app_settings where company_id = public.current_company_id();
  if s.company_id is null then
    raise exception 'Configurações não encontradas.';
  end if;
  v_local := now() at time zone coalesce(nullif(s.timezone, ''), 'America/Sao_Paulo');

  select count(*) into v_groups from public.groups g
   where g.company_id = s.company_id and g.monitored and g.removed_at is null and g.pending_since is not null;
  if v_groups = 0 then
    return jsonb_build_object('queued', 0, 'groups', 0);
  end if;

  -- quem clicou (precisa de telefone no perfil ou na equipe)
  v_body := public.pending_daily_body(s, public.visible_group_ids(), v_local);
  if v_body is not null and public.user_whatsapp_phone(auth.uid()) is not null then
    v_key := 'pending-daily-test:' || auth.uid() || ':' || v_stamp;
    perform public.queue_team_whatsapp(s.company_id, auth.uid(), E'🧪 *Teste*\n' || v_body, '/pending', v_key);
    update public.team_whatsapp_queue set instance_id = s.pending_daily_whats_instance_id where dedupe_key = v_key;
    v_queued := v_queued + 1;
  end if;

  -- os números e os grupos escolhidos
  v_all := public.pending_daily_body(s, array(select g.id from public.groups g where g.company_id = s.company_id), v_local);
  if v_all is not null then
    for t in select * from public.pending_daily_targets(s) loop
      insert into public.team_whatsapp_queue (company_id, user_id, phone, group_id, instance_id, body, link_path, dedupe_key)
      values (s.company_id, null, t.phone, t.group_id, case when t.kind = 'tel' then s.pending_daily_whats_instance_id end,
              left(E'🧪 *Teste*\n' || v_all, 4000), '/pending',
              'pending-daily-test:' || t.kind || ':' || coalesce(t.phone, t.group_id::text) || ':' || v_stamp)
      on conflict (dedupe_key) do nothing;
      v_queued := v_queued + 1;
    end loop;
  end if;
  return jsonb_build_object('queued', v_queued, 'groups', v_groups);
end;
$$;
revoke all on function public.send_pending_daily_test() from public, anon;
grant execute on function public.send_pending_daily_test() to authenticated;
$mig0221$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0222_pending_daily_all_groups.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0222', $mig0222$
-- =====================================================================
-- Resumo diário de pendências: volta a oferecer todos os grupos.
--
--  * A tela lista todos os grupos em que o número ainda está (não só os
--    internos, 0221), com a marca "interno" nos que só têm a equipe.
--  * O envio não confere mais se o grupo é interno: vai para os grupos
--    escolhidos (e do número de envio, quando há um).
--  * Substitui pending_daily_group_options() e pending_daily_targets().
-- =====================================================================

drop function if exists public.pending_daily_group_options();
create or replace function public.pending_daily_group_options()
returns table (id uuid, name text, instance_id uuid, internal boolean) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores configuram o resumo.' using errcode = '42501';
  end if;
  return query
    select g.id, g.name, g.instance_id, g.id in (select public.internal_group_ids(g.company_id))
      from public.groups g
     where g.company_id = public.current_company_id() and g.removed_at is null
     order by g.name;
end;
$$;
revoke all on function public.pending_daily_group_options() from public, anon;
grant execute on function public.pending_daily_group_options() to authenticated;

create or replace function public.pending_daily_targets(s public.app_settings)
returns table (kind text, phone text, group_id uuid) language sql stable security definer set search_path = public as $$
  select 'tel'::text, n.p, null::uuid
    from (select distinct public.normalize_whats_phone(x) as p from unnest(s.pending_daily_whats_phones) x) n
   where n.p is not null
  union all
  select 'grp'::text, null::text, g.id
    from public.groups g
   where g.id = any(s.pending_daily_whats_group_ids) and g.company_id = s.company_id and g.removed_at is null
     and (s.pending_daily_whats_instance_id is null or g.instance_id = s.pending_daily_whats_instance_id)
$$;
revoke all on function public.pending_daily_targets(public.app_settings) from public, anon, authenticated;
$mig0222$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0223_pending_daily_groups_unique.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0223', $mig0223$
-- =====================================================================
-- Resumo diário de pendências: cada grupo uma vez só.
--
--  * O mesmo grupo do WhatsApp aparece uma vez por número conectado que
--    participa dele (cópias com o mesmo jid, veja a 0166). A lista da tela
--    ganha o jid para mostrar cada grupo uma vez.
--  * No envio, duas cópias do mesmo grupo escolhidas juntas (ou uma de cada
--    número) viram uma só mensagem: fica a cópia do número de envio, quando
--    há um, ou a primeira.
--  * Substitui pending_daily_group_options() e pending_daily_targets() (0222).
-- =====================================================================

drop function if exists public.pending_daily_group_options();
create or replace function public.pending_daily_group_options()
returns table (id uuid, name text, instance_id uuid, internal boolean, jid text) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores configuram o resumo.' using errcode = '42501';
  end if;
  return query
    select g.id, g.name, g.instance_id, g.id in (select public.internal_group_ids(g.company_id)), g.jid
      from public.groups g
     where g.company_id = public.current_company_id() and g.removed_at is null
     order by g.name;
end;
$$;
revoke all on function public.pending_daily_group_options() from public, anon;
grant execute on function public.pending_daily_group_options() to authenticated;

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
       where g.id = any(s.pending_daily_whats_group_ids) and g.company_id = s.company_id and g.removed_at is null
         and (s.pending_daily_whats_instance_id is null or g.instance_id = s.pending_daily_whats_instance_id)
       order by coalesce(g.jid, g.id::text), (g.instance_id is not distinct from s.pending_daily_whats_instance_id) desc, g.id
    ) x
$$;
revoke all on function public.pending_daily_targets(public.app_settings) from public, anon, authenticated;
$mig0223$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0224_pending_daily_options_fast.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0224', $mig0224$
-- =====================================================================
-- Resumo diário de pendências: lista de grupos da tela mais rápida.
--
--  * pending_daily_group_options() (0223) chamava internal_group_ids() uma
--    vez por grupo; com muitos grupos o banco passava do tempo limite e a
--    lista chegava vazia. Agora a lista de grupos internos é calculada uma
--    vez só e a ordem é estável (nome e id), para a tela buscar em páginas.
-- =====================================================================

create or replace function public.pending_daily_group_options()
returns table (id uuid, name text, instance_id uuid, internal boolean, jid text) language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores configuram o resumo.' using errcode = '42501';
  end if;
  return query
    with internal_ids as materialized (
      select i as gid from public.internal_group_ids(public.current_company_id()) i
    )
    select g.id, g.name, g.instance_id, ii.gid is not null, g.jid
      from public.groups g
      left join internal_ids ii on ii.gid = g.id
     where g.company_id = public.current_company_id() and g.removed_at is null
     order by g.name, g.id;
end;
$$;
revoke all on function public.pending_daily_group_options() from public, anon;
grant execute on function public.pending_daily_group_options() to authenticated;
$mig0224$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0225_group_events.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0225', $mig0225$
-- =====================================================================
-- Entradas e saídas no grupo, na conversa do painel.
--
--  * group_events: o worker grava quando alguém é adicionado ao grupo, entra
--    (por link ou convite), é removido ou sai. A conversa do grupo mostra uma
--    linha no horário do acontecimento ("João adicionou Maria", "Pedro saiu
--    do grupo"), como no WhatsApp.
--  * people e actor guardam o nome e o telefone da época (o nome pode mudar
--    depois); actor.is_me marca o número conectado como autor.
--  * Cada pessoa vê só os eventos dos grupos que já vê (as mesmas regras
--    dos membros do grupo). Só o worker grava.
-- =====================================================================

create table if not exists public.group_events (
  id         uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  group_id   uuid not null references public.groups(id) on delete cascade,
  type       text not null check (type in ('added', 'joined', 'removed', 'left')),
  people     jsonb not null default '[]'::jsonb,
  actor      jsonb,
  created_at timestamptz not null default now()
);
create index if not exists group_events_group_idx on public.group_events (group_id, created_at desc);
alter table public.group_events enable row level security;
drop policy if exists group_events_read on public.group_events;
create policy group_events_read on public.group_events for select
  using (group_id in (select unnest(public.visible_group_ids())));
revoke all on public.group_events from anon, authenticated;
grant select on public.group_events to authenticated;
grant select, insert, update, delete on public.group_events to service_role;
do $$ begin
  begin alter publication supabase_realtime add table public.group_events; exception when others then null; end;
end $$;

notify pgrst, 'reload schema';
$mig0225$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0226_document_ai.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0226', $mig0226$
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
$mig0226$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0227_cascade_delete_guard.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0227', $mig0227$
-- =====================================================================
-- Excluir uma conexão de WhatsApp (ou um grupo) dava "Seu setor não tem permissão para responder neste grupo."
--
-- A exclusão apaga em cascata os grupos da conexão e, deles, as mensagens enviadas, demandas e alertas. A trava
-- guard_group_write() (0027/0093) dessas tabelas confere a permissão no grupo, mas o grupo já foi apagado naquele
-- momento: has_group_permission() não o encontra e a trava recusa, desfazendo a exclusão inteira. Agora, numa
-- exclusão cujo grupo já não existe (cascata), a trava deixa passar; o resto da função é o mesmo da 0093.
-- =====================================================================

create or replace function public.guard_group_write()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_group uuid;
  v_perm  text := tg_argv[0];
begin
  if not public.acting_user() then
    return coalesce(new, old);  -- worker / chave de serviço
  end if;
  -- avisos automáticos do sistema ao cliente (demanda registrada/concluída, 0093): não dependem da
  -- permissão de quem registrou ou entregou
  if current_setting('app.system_notice', true) = 'on' then
    return coalesce(new, old);
  end if;

  if not public.can_write() then
    raise exception 'Seu perfil é somente para ver os painéis.' using errcode = '42501';
  end if;

  if tg_table_name = 'groups' then
    -- só administradores mudam o setor do grupo
    if tg_op = 'UPDATE' and new.sector_id is distinct from old.sector_id and not public.is_admin() then
      raise exception 'Só administradores mudam o setor de um grupo.' using errcode = '42501';
    end if;
    v_group := coalesce(new.id, old.id);
  else
    v_group := coalesce(new.group_id, old.group_id);
  end if;

  -- alerta sem grupo: qualquer usuário que pode alterar dados trata
  if v_group is null then
    return coalesce(new, old);
  end if;

  -- exclusão em cascata (0227): ao excluir uma conexão de WhatsApp ou um grupo, o banco apaga o grupo e depois as
  -- mensagens, demandas e alertas dele; quando chega aqui o grupo já não existe e a conferência de permissão falhava
  -- ("Seu setor não tem permissão para responder neste grupo."). A exclusão do grupo já foi autorizada: deixa passar.
  if tg_op = 'DELETE' and not exists (select 1 from public.groups where id = v_group) then
    return old;
  end if;

  -- o responsável marca a própria demanda como entregue, mesmo fora do setor (0063);
  -- só a entrega: responsável, prazo, descrição e tipo continuam iguais
  -- (os campos da demanda só são lidos em gravações de demandas: as outras tabelas não os têm)
  if tg_table_name = 'demands' and tg_op = 'UPDATE' then
    if new.status = 'entregue' and old.status is distinct from 'entregue'
       and new.assignee_id is not distinct from old.assignee_id
       and new.promised_at is not distinct from old.promised_at
       and new.description is not distinct from old.description
       and new.type is not distinct from old.type
       and new.assignee_id = any(public.my_team_member_ids()) then
      return new;
    end if;
  end if;

  if not public.has_group_permission(v_group, v_perm) then
    raise exception '%', case v_perm
      when 'reply' then 'Seu setor não tem permissão para responder neste grupo.'
      when 'demands' then 'Seu setor não tem permissão para gerenciar demandas deste grupo.'
      when 'alerts' then 'Seu setor não tem permissão para tratar alertas deste grupo.'
      else 'Este grupo não pertence ao seu setor.' end
      using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

notify pgrst, 'reload schema';
$mig0227$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0228_company_isolation_fixes.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0228', $mig0228$
-- =====================================================================
-- Isolamento por empresa: correções da auditoria (docs/AUDITORIA_ISOLAMENTO.md)
--
--  1) worker_status: qualquer usuário ativo de qualquer empresa lia o sinal de vida do worker, cuja lista
--     de sessões traz o número de WhatsApp conectado de TODAS as empresas. A leitura direta da tabela sai
--     para os usuários; o painel passa a usar worker_status_view(), que não devolve as sessões.
--  2) update_demand, register_demand_followup e retry_group_message (SECURITY DEFINER, ignoram a RLS) só
--     conferiam o papel de quem chamava. Agora só alcançam registros da empresa de quem chama; o worker
--     (service_role) continua alcançando todas.
-- =====================================================================

-- o registro é da empresa de quem chama, ou quem chama é o worker
create or replace function public.same_company_or_service(p_company uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(auth.role(), '') = 'service_role' or p_company = public.current_company_id()
$$;
revoke all on function public.same_company_or_service(uuid) from public, anon;
grant execute on function public.same_company_or_service(uuid) to authenticated, service_role;

-- ---------------------------------------------------------- 1) worker_status
drop policy if exists worker_status_read on public.worker_status;
revoke select on public.worker_status from anon, authenticated;

-- sinal de vida do worker para a tela de conexões, sem a lista de sessões (números de todas as empresas)
create or replace function public.worker_status_view()
returns table (id text, last_seen_at timestamptz, whatsapp_version text, version text, info jsonb)
language sql stable security definer set search_path = public as $$
  select w.id, w.last_seen_at, w.whatsapp_version, w.version, coalesce(w.info, '{}'::jsonb) - 'sessions'
    from public.worker_status w
   where public.is_active_user() and w.id in ('main', 'standby')
$$;
revoke all on function public.worker_status_view() from public, anon;
grant execute on function public.worker_status_view() to authenticated, service_role;

-- ---------------------------------------- 2) funções que ignoram a RLS, por empresa
create or replace function public.update_demand(
  p_id uuid, p_changes jsonb, p_message_id uuid default null, p_actor text default null
)
returns public.demands
language plpgsql security definer set search_path = public
as $$
declare
  v_old public.demands%rowtype;
  v_new public.demands%rowtype;
  v_key text;
begin
  if not public.can_manage_demands() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  for v_key in select jsonb_object_keys(p_changes) loop
    if v_key not in ('status', 'assignee_id', 'promised_at', 'description', 'type', 'confirmed') then
      raise exception 'Campo % não pode ser alterado', v_key;
    end if;
  end loop;

  select * into v_old from public.demands where id = p_id and public.same_company_or_service(company_id) for update;
  if not found then raise exception 'Demanda não encontrada'; end if;
  v_new := v_old;

  if p_changes ? 'status' and (p_changes->>'status') is distinct from v_old.status then
    v_new.status := p_changes->>'status';
    if v_new.status = 'entregue' then
      v_new.delivered_at := now();
    elsif v_old.status = 'entregue' and v_new.status in ('aberta', 'em_andamento') then
      -- entregue e reaberta = retrabalho
      v_new.reopened_count := v_old.reopened_count + 1;
      v_new.delivered_at := null;
      v_new.confirmed_at := null;
      v_new.confirmation_message_id := null;
      perform public.demand_event(p_id, 'reopened', v_old.status, v_new.status, p_message_id, p_actor);
    end if;
    perform public.demand_event(p_id, 'status', v_old.status, v_new.status, p_message_id, p_actor);
  end if;

  if p_changes ? 'assignee_id' and (p_changes->>'assignee_id')::uuid is distinct from v_old.assignee_id then
    v_new.assignee_id := (p_changes->>'assignee_id')::uuid;
    perform public.demand_event(p_id, 'assigned',
      (select name from public.team_members where id = v_old.assignee_id),
      (select name from public.team_members where id = v_new.assignee_id), p_message_id, p_actor);
  end if;

  if p_changes ? 'promised_at' and (p_changes->>'promised_at')::timestamptz is distinct from v_old.promised_at then
    v_new.promised_at := (p_changes->>'promised_at')::timestamptz;
    perform public.demand_event(p_id, 'promised', v_old.promised_at::text, v_new.promised_at::text, p_message_id, p_actor);
  end if;

  if p_changes ? 'description' and coalesce(trim(p_changes->>'description'), '') <> ''
     and p_changes->>'description' is distinct from v_old.description then
    v_new.description := left(trim(p_changes->>'description'), 1000);
    perform public.demand_event(p_id, 'edited', 'descrição', null, p_message_id, p_actor);
  end if;

  if p_changes ? 'type' and nullif(trim(p_changes->>'type'), '') is distinct from v_old.type then
    v_new.type := nullif(trim(p_changes->>'type'), '');
    perform public.demand_event(p_id, 'edited', v_old.type, v_new.type, p_message_id, p_actor);
  end if;

  if p_changes ? 'confirmed' then
    if (p_changes->>'confirmed')::boolean and v_old.confirmed_at is null then
      v_new.confirmed_at := now();
      v_new.confirmation_message_id := p_message_id;
      perform public.demand_event(p_id, 'confirmed', null, null, p_message_id, p_actor);
    elsif not (p_changes->>'confirmed')::boolean and v_old.confirmed_at is not null then
      v_new.confirmed_at := null;
      v_new.confirmation_message_id := null;
      perform public.demand_event(p_id, 'unconfirmed', null, null, p_message_id, p_actor);
    end if;
  end if;

  update public.demands set
    status = v_new.status, assignee_id = v_new.assignee_id, promised_at = v_new.promised_at,
    description = v_new.description, type = v_new.type, delivered_at = v_new.delivered_at,
    confirmed_at = v_new.confirmed_at, confirmation_message_id = v_new.confirmation_message_id,
    reopened_count = v_new.reopened_count, updated_at = now()
  where id = p_id and company_id = v_old.company_id
  returning * into v_new;

  if p_message_id is not null then
    update public.messages set demand_id = p_id where id = p_message_id and demand_id is null
      and group_id in (select g.id from public.groups g where g.company_id = v_old.company_id);
  end if;
  return v_new;
end;
$$;
create or replace function public.register_demand_followup(
  p_id uuid, p_message_id uuid default null, p_actor text default null
)
returns public.demands
language plpgsql security definer set search_path = public
as $$
declare v_d public.demands%rowtype;
begin
  if not public.can_manage_demands() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update public.demands set followups_count = followups_count + 1, updated_at = now()
  where id = p_id and public.same_company_or_service(company_id) returning * into v_d;
  if not found then raise exception 'Demanda não encontrada'; end if;
  perform public.demand_event(p_id, 'followup', null, v_d.followups_count::text, p_message_id, p_actor);
  if p_message_id is not null then
    update public.messages set demand_id = p_id where id = p_message_id and demand_id is null
      and group_id in (select g.id from public.groups g where g.company_id = v_d.company_id);
  end if;
  return v_d;
end;
$$;
create or replace function public.retry_group_message(p_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
begin
  if not public.can_reply() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update public.outgoing_messages
  set status = 'pending', error = null, created_at = now()
  where id = p_id and status = 'failed' and public.same_company_or_service(company_id);
end;
$$;
grant execute on function public.update_demand(uuid, jsonb, uuid, text) to authenticated, service_role;
grant execute on function public.register_demand_followup(uuid, uuid, text) to authenticated, service_role;
grant execute on function public.retry_group_message(uuid) to authenticated;

notify pgrst, 'reload schema';
$mig0228$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0229_pending_daily_groups_any_number.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0229', $mig0229$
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
$mig0229$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0230_private_idle_report.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0230', $mig0230$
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
$mig0230$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0231_deleted_client_message_not_pending.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0231', $mig0231$
-- =====================================================================
-- Mensagem do cliente apagada não deixa o grupo pendente.
--
--  * Antes, o cliente que escrevia depois da resposta da equipe e apagava a mensagem deixava o grupo em
--    "aguardando resposta" (a mensagem apagada continuava contando na pendência).
--  * rebuild_group_state() agora ignora as mensagens apagadas do cliente (e na regra das últimas 24 h).
--  * Um gatilho refaz o estado do grupo no momento em que uma mensagem do cliente é apagada, de qualquer
--    origem (WhatsApp, painel), sem descartar pendências antigas que continuam valendo.
--  * Conserta os grupos que já estão pendentes por causa de uma mensagem apagada.
-- =====================================================================

create or replace function public.rebuild_group_state(p_group_id uuid, p_live_since timestamptz default now())
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_msg             record;
  v_pending_since   timestamptz;
  v_pending_msg     uuid;
  v_pending_count   int := 0;
  v_last            record;
  v_last_client     timestamptz;
  v_last_team       timestamptz;
  v_resp            int;
  v_answered        uuid;
  v_last_pending_at  timestamptz;
  v_last_pending_msg uuid;
  v_closed_at        timestamptz;
  v_started_at       timestamptz;
begin
  perform 1 from public.groups where id = p_group_id for update;

  for v_msg in
    select id, from_team, opens_pending, sent_at, response_time_seconds, answered_message_id, closes_conversation
    from public.messages
    where group_id = p_group_id and not ignored_as_last
      -- mensagem do cliente apagada não pede resposta (0231); a da equipe apagada continua valendo como resposta dada
      and not (not from_team and deleted_at is not null)
    order by sent_at, created_at
  loop
    if v_msg.from_team then
      v_last_team := v_msg.sent_at;
      if v_pending_since is not null then
        v_resp := greatest(0, extract(epoch from (v_msg.sent_at - v_last_pending_at))::int);
        v_answered := v_last_pending_msg;
      else
        v_resp := null;
        v_answered := null;
      end if;
      if v_msg.response_time_seconds is distinct from v_resp or v_msg.answered_message_id is distinct from v_answered then
        update public.messages set response_time_seconds = v_resp, answered_message_id = v_answered where id = v_msg.id;
      end if;
      v_pending_since := null;
      v_pending_msg := null;
      v_pending_count := 0;
      if v_msg.closes_conversation then
        v_closed_at := v_msg.sent_at;
      end if;
    else
      v_last_client := v_msg.sent_at;
      if v_msg.opens_pending or v_pending_since is not null then
        if v_pending_since is null then
          v_started_at := v_msg.sent_at;  -- nova conversa (inclusive depois do fechamento)
          v_closed_at := null;
        end if;
        v_last_pending_at := v_msg.sent_at;
        v_last_pending_msg := v_msg.id;
        v_pending_since := coalesce(v_pending_since, v_msg.sent_at);
        v_pending_msg := coalesce(v_pending_msg, v_msg.id);
        v_pending_count := v_pending_count + 1;
      end if;
    end if;
  end loop;

  -- pendências antigas vindas do histórico (anteriores à conexão) provavelmente
  -- foram resolvidas por outro canal: só ficam na fila as das últimas 24 horas
  if v_pending_since is not null
     and v_pending_since < p_live_since
     and v_pending_since < now() - interval '24 hours' then
    select min(sent_at), (array_agg(id order by sent_at))[1], count(*)
      into v_pending_since, v_pending_msg, v_pending_count
    from public.messages
    where group_id = p_group_id and not from_team and opens_pending and not ignored_as_last and deleted_at is null
      and sent_at >= now() - interval '24 hours'
      and sent_at > coalesce(v_last_team, '-infinity'::timestamptz);
    if v_pending_count = 0 then
      v_pending_since := null;
      v_pending_msg := null;
    end if;
  end if;

  select sent_at, sender_name, body, message_type into v_last
  from public.messages where group_id = p_group_id and not ignored_as_last
  order by sent_at desc, created_at desc limit 1;

  update public.groups set
    pending_since = v_pending_since,
    pending_message_id = v_pending_msg,
    pending_count = v_pending_count,
    last_message_at = v_last.sent_at,
    last_client_message_at = v_last_client,
    last_team_message_at = v_last_team,
    closed_at = v_closed_at,
    conversation_started_at = v_started_at,
    last_message_preview = case when v_last.sent_at is null then null
      else left(coalesce(v_last.sender_name || ': ', '') || coalesce(v_last.body, '[' || v_last.message_type || ']'), 160) end
  where id = p_group_id;
end;
$$;
revoke all on function public.rebuild_group_state(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.rebuild_group_state(uuid, timestamptz) to service_role;

create or replace function public.messages_deleted_rebuild()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.rebuild_group_state(new.group_id, '1970-01-01T00:00:00Z');
  return null;
end;
$$;
revoke all on function public.messages_deleted_rebuild() from public, anon, authenticated;

drop trigger if exists messages_deleted_rebuild on public.messages;
create trigger messages_deleted_rebuild after update of deleted_at on public.messages
  for each row when (old.deleted_at is null and new.deleted_at is not null and not new.from_team)
  execute function public.messages_deleted_rebuild();

-- grupos que já estão pendentes por causa de uma mensagem do cliente apagada
do $$
declare v_g record;
begin
  for v_g in
    select g.id from public.groups g
     where g.pending_since is not null
       and exists (select 1 from public.messages m
                    where m.group_id = g.id and not m.from_team and m.deleted_at is not null and m.sent_at >= g.pending_since)
  loop
    perform public.rebuild_group_state(v_g.id, '1970-01-01T00:00:00Z');
  end loop;
end $$;

notify pgrst, 'reload schema';
$mig0231$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0232_interactive_raw_content.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0232', $mig0232$
-- =====================================================================
-- 0232: conteúdo bruto das mensagens interativas (Pix, botões, listas, templates)
-- Guarda o que o WhatsApp enviou, para o texto poder ser lido de novo se o formato for melhorado
-- sem depender de buscar a mensagem no celular. Só as mensagens desse tipo usam a coluna.
-- =====================================================================
alter table public.messages add column if not exists raw_content jsonb;
alter table public.private_messages add column if not exists raw_content jsonb;

notify pgrst, 'reload schema';
$mig0232$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0233_action_access.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0233', $mig0233$
-- =====================================================================
-- 0233: permissão para "Marcar como respondida" e "Não está pendente"
--
-- Essas duas ações tiram a conversa da fila de pendências. Por padrão só administradores as fazem; o administrador libera
-- para outra pessoa em Configurações › Pessoas. profiles.action_access guarda só o que foi liberado, por exemplo
-- {"mark_answered": true, "not_pending": true}. Nulo = só administradores (a política profiles_admin_update, 0030, já cobre a coluna).
-- =====================================================================

alter table public.profiles add column if not exists action_access jsonb;

create or replace function public.has_action_access(p_key text)
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_admin() or coalesce((
    select (p.action_access ->> p_key)::boolean from public.profiles p where p.id = auth.uid() and p.active
  ), false)
$$;
revoke all on function public.has_action_access(text) from public, anon;
grant execute on function public.has_action_access(text) to authenticated;

create or replace function public.mark_group_answered(p_group_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_since   timestamptz;
  v_msg     public.messages;
  v_company uuid;
  v_name    text;
begin
  if not public.is_active_user() then
    raise exception 'not authorized';
  end if;
  if not public.has_action_access('mark_answered') then
    raise exception 'Você não tem permissão para marcar como respondida.' using errcode = '42501';
  end if;
  select pending_since, company_id into v_since, v_company from public.groups where id = p_group_id;

  -- guarda o texto da mensagem que estava sem resposta (revisão e aprendizado); nunca impede a marcação
  begin
    select m.* into v_msg from public.groups g join public.messages m on m.id = g.pending_message_id
     where g.id = p_group_id and not m.from_team;
    if v_company is not null and v_msg.id is not null and nullif(btrim(v_msg.body), '') is not null then
      select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();
      insert into public.followup_feedback (company_id, group_id, message_id, kind, body, norm, created_by, created_by_name)
      values (v_company, p_group_id, v_msg.id, 'no_reply', btrim(v_msg.body), public.followup_norm(v_msg.body), auth.uid(), v_name);
    end if;
  exception when others then
    null;
  end;

  -- as mensagens que sustentam o "sem resposta" deixam de pedir resposta (senão um recálculo do grupo o traz de volta)
  if v_since is not null then
    update public.messages set opens_pending = false
     where group_id = p_group_id and not from_team and opens_pending and sent_at >= v_since;
  end if;

  update public.groups set pending_since = null, pending_message_id = null, pending_count = 0
   where id = p_group_id;
  update public.alerts set status = 'resolved', resolved_at = now()
   where group_id = p_group_id and type = 'no_response' and status <> 'resolved';
end;
$$;

grant execute on function public.mark_group_answered(uuid) to authenticated;

create or replace function public.dismiss_group_followup(p_group_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_name text;
  v_msg public.messages;
  v_company uuid;
begin
  if not public.can_write() then
    raise exception 'Seu perfil é somente para ver os painéis.' using errcode = '42501';
  end if;
  if not public.has_action_access('not_pending') then
    raise exception 'Você não tem permissão para marcar como sem pendência.' using errcode = '42501';
  end if;
  if not (p_group_id = any(public.visible_group_ids())) then
    raise exception 'Grupo não encontrado.' using errcode = 'P0002';
  end if;
  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();
  -- a mensagem que estava marcada como pendente: guarda o texto para a revisão e para o sistema aprender as cortesias (0206).
  -- Nunca impede a marcação: se o registro falhar por qualquer motivo, segue sem ele.
  begin
    select g.company_id into v_company from public.groups g where g.id = p_group_id;
    select m.* into v_msg from public.groups g join public.messages m on m.id = g.followup_message_id where g.id = p_group_id and not m.from_team;
    if v_company is not null and v_msg.id is not null and nullif(btrim(v_msg.body), '') is not null then
      insert into public.followup_feedback (company_id, group_id, message_id, kind, body, norm, created_by, created_by_name)
      values (v_company, p_group_id, v_msg.id, 'not_pending', btrim(v_msg.body), public.followup_norm(v_msg.body), auth.uid(), v_name);
    end if;
  exception when others then
    null;
  end;
  -- no log, uma linha clara em vez de "alterou o grupo: followup_..."
  perform set_config('app.activity_skip', 'on', true);
  update public.groups
     set followup_status = 'resolved', followup_kind = 'manual',
         followup_reason = 'Marcado como sem pendência', followup_excerpt = null, followup_trigger = null,
         followup_message_id = null, followup_since = null, followup_due_at = null,
         followup_actor = v_name, followup_updated_at = now(),
         followup_dismissed_at = now(), followup_dismissed_by = v_name
   where id = p_group_id;
  perform set_config('app.activity_skip', 'off', true);
  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary)
  select g.company_id, p.id, p.email, v_name, 'atendimento', 'alterou', 'groups', g.id::text,
         'Marcou a conversa do grupo ' || g.name || ' como sem pendência'
    from public.groups g, public.profiles p
   where g.id = p_group_id and p.id = auth.uid();
end;
$$;

grant execute on function public.dismiss_group_followup(uuid) to authenticated;

notify pgrst, 'reload schema';
$mig0233$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0234_contact_import.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0234', $mig0234$
-- =====================================================================
-- 0234: importar lista de contatos (planilha) e filtro por número conectado
--
--  * contacts.instance_id: a qual número conectado o contato pertence (vem da importação, ou fica vazio).
--  * contact_imports: cada importação com o andamento e o resultado (status, totais, linhas com erro).
--  * start_contact_import / import_contacts_chunk / finish_contact_import: a tela lê a planilha e manda
--    em lotes; para cada linha, o contato que já existe (mesmo telefone, com ou sem o 9; sem telefone,
--    o mesmo e-mail) só recebe o que faltava (e-mail, empresa, observações, etiquetas, número) e o que não
--    existe entra completo.
--  * contact_directory traz os números a que cada contato pertence ('instances'), para o filtro da tela.
-- =====================================================================

alter table public.contacts add column if not exists instance_id uuid references public.whatsapp_instances(id) on delete set null;

create table if not exists public.contact_imports (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  instance_id uuid references public.whatsapp_instances(id) on delete set null,
  file_name   text,
  status      text not null default 'processing' check (status in ('processing', 'done', 'failed')),
  total       int not null default 0,
  processed   int not null default 0,
  created     int not null default 0,
  updated     int not null default 0,
  unchanged   int not null default 0,
  skipped     int not null default 0,
  errors      jsonb not null default '[]',
  error       text,
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists contact_imports_company_idx on public.contact_imports (company_id, created_at desc);
alter table public.contact_imports enable row level security;
drop policy if exists contact_imports_read on public.contact_imports;
create policy contact_imports_read on public.contact_imports for select
  using ((select public.can_use_private_chats()) and company_id = (select public.current_company_id()));
revoke all on public.contact_imports from anon;
grant select on public.contact_imports to authenticated;
grant select, insert, update, delete on public.contact_imports to service_role;

create or replace function public.start_contact_import(p_file_name text, p_instance_id uuid, p_total int)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_id uuid;
begin
  if not public.can_use_private_chats() then
    raise exception 'Os contatos não estão liberados para você nesta empresa.' using errcode = '42501';
  end if;
  if p_instance_id is not null and not exists (select 1 from public.whatsapp_instances i where i.id = p_instance_id and i.company_id = v_company) then
    raise exception 'Número conectado não encontrado.';
  end if;
  insert into public.contact_imports (company_id, instance_id, file_name, total, created_by)
  values (v_company, p_instance_id, left(nullif(btrim(coalesce(p_file_name, '')), ''), 200), greatest(coalesce(p_total, 0), 0), auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.start_contact_import(text, uuid, int) from public, anon;
grant execute on function public.start_contact_import(text, uuid, int) to authenticated;

create or replace function public.import_contacts_chunk(p_import_id uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_imp public.contact_imports%rowtype;
  r jsonb;
  v_line int;
  v_name text;
  v_phone text;
  v_email text;
  v_org text;
  v_notes text;
  v_tags uuid[];
  v_tag text;
  v_tag_id uuid;
  k public.contacts%rowtype;
  v_new_tags uuid[];
  v_changed boolean;
  v_created int := 0;
  v_updated int := 0;
  v_unchanged int := 0;
  v_skipped int := 0;
  v_errors jsonb := '[]';
begin
  if not public.can_use_private_chats() then
    raise exception 'Os contatos não estão liberados para você nesta empresa.' using errcode = '42501';
  end if;
  select * into v_imp from public.contact_imports where id = p_import_id and company_id = v_company;
  if not found then
    raise exception 'Importação não encontrada.';
  end if;
  if jsonb_typeof(coalesce(p_rows, '[]')) <> 'array' then
    raise exception 'Linhas inválidas.';
  end if;

  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    v_line := coalesce((r ->> 'line')::int, 0);
    begin
      v_name := left(nullif(btrim(coalesce(r ->> 'name', '')), ''), 120);
      v_phone := public.br_phone(r ->> 'phone');
      v_email := nullif(lower(btrim(coalesce(r ->> 'email', ''))), '');
      if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
        v_email := null;
      end if;
      v_email := left(v_email, 200);
      v_org := left(nullif(btrim(coalesce(r ->> 'organization', '')), ''), 120);
      v_notes := left(nullif(btrim(coalesce(r ->> 'notes', '')), ''), 2000);

      if v_phone is not null and (length(v_phone) < 12 or length(v_phone) > 15) then
        v_skipped := v_skipped + 1;
        v_errors := v_errors || jsonb_build_object('line', v_line, 'reason', 'Telefone inválido: ' || coalesce(r ->> 'phone', ''));
        continue;
      end if;
      if v_phone is null and v_email is null then
        v_skipped := v_skipped + 1;
        v_errors := v_errors || jsonb_build_object('line', v_line, 'reason', 'Sem telefone nem e-mail');
        continue;
      end if;

      -- etiquetas pelo nome (as que não existem são criadas)
      v_tags := '{}';
      if jsonb_typeof(r -> 'tags') = 'array' then
        for v_tag in select btrim(t) from jsonb_array_elements_text(r -> 'tags') t loop
          continue when v_tag = '';
          select id into v_tag_id from public.customer_tags where company_id = v_company and lower(name) = lower(left(v_tag, 40));
          if v_tag_id is null then
            insert into public.customer_tags (company_id, name, color, created_by) values (v_company, left(v_tag, 40), 'blue', auth.uid())
            on conflict (company_id, name) do nothing;
            select id into v_tag_id from public.customer_tags where company_id = v_company and lower(name) = lower(left(v_tag, 40));
          end if;
          if v_tag_id is not null and not (v_tag_id = any(v_tags)) then
            v_tags := v_tags || v_tag_id;
          end if;
        end loop;
      end if;

      -- o contato que já existe: o mesmo telefone (com ou sem o 9) ou, sem telefone, o mesmo e-mail
      k := null;
      if v_phone is not null then
        select * into k from public.contacts where company_id = v_company and public.phone_key(phone) = public.phone_key(v_phone);
      else
        select * into k from public.contacts where company_id = v_company and lower(email) = v_email order by created_at limit 1;
      end if;

      if k.id is null then
        insert into public.contacts (company_id, name, phone, email, organization, notes, tags, instance_id, created_by)
        values (v_company, coalesce(v_name, v_phone, v_email), v_phone, v_email, v_org, v_notes, v_tags, v_imp.instance_id, auth.uid())
        returning * into k;
        v_created := v_created + 1;
        v_changed := true;
      else
        -- só completa o que faltava; o que já está cadastrado não é trocado
        v_new_tags := coalesce((select array_agg(distinct x) from unnest(k.tags || v_tags) x), '{}');
        v_changed := (nullif(btrim(coalesce(k.email, '')), '') is null and v_email is not null)
                  or (nullif(btrim(coalesce(k.organization, '')), '') is null and v_org is not null)
                  or (nullif(btrim(coalesce(k.notes, '')), '') is null and v_notes is not null)
                  or (k.phone is null and v_phone is not null)
                  or (k.instance_id is null and v_imp.instance_id is not null)
                  or (v_new_tags is distinct from coalesce(k.tags, '{}') and cardinality(v_new_tags) > cardinality(coalesce(k.tags, '{}')));
        if v_changed then
          update public.contacts c
             set email = coalesce(nullif(btrim(coalesce(c.email, '')), ''), v_email),
                 organization = coalesce(nullif(btrim(coalesce(c.organization, '')), ''), v_org),
                 notes = coalesce(nullif(btrim(coalesce(c.notes, '')), ''), v_notes),
                 phone = case when c.phone is null and v_phone is not null
                               and not exists (select 1 from public.contacts o where o.company_id = v_company and o.id <> c.id and public.phone_key(o.phone) = public.phone_key(v_phone))
                              then v_phone else c.phone end,
                 instance_id = coalesce(c.instance_id, v_imp.instance_id),
                 tags = v_new_tags,
                 updated_at = now()
           where c.id = k.id
          returning * into k;
          v_updated := v_updated + 1;
        else
          v_unchanged := v_unchanged + 1;
        end if;
      end if;

      -- conversas com o mesmo número: o nome e as etiquetas do contato
      if v_changed and k.phone is not null then
        update public.private_chats c
           set name = left(k.name, 120), tags = k.tags
         where c.company_id = v_company and public.phone_key(c.phone) = public.phone_key(k.phone)
           and (c.name is distinct from left(k.name, 120) or c.tags is distinct from k.tags);
      end if;
    exception when others then
      v_skipped := v_skipped + 1;
      v_errors := v_errors || jsonb_build_object('line', v_line, 'reason', left(sqlerrm, 160));
    end;
  end loop;

  update public.contact_imports
     set processed = processed + jsonb_array_length(p_rows),
         created = created + v_created, updated = updated + v_updated,
         unchanged = unchanged + v_unchanged, skipped = skipped + v_skipped,
         errors = (select coalesce(jsonb_agg(e), '[]') from (select e from jsonb_array_elements(errors || v_errors) e limit 100) x)
   where id = p_import_id
  returning * into v_imp;
  return jsonb_build_object('processed', v_imp.processed, 'created', v_imp.created, 'updated', v_imp.updated,
                            'unchanged', v_imp.unchanged, 'skipped', v_imp.skipped);
end;
$$;
revoke all on function public.import_contacts_chunk(uuid, jsonb) from public, anon;
grant execute on function public.import_contacts_chunk(uuid, jsonb) to authenticated;

create or replace function public.finish_contact_import(p_import_id uuid, p_status text default 'done', p_error text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_use_private_chats() then
    raise exception 'Os contatos não estão liberados para você nesta empresa.' using errcode = '42501';
  end if;
  update public.contact_imports
     set status = case when p_status = 'failed' then 'failed' else 'done' end,
         error = left(p_error, 300), finished_at = now()
   where id = p_import_id and company_id = public.current_company_id();
end;
$$;
revoke all on function public.finish_contact_import(uuid, text, text) from public, anon;
grant execute on function public.finish_contact_import(uuid, text, text) to authenticated;

-- ------------------------------------------------ a lista, agora com os números a que cada contato pertence
create or replace function public.contact_directory(p_search text default null, p_limit int default 5000)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_term text := nullif(btrim(coalesce(p_search, '')), '');
  v_digits text := nullif(regexp_replace(coalesce(p_search, ''), '\D', '', 'g'), '');
  v_out jsonb;
begin
  if not public.can_use_private_chats() then
    return '[]'::jsonb;
  end if;
  with src as (
    -- cadastrados no sistema (o nome do sistema vale primeiro)
    select coalesce(k.phone || '@s.whatsapp.net', 'contact:' || k.id) as jid, k.phone, k.name, null::text as notify,
           'sistema'::text as origem, 0 as prio, k.id as contact_id, null::uuid as chat_id,
           k.email, k.organization, k.notes, k.tags, k.instance_id
      from public.contacts k
     where k.company_id = v_company
    union all
    -- agenda do WhatsApp (nome salvo = prioridade 1)
    select w.jid, w.phone, w.name, w.notify, 'agenda', case when w.name is not null then 1 else 4 end,
           null, null, null, null, null, null, w.instance_id
      from public.wa_contacts w
     where w.company_id = v_company
       and w.jid not like '%@g.us' and w.jid not like '%@broadcast' and w.jid not like '%@newsletter'
    union all
    -- conversas privadas (números digitados no sistema e quem escreveu no privado)
    select c.jid, c.phone, c.name, null, 'conversa', case when c.name is not null then 2 else 5 end,
           null, c.id, null, null, null, c.tags, c.instance_id
      from public.private_chats c
     where c.company_id = v_company
    union all
    -- pessoas da equipe com WhatsApp
    select t.phone || '@s.whatsapp.net', t.phone, t.name, null, 'equipe', 3, null, null, null, null, null, null, null
      from public.team_members t
     where t.company_id = v_company and t.active and t.phone is not null
    union all
    -- membros dos grupos: só completam o nome usado no WhatsApp (não entram sozinhos na lista)
    select gp.jid, gp.phone, null, nullif(btrim(gp.name), ''), 'membro', 6, null, null, null, null, null, null, null
      from public.group_participants gp
     where gp.company_id = v_company and nullif(btrim(gp.name), '') is not null
       and gp.name !~ '^[0-9 +()-]+$'
  ), keyed as (
    select s.*, coalesce('p' || public.phone_key(s.phone), 'j' || s.jid) as k,
           exists (select 1 from public.contact_avatars a
                    where a.company_id = v_company and a.jid = s.jid and a.path is not null) as has_photo
      from src s
  ), merged as (
    select k,
           (array_agg(name order by prio) filter (where name is not null))[1] as name,
           (array_agg(notify order by prio) filter (where notify is not null))[1] as notify,
           (array_agg(phone order by prio) filter (where phone is not null))[1] as phone,
           -- para abrir a conversa: a que já existe, senão pelo número, senão o identificador
           coalesce((array_agg(jid) filter (where origem = 'conversa'))[1],
                    (array_agg(jid) filter (where jid like '%@s.whatsapp.net'))[1],
                    (array_agg(jid) filter (where origem <> 'membro'))[1]) as jid,
           -- a foto de perfil guardada pelo worker (de qualquer identificador da pessoa)
           (array_agg(jid order by prio) filter (where has_photo))[1] as photo_jid,
           (array_agg(contact_id) filter (where contact_id is not null))[1] as contact_id,
           (array_agg(chat_id) filter (where chat_id is not null))[1] as chat_id,
           (array_agg(email) filter (where email is not null))[1] as email,
           (array_agg(organization) filter (where organization is not null))[1] as organization,
           (array_agg(notes) filter (where notes is not null))[1] as notes,
           -- etiquetas: as do cadastro; sem cadastro, as da conversa
           coalesce((array_agg(to_jsonb(tags) order by prio) filter (where tags is not null and tags <> '{}'))[1], '[]'::jsonb) as tags,
           bool_or(origem = 'agenda' and name is not null) as na_agenda,
           bool_or(origem = 'conversa') as tem_conversa,
           bool_or(origem = 'equipe') as equipe,
           -- números conectados a que este contato pertence (cadastro, agenda ou conversa)
           coalesce(to_jsonb(array_agg(distinct instance_id) filter (where instance_id is not null)), '[]'::jsonb) as instances,
           bool_or(origem <> 'membro') as listed
      from keyed group by k
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'jid', jid, 'phone', phone, 'name', name, 'notify', notify,
           'saved', na_agenda, 'chat', tem_conversa, 'team', equipe,
           'id', contact_id, 'chat_id', chat_id, 'email', email, 'organization', organization, 'notes', notes,
           'tags', tags, 'photo', photo_jid, 'instances', instances)
           order by (name is null and notify is null), lower(coalesce(name, notify, phone, jid))), '[]'::jsonb)
    into v_out
    from (
      select * from merged m
       where m.listed and (v_term is null
              or m.name ilike '%' || v_term || '%' or m.notify ilike '%' || v_term || '%'
              or m.email ilike '%' || v_term || '%' or m.organization ilike '%' || v_term || '%'
              or (v_digits is not null and length(v_digits) >= 3 and m.phone like '%' || v_digits || '%'))
       order by (m.name is null and m.notify is null), lower(coalesce(m.name, m.notify, m.phone, m.jid))
       limit greatest(1, least(coalesce(p_limit, 5000), 20000))
    ) x;
  return v_out;
end;
$$;
grant execute on function public.contact_directory(text, int) to authenticated;

notify pgrst, 'reload schema';
$mig0234$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0235_contact_import_speed.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0235', $mig0235$
-- =====================================================================
-- 0235: importar contatos mais rápido
--
-- A importação de 200 linhas por vez estourava o tempo do banco ("statement timeout"): para cada linha, o banco varria todas as
-- conversas privadas para acertar o nome do contato, sem índice. Agora:
--  * índices para achar a conversa pelo telefone e o contato pelo e-mail;
--  * o nome e as etiquetas das conversas são acertados uma vez por lote, e não a cada linha;
--  * a função tem prazo próprio maior.
-- =====================================================================

create index if not exists private_chats_company_phone_key_idx on public.private_chats (company_id, public.phone_key(phone)) where phone is not null;
create index if not exists contacts_company_email_idx on public.contacts (company_id, lower(email)) where email is not null;

create or replace function public.import_contacts_chunk(p_import_id uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public set statement_timeout = '120s' as $$
declare
  v_company uuid := public.current_company_id();
  v_imp public.contact_imports%rowtype;
  r jsonb;
  v_line int;
  v_name text;
  v_phone text;
  v_email text;
  v_org text;
  v_notes text;
  v_tags uuid[];
  v_tag text;
  v_tag_id uuid;
  k public.contacts%rowtype;
  v_new_tags uuid[];
  v_changed boolean;
  v_created int := 0;
  v_updated int := 0;
  v_unchanged int := 0;
  v_skipped int := 0;
  v_errors jsonb := '[]';
  v_touched uuid[] := '{}';
begin
  if not public.can_use_private_chats() then
    raise exception 'Os contatos não estão liberados para você nesta empresa.' using errcode = '42501';
  end if;
  select * into v_imp from public.contact_imports where id = p_import_id and company_id = v_company;
  if not found then
    raise exception 'Importação não encontrada.';
  end if;
  if jsonb_typeof(coalesce(p_rows, '[]')) <> 'array' then
    raise exception 'Linhas inválidas.';
  end if;

  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    v_line := coalesce((r ->> 'line')::int, 0);
    begin
      v_name := left(nullif(btrim(coalesce(r ->> 'name', '')), ''), 120);
      v_phone := public.br_phone(r ->> 'phone');
      v_email := nullif(lower(btrim(coalesce(r ->> 'email', ''))), '');
      if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
        v_email := null;
      end if;
      v_email := left(v_email, 200);
      v_org := left(nullif(btrim(coalesce(r ->> 'organization', '')), ''), 120);
      v_notes := left(nullif(btrim(coalesce(r ->> 'notes', '')), ''), 2000);

      if v_phone is not null and (length(v_phone) < 12 or length(v_phone) > 15) then
        v_skipped := v_skipped + 1;
        v_errors := v_errors || jsonb_build_object('line', v_line, 'reason', 'Telefone inválido: ' || coalesce(r ->> 'phone', ''));
        continue;
      end if;
      if v_phone is null and v_email is null then
        v_skipped := v_skipped + 1;
        v_errors := v_errors || jsonb_build_object('line', v_line, 'reason', 'Sem telefone nem e-mail');
        continue;
      end if;

      -- etiquetas pelo nome (as que não existem são criadas)
      v_tags := '{}';
      if jsonb_typeof(r -> 'tags') = 'array' then
        for v_tag in select btrim(t) from jsonb_array_elements_text(r -> 'tags') t loop
          continue when v_tag = '';
          select id into v_tag_id from public.customer_tags where company_id = v_company and lower(name) = lower(left(v_tag, 40));
          if v_tag_id is null then
            insert into public.customer_tags (company_id, name, color, created_by) values (v_company, left(v_tag, 40), 'blue', auth.uid())
            on conflict (company_id, name) do nothing;
            select id into v_tag_id from public.customer_tags where company_id = v_company and lower(name) = lower(left(v_tag, 40));
          end if;
          if v_tag_id is not null and not (v_tag_id = any(v_tags)) then
            v_tags := v_tags || v_tag_id;
          end if;
        end loop;
      end if;

      -- o contato que já existe: o mesmo telefone (com ou sem o 9) ou, sem telefone, o mesmo e-mail
      k := null;
      if v_phone is not null then
        select * into k from public.contacts where company_id = v_company and public.phone_key(phone) = public.phone_key(v_phone);
      else
        select * into k from public.contacts where company_id = v_company and lower(email) = v_email order by created_at limit 1;
      end if;

      if k.id is null then
        insert into public.contacts (company_id, name, phone, email, organization, notes, tags, instance_id, created_by)
        values (v_company, coalesce(v_name, v_phone, v_email), v_phone, v_email, v_org, v_notes, v_tags, v_imp.instance_id, auth.uid())
        returning * into k;
        v_created := v_created + 1;
        v_changed := true;
      else
        -- só completa o que faltava; o que já está cadastrado não é trocado
        v_new_tags := coalesce((select array_agg(distinct x) from unnest(k.tags || v_tags) x), '{}');
        v_changed := (nullif(btrim(coalesce(k.email, '')), '') is null and v_email is not null)
                  or (nullif(btrim(coalesce(k.organization, '')), '') is null and v_org is not null)
                  or (nullif(btrim(coalesce(k.notes, '')), '') is null and v_notes is not null)
                  or (k.phone is null and v_phone is not null)
                  or (k.instance_id is null and v_imp.instance_id is not null)
                  or (v_new_tags is distinct from coalesce(k.tags, '{}') and cardinality(v_new_tags) > cardinality(coalesce(k.tags, '{}')));
        if v_changed then
          update public.contacts c
             set email = coalesce(nullif(btrim(coalesce(c.email, '')), ''), v_email),
                 organization = coalesce(nullif(btrim(coalesce(c.organization, '')), ''), v_org),
                 notes = coalesce(nullif(btrim(coalesce(c.notes, '')), ''), v_notes),
                 phone = case when c.phone is null and v_phone is not null
                               and not exists (select 1 from public.contacts o where o.company_id = v_company and o.id <> c.id and public.phone_key(o.phone) = public.phone_key(v_phone))
                              then v_phone else c.phone end,
                 instance_id = coalesce(c.instance_id, v_imp.instance_id),
                 tags = v_new_tags,
                 updated_at = now()
           where c.id = k.id
          returning * into k;
          v_updated := v_updated + 1;
        else
          v_unchanged := v_unchanged + 1;
        end if;
      end if;

      if v_changed and k.phone is not null then
        v_touched := v_touched || k.id;
      end if;
    exception when others then
      v_skipped := v_skipped + 1;
      v_errors := v_errors || jsonb_build_object('line', v_line, 'reason', left(sqlerrm, 160));
    end;
  end loop;

  -- conversas com o mesmo número: o nome e as etiquetas do contato (uma passada só para o lote inteiro)
  if cardinality(v_touched) > 0 then
    update public.private_chats c
       set name = left(x.name, 120), tags = x.tags
      from public.contacts x
     where x.id = any(v_touched) and c.company_id = v_company and c.phone is not null
       and public.phone_key(c.phone) = public.phone_key(x.phone)
       and (c.name is distinct from left(x.name, 120) or c.tags is distinct from x.tags);
  end if;

  update public.contact_imports
     set processed = processed + jsonb_array_length(p_rows),
         created = created + v_created, updated = updated + v_updated,
         unchanged = unchanged + v_unchanged, skipped = skipped + v_skipped,
         errors = (select coalesce(jsonb_agg(e), '[]') from (select e from jsonb_array_elements(errors || v_errors) e limit 100) x)
   where id = p_import_id
  returning * into v_imp;
  return jsonb_build_object('processed', v_imp.processed, 'created', v_imp.created, 'updated', v_imp.updated,
                            'unchanged', v_imp.unchanged, 'skipped', v_imp.skipped);
end;
$$;

revoke all on function public.import_contacts_chunk(uuid, jsonb) from public, anon;
grant execute on function public.import_contacts_chunk(uuid, jsonb) to authenticated;

notify pgrst, 'reload schema';
$mig0235$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0236_group_handoffs.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0236', $mig0236$
-- =====================================================================
-- Encaminhar a conversa de um grupo para outro setor.
--
-- Caso: o cliente fala com o Cível, mas tem um assunto trabalhista. Alguém do Cível encaminha a conversa
-- para o setor Trabalhista, com um recado. O setor de destino:
--   * recebe um aviso (push) e vê a conversa em "Aguardando resposta › Encaminhadas para o meu setor";
--   * passa a ENXERGAR o grupo e a RESPONDER pelo grupo enquanto o encaminhamento estiver aberto;
--   * o grupo some da lista de pendências do setor de origem enquanto isso (a pendência fica só com o destino).
-- O encaminhamento fecha quando alguém do setor de destino conclui, ou quando responde o cliente pelo grupo.
-- O grupo continua no setor de origem (groups.sector_id não muda); a permissão do destino só vale com o encaminhamento aberto.
-- =====================================================================

create table if not exists public.group_handoffs (
  id                uuid primary key default gen_random_uuid(),
  company_id        uuid not null references public.companies(id) on delete cascade,
  group_id          uuid not null references public.groups(id) on delete cascade,
  from_sector_id    uuid references public.sectors(id) on delete set null,
  to_sector_id      uuid not null references public.sectors(id) on delete cascade,
  requested_by      uuid references public.profiles(id) on delete set null,
  requested_by_name text,
  message_id        uuid references public.messages(id) on delete set null,
  note              text not null check (length(btrim(note)) between 1 and 1000),
  status            text not null default 'open' check (status in ('open', 'done')),
  created_at        timestamptz not null default now(),
  done_at           timestamptz,
  done_by           uuid references public.profiles(id) on delete set null
);
create index if not exists group_handoffs_group_idx on public.group_handoffs (group_id, created_at desc);
create index if not exists group_handoffs_open_to_idx on public.group_handoffs (to_sector_id) where status = 'open';
create unique index if not exists group_handoffs_one_open_idx on public.group_handoffs (group_id, to_sector_id) where status = 'open';

-- grupos com encaminhamento aberto para algum setor do usuário
create or replace function public.my_handoff_group_ids()
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(distinct h.group_id), '{}')
    from public.group_handoffs h
    join public.sector_members sm on sm.sector_id = h.to_sector_id and sm.user_id = auth.uid()
   where h.status = 'open' and h.company_id = public.current_company_id()
$$;
revoke all on function public.my_handoff_group_ids() from public, anon;
grant execute on function public.my_handoff_group_ids() to authenticated;

alter table public.group_handoffs enable row level security;
drop policy if exists group_handoffs_read on public.group_handoffs;
create policy group_handoffs_read on public.group_handoffs for select to authenticated
  using (company_id = public.current_company_id() and (group_id = any(public.visible_group_ids())));
revoke all on public.group_handoffs from anon, authenticated;
grant select on public.group_handoffs to authenticated;

-- ------------------------------------------------ visibilidade e permissões (base: 0129)
create or replace function public.visible_group_ids()
returns uuid[] language sql stable security definer set search_path = public as $$
  select case
    when not public.is_active_user() then '{}'::uuid[]
    when exists (select 1 from public.profiles where id = auth.uid() and role = 'agenda' and not platform_admin) then '{}'::uuid[]
    when public.is_admin() or public.in_general_sector() then
      coalesce((select array_agg(g.id) from public.groups g where g.company_id = public.current_company_id()), '{}')
    else coalesce((
      select array_agg(distinct x.id) from (
        select g.id
        from public.groups g
        join public.sector_members sm on sm.sector_id = g.sector_id and sm.user_id = auth.uid()
        where g.company_id = public.current_company_id()
        union all
        select unnest(public.my_responsible_group_ids())
        union all
        select unnest(public.my_handoff_group_ids())   -- encaminhados para o meu setor
      ) x), '{}')
  end
$$;

create or replace function public.has_group_permission(p_group_id uuid, p_permission text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.groups where id = p_group_id and company_id = public.current_company_id())
     and public.is_active_user()
     and (p_permission = 'view' or public.can_write())
     and (public.is_admin()
          -- responsável pelo grupo: vê, responde, cuida das demandas e dos alertas
          or (p_permission in ('view', 'reply', 'demands', 'alerts') and p_group_id = any(public.my_responsible_group_ids()))
          -- encaminhado para o meu setor: vê e responde (0236)
          or (p_permission in ('view', 'reply') and p_group_id = any(public.my_handoff_group_ids()))
          or exists (
       select 1
       from public.groups g
       join public.sectors s on s.id = g.sector_id
                             or s.id = public.general_sector_id(g.company_id)   -- setor padrão: todos os grupos (0129)
       join public.sector_members sm on sm.sector_id = s.id and sm.user_id = auth.uid()
       where g.id = p_group_id
         and case p_permission
               when 'view' then true
               when 'reply' then true  -- todos respondem nos grupos que veem (0094)
               when 'demands' then s.can_manage_demands
               when 'alerts' then s.can_handle_alerts
               else false
             end
     ))
$$;

create or replace function public.my_permissions()
returns jsonb language sql stable security definer set search_path = public as $$
  with grants as (
    -- cada grupo com as permissões dos meus setores (o setor padrão vale para todos os grupos, 0129)
    select g.id, s.can_reply, s.can_manage_demands, s.can_handle_alerts
      from public.groups g
      join public.sectors s on s.id = g.sector_id or s.id = public.general_sector_id(g.company_id)
      join public.sector_members sm on sm.sector_id = s.id and sm.user_id = auth.uid()
     where g.company_id = public.current_company_id()
  )
  select jsonb_build_object(
    'admin', public.is_admin(),
    'platform_admin', public.is_platform_admin(),
    'company_id', public.current_company_id(),
    'sectors', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'can_reply', s.can_reply,
                                          'can_manage_demands', s.can_manage_demands,
                                          'can_handle_alerts', s.can_handle_alerts) order by s.name)
      from public.sectors s join public.sector_members sm on sm.sector_id = s.id
      where sm.user_id = auth.uid() and s.company_id = public.current_company_id()), '[]'::jsonb),
    -- grupos encaminhados para o meu setor também aceitam resposta (0236)
    'reply_groups', coalesce((
      select jsonb_agg(distinct x.id)
        from (select id from grants where can_reply union select unnest(public.my_handoff_group_ids())) x), '[]'::jsonb),
    'demand_groups', coalesce((select jsonb_agg(distinct id) from grants where can_manage_demands), '[]'::jsonb),
    'alert_groups', coalesce((select jsonb_agg(distinct id) from grants where can_handle_alerts), '[]'::jsonb)
  )
  where public.is_active_user()
$$;

-- ------------------------------------------------ encaminhar / concluir
create or replace function public.create_group_handoff(p_group uuid, p_to_sector uuid, p_note text, p_message uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_group   public.groups%rowtype;
  v_sector  public.sectors%rowtype;
  v_note    text := btrim(coalesce(p_note, ''));
  v_name    text;
  v_id      uuid;
begin
  if not public.is_active_user() or not public.can_write() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select * into v_group from public.groups where id = p_group and company_id = v_company;
  if not found or not public.has_group_permission(p_group, 'view') then
    raise exception 'Grupo não encontrado.';
  end if;
  select * into v_sector from public.sectors where id = p_to_sector and company_id = v_company;
  if not found then
    raise exception 'Setor não encontrado.';
  end if;
  if v_sector.id is not distinct from v_group.sector_id then
    raise exception 'O grupo já é do setor %.', v_sector.name;
  end if;
  if v_note = '' then
    raise exception 'Escreva o recado para o setor.';
  end if;
  if length(v_note) > 1000 then
    raise exception 'O recado passa de 1000 caracteres.';
  end if;
  if p_message is not null and not exists (select 1 from public.messages where id = p_message and group_id = p_group) then
    p_message := null;
  end if;
  if exists (select 1 from public.group_handoffs where group_id = p_group and to_sector_id = p_to_sector and status = 'open') then
    raise exception 'Esta conversa já está encaminhada para o setor %.', v_sector.name;
  end if;

  select coalesce(nullif(btrim(full_name), ''), email) into v_name from public.profiles where id = auth.uid();
  insert into public.group_handoffs (company_id, group_id, from_sector_id, to_sector_id, requested_by, requested_by_name, message_id, note)
  values (v_company, p_group, v_group.sector_id, p_to_sector, auth.uid(), v_name, p_message, v_note)
  returning id into v_id;

  -- aviso (push) para o setor de destino, menos quem encaminhou
  perform public.queue_push(
    v_company, 'alert', 'users',
    '↪️ Conversa encaminhada para ' || v_sector.name,
    concat_ws(' · ', v_group.name, left(v_note, 160)),
    '/groups/' || p_group,
    p_group,
    coalesce((select array_agg(sm.user_id) from public.sector_members sm
               join public.profiles p on p.id = sm.user_id and p.active
              where sm.sector_id = p_to_sector and sm.user_id is distinct from auth.uid()), '{}'),
    'handoff:' || p_group, 'handoff:' || v_id);
  return v_id;
end;
$$;
revoke all on function public.create_group_handoff(uuid, uuid, text, uuid) from public, anon;
grant execute on function public.create_group_handoff(uuid, uuid, text, uuid) to authenticated;

create or replace function public.resolve_group_handoff(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_h public.group_handoffs%rowtype;
begin
  select * into v_h from public.group_handoffs where id = p_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Encaminhamento não encontrado.';
  end if;
  if not (public.is_admin()
          or v_h.requested_by = auth.uid()
          or exists (select 1 from public.sector_members where sector_id = v_h.to_sector_id and user_id = auth.uid())) then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update public.group_handoffs set status = 'done', done_at = now(), done_by = auth.uid()
   where id = p_id and status = 'open';
end;
$$;
revoke all on function public.resolve_group_handoff(uuid) from public, anon;
grant execute on function public.resolve_group_handoff(uuid) to authenticated;

-- quem é do setor de destino respondeu o cliente pelo grupo: encaminhamento concluído
create or replace function public.handoff_done_on_reply()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.created_by is not null then
    update public.group_handoffs h
       set status = 'done', done_at = now(), done_by = new.created_by
     where h.group_id = new.group_id and h.status = 'open'
       and exists (select 1 from public.sector_members sm where sm.sector_id = h.to_sector_id and sm.user_id = new.created_by);
  end if;
  return new;
end;
$$;
drop trigger if exists handoff_done_on_reply on public.outgoing_messages;
create trigger handoff_done_on_reply after insert on public.outgoing_messages
  for each row execute function public.handoff_done_on_reply();
$mig0236$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0237_handoff_in_conversation.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0237', $mig0237$
-- =====================================================================
-- O recado do encaminhamento para outro setor (0236) entra na conversa do grupo, na mesma linha das entradas e saídas de
-- participantes: "Ana encaminhou a conversa para Comercial: “recado”".
--  * group_events ganha o tipo 'handoff' e a coluna detail ({to_sector, note}).
--  * create_group_handoff grava a linha junto com o encaminhamento.
-- =====================================================================

alter table public.group_events add column if not exists detail jsonb;
alter table public.group_events drop constraint if exists group_events_type_check;
alter table public.group_events add constraint group_events_type_check check (type in ('added', 'joined', 'removed', 'left', 'handoff'));

create or replace function public.create_group_handoff(p_group uuid, p_to_sector uuid, p_note text, p_message uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_group   public.groups%rowtype;
  v_sector  public.sectors%rowtype;
  v_note    text := btrim(coalesce(p_note, ''));
  v_name    text;
  v_id      uuid;
begin
  if not public.is_active_user() or not public.can_write() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select * into v_group from public.groups where id = p_group and company_id = v_company;
  if not found or not public.has_group_permission(p_group, 'view') then
    raise exception 'Grupo não encontrado.';
  end if;
  select * into v_sector from public.sectors where id = p_to_sector and company_id = v_company;
  if not found then
    raise exception 'Setor não encontrado.';
  end if;
  if v_sector.id is not distinct from v_group.sector_id then
    raise exception 'O grupo já é do setor %.', v_sector.name;
  end if;
  if v_note = '' then
    raise exception 'Escreva o recado para o setor.';
  end if;
  if length(v_note) > 1000 then
    raise exception 'O recado passa de 1000 caracteres.';
  end if;
  if p_message is not null and not exists (select 1 from public.messages where id = p_message and group_id = p_group) then
    p_message := null;
  end if;
  if exists (select 1 from public.group_handoffs where group_id = p_group and to_sector_id = p_to_sector and status = 'open') then
    raise exception 'Esta conversa já está encaminhada para o setor %.', v_sector.name;
  end if;

  select coalesce(nullif(btrim(full_name), ''), email) into v_name from public.profiles where id = auth.uid();
  insert into public.group_handoffs (company_id, group_id, from_sector_id, to_sector_id, requested_by, requested_by_name, message_id, note)
  values (v_company, p_group, v_group.sector_id, p_to_sector, auth.uid(), v_name, p_message, v_note)
  returning id into v_id;

  -- linha na conversa do grupo, como as de entrada e saída de participantes (0237)
  insert into public.group_events (company_id, group_id, type, people, actor, detail)
  values (v_company, p_group, 'handoff', '[]'::jsonb, jsonb_build_object('name', coalesce(v_name, 'Alguém')),
          jsonb_build_object('to_sector', v_sector.name, 'note', v_note));

  -- aviso (push) para o setor de destino, menos quem encaminhou
  perform public.queue_push(
    v_company, 'alert', 'users',
    '↪️ Conversa encaminhada para ' || v_sector.name,
    concat_ws(' · ', v_group.name, left(v_note, 160)),
    '/groups/' || p_group,
    p_group,
    coalesce((select array_agg(sm.user_id) from public.sector_members sm
               join public.profiles p on p.id = sm.user_id and p.active
              where sm.sector_id = p_to_sector and sm.user_id is distinct from auth.uid()), '{}'),
    'handoff:' || p_group, 'handoff:' || v_id);
  return v_id;
end;
$$;
revoke all on function public.create_group_handoff(uuid, uuid, text, uuid) from public, anon;
grant execute on function public.create_group_handoff(uuid, uuid, text, uuid) to authenticated;

notify pgrst, 'reload schema';
$mig0237$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0238_document_demand_confirm.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0238', $mig0238$
-- =====================================================================
-- Demanda de documento só abre com confirmação. O worker deixa a proposta em messages.doc_ai->'demand_proposal'
-- (descrição, tipo, prazo, status 'pending'); a equipe vê uma tela com o que é o documento, o prazo e a ação e
-- confirma (cria a demanda, origem 'document') ou dispensa.
-- =====================================================================

create or replace function public.confirm_document_demand(
  p_message_id uuid,
  p_description text default null,
  p_promised_at timestamptz default null,
  p_actor text default null
) returns public.demands
language plpgsql security definer set search_path = public as $$
declare
  v_msg  public.messages%rowtype;
  v_prop jsonb;
  v_d    public.demands%rowtype;
begin
  if not public.can_manage_demands() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select m.* into v_msg from public.messages m
   join public.groups g on g.id = m.group_id
   where m.id = p_message_id and g.company_id = public.current_company_id();
  if not found then raise exception 'Mensagem não encontrada'; end if;
  v_prop := v_msg.doc_ai -> 'demand_proposal';
  if v_prop is null then raise exception 'Este documento não tem demanda proposta'; end if;

  v_d := public.create_demand(
    v_msg.group_id,
    coalesce(nullif(trim(p_description), ''), v_prop ->> 'description'),
    p_message_id,
    v_prop ->> 'type',
    null,
    coalesce(p_promised_at, (v_prop ->> 'promised_at')::timestamptz),
    'document',
    coalesce(p_actor, 'Confirmada pela equipe (documento)')
  );
  update public.messages
     set doc_ai = jsonb_set(doc_ai, '{demand_proposal,status}', '"confirmed"')
   where id = p_message_id;
  return v_d;
end;
$$;

create or replace function public.dismiss_document_demand(p_message_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.can_manage_demands() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update public.messages m
     set doc_ai = jsonb_set(m.doc_ai, '{demand_proposal,status}', '"dismissed"')
   where m.id = p_message_id
     and m.doc_ai -> 'demand_proposal' is not null
     and exists (select 1 from public.groups g where g.id = m.group_id and g.company_id = public.current_company_id());
end;
$$;

revoke all on function public.confirm_document_demand(uuid, text, timestamptz, text) from public, anon;
revoke all on function public.dismiss_document_demand(uuid) from public, anon;
grant execute on function public.confirm_document_demand(uuid, text, timestamptz, text) to authenticated;
grant execute on function public.dismiss_document_demand(uuid) to authenticated;

notify pgrst, 'reload schema';
$mig0238$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0239_broadcasts_granted.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0239', $mig0239$
-- =====================================================================
-- Disparos liberados por pessoa.
--
-- Por padrão os disparos (0150) continuam só do administrador da plataforma. Agora o administrador da empresa pode liberar
-- a tela Disparos para uma pessoa em Configurações › Pessoas (profiles.screen_access, 0192): can_use_broadcasts() vale para
-- o administrador da plataforma e para quem recebeu a liberação '/broadcasts'. Tudo que já usa essa função (campanhas,
-- públicos, opt-outs, gatilhos) passa a respeitar a liberação; o ritmo de envio (Configurações do disparo) segue só do
-- administrador da plataforma, pela tela.
-- =====================================================================

create or replace function public.can_use_broadcasts()
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_active_user() and (public.is_platform_admin() or public.has_screen_access('/broadcasts'))
$$;
revoke all on function public.can_use_broadcasts() from public, anon;
grant execute on function public.can_use_broadcasts() to authenticated;
$mig0239$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0240_chatbot.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0240', $mig0240$
-- =====================================================================
-- Chatbot de atendimento (conversas privadas): primeira mensagem, menu de opções e direcionamento para setores.
--
-- NASCE DESLIGADO: chatbot_settings.enabled é falso por padrão e, sem a linha da empresa, o worker não faz nada.
-- Nada do que já funciona muda enquanto um administrador não ligar em Configurações › Atendimento › Chatbot.
--
-- O WhatsApp não entrega botões de verdade a números comuns; o "botão" é uma lista numerada ("1 - Financeiro"):
-- o cliente responde com o número (ou o texto da opção).
--
--  * chatbot_settings: uma linha por empresa (liga/desliga, primeira mensagem, textos, tempos).
--  * chatbot_options:  as opções do menu. kind = 'sector' (direciona para um setor e avisa quem é dele),
--                      'message' (responde um texto personalizado e volta ao menu) ou 'human' (chama um atendente).
--  * chatbot_sessions: em que ponto cada conversa está (no menu ou já direcionada). Com a conversa direcionada o
--                      robô fica em silêncio até passar o prazo de "recomeçar".
-- =====================================================================

create table if not exists public.chatbot_settings (
  company_id      uuid primary key default public.default_company_id() references public.companies(id) on delete cascade,
  enabled         boolean not null default false,
  welcome_message text not null default 'Olá! 👋 Seja bem-vindo(a). Eu sou o assistente virtual e vou direcionar o seu atendimento.',
  menu_prompt     text not null default 'Com qual setor você quer falar? Responda com o número da opção:',
  invalid_message text not null default 'Não entendi sua resposta. 😅 Responda apenas com o número de uma das opções:',
  handoff_message text not null default 'Certo! Já avisamos o setor {setor}. Em instantes alguém vai continuar o seu atendimento.',
  -- depois deste tempo sem mensagens, o cliente recebe a primeira mensagem de novo
  reset_hours     int  not null default 12 check (reset_hours between 1 and 168),
  -- respostas inválidas seguidas antes de chamar um atendente
  max_invalid     int  not null default 2  check (max_invalid between 1 and 5),
  updated_at      timestamptz not null default now(),
  updated_by      uuid references public.profiles(id) on delete set null
);

create table if not exists public.chatbot_options (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null default public.default_company_id() references public.companies(id) on delete cascade,
  position    int  not null default 0,
  label       text not null check (length(btrim(label)) between 1 and 80),
  kind        text not null default 'sector' check (kind in ('sector', 'message', 'human')),
  sector_id   uuid references public.sectors(id) on delete set null,
  -- texto personalizado: no 'message' é a resposta; nos demais, substitui a mensagem padrão de direcionamento
  reply       text not null default '' check (length(reply) <= 1000),
  enabled     boolean not null default true,
  created_at  timestamptz not null default now()
);
create index if not exists chatbot_options_company_idx on public.chatbot_options (company_id, position);

create table if not exists public.chatbot_sessions (
  chat_id       uuid primary key references public.private_chats(id) on delete cascade,
  company_id    uuid not null references public.companies(id) on delete cascade,
  status        text not null default 'menu' check (status in ('menu', 'handoff')),
  invalid_count int  not null default 0,
  option_id     uuid references public.chatbot_options(id) on delete set null,
  option_label  text,
  sector_id     uuid references public.sectors(id) on delete set null,
  sector_name   text,
  started_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  handoff_at    timestamptz
);
create index if not exists chatbot_sessions_company_idx on public.chatbot_sessions (company_id, updated_at desc);

alter table public.chatbot_settings enable row level security;
alter table public.chatbot_options  enable row level security;
alter table public.chatbot_sessions enable row level security;

drop policy if exists chatbot_settings_read on public.chatbot_settings;
create policy chatbot_settings_read on public.chatbot_settings for select
  using ((select public.is_active_user()) and company_id = (select public.current_company_id()));
drop policy if exists chatbot_settings_admin on public.chatbot_settings;
create policy chatbot_settings_admin on public.chatbot_settings for all
  using ((select public.is_admin()) and company_id = (select public.current_company_id()))
  with check ((select public.is_admin()) and company_id = (select public.current_company_id()));

drop policy if exists chatbot_options_read on public.chatbot_options;
create policy chatbot_options_read on public.chatbot_options for select
  using ((select public.is_active_user()) and company_id = (select public.current_company_id()));
drop policy if exists chatbot_options_admin on public.chatbot_options;
create policy chatbot_options_admin on public.chatbot_options for all
  using ((select public.is_admin()) and company_id = (select public.current_company_id()))
  with check ((select public.is_admin()) and company_id = (select public.current_company_id()));

-- direcionamentos: leitura para a empresa (a escrita é do worker, com a chave de serviço)
drop policy if exists chatbot_sessions_read on public.chatbot_sessions;
create policy chatbot_sessions_read on public.chatbot_sessions for select
  using ((select public.is_active_user()) and company_id = (select public.current_company_id()));
$mig0240$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0241_chatbot_poll.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0241', $mig0241$
-- =====================================================================
-- Chatbot de atendimento: menu em enquete do WhatsApp (o cliente toca na opção, sem digitar).
--
--  * chatbot_settings.menu_style: 'numbered' (lista numerada no texto, o padrão: nada muda) ou 'poll' (enquete).
--  * chatbot_polls: cada enquete enviada (id no WhatsApp, conversa, opções na ordem e a mensagem serializada, a chave
--    para decifrar os votos). Só o worker grava e lê (chave de serviço); sem política, o painel não enxerga.
-- Segue desligado por padrão e continua valendo o número digitado como reserva.
-- =====================================================================

alter table public.chatbot_settings add column if not exists menu_style text not null default 'numbered';
alter table public.chatbot_settings drop constraint if exists chatbot_settings_menu_style_check;
alter table public.chatbot_settings add constraint chatbot_settings_menu_style_check check (menu_style in ('numbered', 'poll'));

create table if not exists public.chatbot_polls (
  poll_wa_id   text primary key,
  company_id   uuid not null references public.companies(id) on delete cascade,
  chat_id      uuid not null references public.private_chats(id) on delete cascade,
  instance_id  uuid not null references public.whatsapp_instances(id) on delete cascade,
  jid          text not null,
  option_ids   uuid[] not null default '{}',
  poll_message text,
  created_at   timestamptz not null default now()
);
create index if not exists chatbot_polls_chat_idx on public.chatbot_polls (chat_id, created_at desc);
alter table public.chatbot_polls enable row level security;
$mig0241$);
commit;

-- >>>>>>>>>>>>>>>>>>>> 0242_chatbot_tests.sql <<<<<<<<<<<<<<<<<<<<
select public._apply_migration('0242', $mig0242$
-- =====================================================================
-- Testar o chatbot sem ativá-lo no sistema.
--
-- O administrador informa o próprio número em Configurações › Atendimento › Chatbot e clica em "Enviar teste": o worker
-- manda uma mensagem de convite para esse número e, por 30 minutos, o chatbot responde SÓ a essa conversa, com a
-- configuração salva, mesmo desligado. Os demais clientes não são afetados e o teste não avisa nenhum setor.
--
--  * chatbot_tests: o pedido (painel grava, worker atende). status: pending → active (convite enviado) → expired,
--                   ou failed (com o motivo em `error`).
-- =====================================================================

create table if not exists public.chatbot_tests (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null default public.default_company_id() references public.companies(id) on delete cascade,
  instance_id uuid not null references public.whatsapp_instances(id) on delete cascade,
  phone       text not null check (phone ~ '^[0-9]{10,15}$'),
  status      text not null default 'pending' check (status in ('pending', 'active', 'expired', 'failed')),
  error       text,
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz
);
create index if not exists chatbot_tests_company_idx on public.chatbot_tests (company_id, created_at desc);
create index if not exists chatbot_tests_pending_idx on public.chatbot_tests (created_at) where status in ('pending', 'active');

alter table public.chatbot_tests enable row level security;

drop policy if exists chatbot_tests_read on public.chatbot_tests;
create policy chatbot_tests_read on public.chatbot_tests for select
  using ((select public.is_admin()) and company_id = (select public.current_company_id()));
drop policy if exists chatbot_tests_insert on public.chatbot_tests;
create policy chatbot_tests_insert on public.chatbot_tests for insert
  with check ((select public.is_admin()) and company_id = (select public.current_company_id()) and status = 'pending');
$mig0242$);
commit;

-- segurança (0095): reaplica a trava de acesso sem login, também nas funções criadas acima
do $lock$ begin if to_regprocedure('public.lock_down_public_access()') is not null then perform public.lock_down_public_access(); end if; end $lock$;
commit;

notify pgrst, 'reload schema';

-- ---------------------------------------------------------------------
-- Conferência: o SQL Editor mostra esta tabela no final.
-- Todas as linhas com "OK" = banco atualizado.
-- ---------------------------------------------------------------------
select item as "Item", case when ok then 'OK' else 'FALTANDO' end as "Situação"
from (values
  (1, 'Indicadores e configurações (0008)', to_regclass('public.indicators') is not null),
  (2, 'Horário comercial nos indicadores (0009)', to_regprocedure('public.business_seconds(timestamptz,timestamptz,jsonb)') is not null),
  (3, 'Demandas (0010)', to_regclass('public.demands') is not null),
  (4, 'Blocos 3 e 4 de indicadores (0011)', to_regprocedure('public.ind_grupos_silenciosos(jsonb,jsonb)') is not null),
  (5, 'Responder pelo sistema (0012)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'reply_allowed')),
  (6, 'Um worker por vez (0013)', to_regclass('public.worker_lock') is not null),
  (7, 'Reincidência de falta de resposta (0014)', to_regprocedure('public.ind_reincidencia_sem_resposta(jsonb,jsonb)') is not null),
  (8, 'Alerta de reincidência (0015)', exists (select 1 from public.alert_rules where type = 'recurrence')),
  (9, 'Horários de pico com resumo (0016)', (select description like 'Quando os clientes mais escrevem%' from public.indicators where key = 'horarios_pico')),
  (10, 'Pendentes por grupo e arquivos recebidos (0017)', to_regprocedure('public.ind_arquivos_recebidos(jsonb,jsonb)') is not null),
  (11, 'Tempo de resposta desde a última mensagem do cliente (0018)',
      exists (select 1 from pg_proc where proname = 'ingest_message' and pronamespace = 'public'::regnamespace
              and obj_description(oid, 'pg_proc') ~ '00(18|37|43)')),
  (12, 'Análise "Precisa de resposta?" (0019)', to_regprocedure('public.ind_analise_sem_resposta(jsonb,jsonb)') is not null),
  (13, 'Arquivos sem visualização (0020)', to_regprocedure('public.mark_media_seen(uuid,uuid)') is not null),
  (14, 'Início e fechamento das conversas (0021)', to_regprocedure('public.ind_conversas_ciclo(jsonb,jsonb)') is not null),
  (15, 'Acompanhamento do dia (0022)', to_regprocedure('public.ind_dia_hora_a_hora(jsonb,jsonb)') is not null),
  (16, 'Painel de grupos (0023)', to_regprocedure('public.groups_panel()') is not null),
  (17, 'Configuração do alerta de nova mensagem (0024)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'msg_alert_auto_close')),
  (18, 'Alertas em tela e SLA excedido (0025)', to_regprocedure('public.sla_breaches()') is not null),
  (19, 'Demandas pelo compromisso da equipe (0026)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'demand_commitment_enabled')),
  (20, 'Setores e permissões por setor (0027)', to_regclass('public.sectors') is not null
      and (select not prosecdef from pg_proc where oid = 'public.indicator_values(timestamptz,timestamptz,uuid,uuid)'::regprocedure)),
  (21, 'Gatilhos de compromisso para demandas (0028)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'demand_commitment_verbs')),
  (22, 'Visão da gestão no dashboard (0029)', to_regprocedure('public.management_summary(timestamptz,timestamptz,uuid,uuid)') is not null),
  (23, 'Multiempresa (0030)', to_regclass('public.companies') is not null
      and to_regprocedure('public.create_company(text,text,text,text,text,integer,integer,text)') is not null),
  (24, 'Menus liberados por empresa (0031)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'menu_access')),
  (25, 'Aviso por voz (0032)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'msg_alert_voice')),
  (26, 'Aviso por voz nas regras de alerta (0033)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'alert_rules' and column_name = 'voice')),
  (27, 'Opções do aviso por voz (0034)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'msg_alert_voice_templates')),
  (28, 'Perfil somente ver painéis (0035)', to_regprocedure('public.can_write()') is not null),
  (29, 'Membros dos grupos (0036)', to_regclass('public.group_participants') is not null),
  (30, 'Desconsiderar figurinha/emoji (0037)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'messages' and column_name = 'ignored_as_last')),
  (31, 'Imagens e áudios no sistema (0038)', to_regprocedure('public.media_usage()') is not null
      and exists (select 1 from storage.buckets where id = 'media' and not public)),
  (32, 'Responsável pelo grupo (0039)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'groups' and column_name = 'responsible_member_id')),
  (33, 'Recalcular grupos pela equipe (0040)', to_regprocedure('public.recalc_company_groups(uuid)') is not null),
  (34, 'Frases a ignorar (0041)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'ignore_phrases')),
  (35, 'Mensagens rápidas (0042)', to_regclass('public.quick_replies') is not null),
  (36, 'Fechamento da conversa (0043)', (to_regprocedure('public.send_group_message(uuid,text,uuid,boolean)') is not null
       or to_regprocedure('public.send_group_message(uuid,text,uuid,boolean,jsonb)') is not null
       or to_regprocedure('public.send_group_message(uuid,text,uuid,boolean,jsonb,text[])') is not null
       or to_regprocedure('public.send_group_message(uuid,text,uuid,boolean,jsonb,text[],boolean)') is not null)
      and exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'groups' and column_name = 'closed_at')),
  (37, 'Fotos de perfil (0044)', to_regclass('public.contact_avatars') is not null),
  (38, 'Foto de perfil ampliada (0045)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'contact_avatars' and column_name = 'full_path')),
  (39, 'Busca de palavras-chave mais rápida (0046)',
      coalesce(obj_description('public.match_keyword(text,jsonb)'::regprocedure, 'pg_proc'), '') like '%0046%'
      or exists (select 1 from pg_proc where proname = 'match_keyword' and prolang = (select oid from pg_language where lanname = 'plpgsql'))
      -- 0115 refez a busca (padrão das palavras guardado no carregamento)
      or to_regprocedure('public.kw_pattern(jsonb)') is not null),
  (40, 'Nome e telefone do cliente na conversa (0047)', coalesce(pg_get_functiondef('public.group_members(uuid)'::regprocedure) like '%p.lid,%', false)),
  (41, 'Sem mensagens técnicas do WhatsApp (0048)', not exists (select 1 from public.messages
      where message_type in ('secretEncrypted', 'encEventResponse', 'encComment', 'pollResultSnapshot', 'placeholder', 'statusMention'))),
  (42, 'Arquivos e vídeos + equipe com acesso (0049)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'team_members' and column_name = 'user_email')),
  (43, 'Log de atividades (0050)', to_regprocedure('public.platform_activity_log(timestamptz,timestamptz,uuid,text,text,integer,integer)') is not null),
  (44, 'Equipe reconhecida pelo LID (0051)', exists (select 1 from pg_proc where proname in ('recalc_company_groups', 'recalc_company_groups_core', 'recalc_company_reclassify')
      and pronamespace = 'public'::regnamespace and prosrc like '%gp.lid = m.sender_jid%')),
  (45, 'Silenciar grupo retirado (0053)', to_regclass('public.group_mutes') is null and not exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'sectors' and column_name = 'can_mute')),
  (46, 'Silenciar alertas retirado (0055)', to_regclass('public.alert_type_mutes') is null and not exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'sectors' and column_name = 'can_mute_alerts')),
  (47, 'Vários responsáveis por grupo (0056)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'groups' and column_name = 'responsible_member_ids')
      and to_regprocedure('public.my_alert_groups()') is not null),
  (48, 'Grupo sem responsável avisa todos (0057)', coalesce(pg_get_functiondef('public.my_alert_groups()'::regprocedure) like '%cardinality(g.responsible_member_ids) = 0%', false)),
  (49, 'Meus alertas (0058)', to_regprocedure('public.set_my_alerts_off(boolean)') is not null),
  (50, 'Entrega pelo responsável e agenda (0059)', to_regprocedure('public.my_due_demands()') is not null
      and exists (select 1 from pg_trigger where tgname = 'demands_check_delivery')),
  (51, 'Compromissos na agenda (0060)', to_regclass('public.agenda_events') is not null),
  (52, 'Tipos de demanda (0061)', to_regprocedure('public.rename_demand_type(text,text)') is not null),
  (53, 'Reações nas mensagens (0062)', to_regclass('public.message_reactions') is not null),
  (54, 'Responsável vê as próprias demandas (0063)', exists (select 1 from pg_policies where tablename = 'demands' and policyname = 'demands_read'
      and qual like '%my_team_member_ids%')),
  (55, 'Pacotes técnicos barrados no banco (0064)', exists (select 1 from pg_trigger where tgname = 'messages_skip_technical')),
  (56, 'Envio de mensagem sem erro de assignee_id (0065)', coalesce(pg_get_functiondef('public.guard_group_write()'::regprocedure) like '%só são lidos em gravações de demandas%', false)),
  (57, 'Editar e apagar mensagens (0066)', to_regprocedure('public.request_message_action(uuid,text,text)') is not null),
  (58, 'Apagar para mim (0067)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'messages' and column_name = 'hidden_at')),
  (59, 'Entregue e lida (0068)', to_regclass('public.message_receipts') is not null),
  (60, 'Conversas privadas (0069)', to_regclass('public.private_chats') is not null and to_regprocedure('public.start_private_chat(text,text,text)') is not null),
  (61, 'Conversas privadas: arquivos, reações, editar e apagar (0070)', to_regprocedure('public.request_private_action(uuid,text,text,text)') is not null),
  (62, 'Conversas privadas: enviar arquivos e citar (0071)', exists (select 1 from pg_proc where proname = 'send_private_message' and pronamespace = 'public'::regnamespace)),
  (63, 'Sincronizar contatos (0072)', to_regprocedure('public.request_contacts_sync()') is not null),
  (64, 'Contatos com o nome salvo (0073)', to_regprocedure('public.save_wa_contacts(uuid,jsonb)') is not null),
  (65, 'Enviar áudio (0074)', to_regprocedure('public.send_group_message(uuid,text,uuid,boolean,jsonb)') is not null
       or to_regprocedure('public.send_group_message(uuid,text,uuid,boolean,jsonb,text[])') is not null
       or to_regprocedure('public.send_group_message(uuid,text,uuid,boolean,jsonb,text[],boolean)') is not null),
  (66, 'Nome salvo pelo número (0075)', to_regprocedure('public.phone_key(text)') is not null),
  (67, 'Verificação completa cliente × equipe (0076)', to_regclass('public.group_participants_lid_idx') is not null),
  (68, 'Número do LID pela sessão (0077)', to_regprocedure('public.lid_phone(uuid,text)') is not null),
  (69, 'Mensagens sem remetente (0078)', to_regprocedure('public.set_message_sender(uuid,uuid)') is not null),
  (70, 'Membros × atendentes e agenda (0079)', exists (select 1 from pg_proc where proname = 'group_members' and prosrc like '%phone_key%')),
  (71, 'Remetente pela citação (0080)', to_regprocedure('public.identify_message_sender(uuid,text,text,text,uuid,boolean)') is not null),
  (72, 'Remetente pelos membros do grupo (0081)', exists (select 1 from pg_proc where proname in ('recalc_company_groups', 'recalc_company_groups_core', 'recalc_company_reclassify') and prosrc like '%0081%')),
  (73, 'Log do quem enviou? (0082)', exists (select 1 from pg_proc where proname = 'set_message_sender' and prosrc like '%activity_log%')),
  (74, 'Logo da empresa e foto dos atendentes (0083)', to_regprocedure('public.set_company_logo(text)') is not null),
  (75, 'Revisão só dos grupos que mudaram (0084)', to_regprocedure('public.recalc_company_senders(uuid)') is not null),
  (76, 'Meu perfil (0085)', to_regprocedure('public.update_my_profile(text,text)') is not null),
  (77, 'Responsável na lista de membros (0086)', exists (select 1 from pg_proc where proname = 'group_members' and prosrc like '%team_member_id%')),
  (78, 'Responsável vê os seus grupos (0087)', to_regprocedure('public.my_responsible_group_ids()') is not null),
  (79, 'Duração dos áudios (0088)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'messages' and column_name = 'media_seconds')),
  (80, 'Agradecimento depois da equipe (0089)', to_regprocedure('public.is_thanks_after_team(text)') is not null),
  (81, 'Citações nas respostas (0090)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'messages' and column_name = 'quoted_wa_id')),
  (82, 'Aviso ao cliente da demanda (0091)', to_regprocedure('public.demands_notify_client()') is not null),
  (83, 'Aviso de demanda concluída (0092)', to_regprocedure('public.deliver_demand(uuid,text,text)') is not null),
  (84, 'Avisos do sistema sempre vão (0093)', exists (select 1 from pg_proc where proname = 'guard_group_write' and prosrc like '%system_notice%')),
  (85, 'Todos respondem nos grupos (0094)', exists (select 1 from pg_proc where proname = 'has_group_permission' and prosrc like '%(0094)%')),
  (86, 'Sem acesso sem login (0095)', not has_function_privilege('anon', 'public.company_indicator_params(uuid,text)', 'execute')),
  (87, 'LGPD: prazo de guarda e pedidos dos titulares (0096)', to_regprocedure('public.lgpd_person_erase(text)') is not null),
  (88, 'Agenda por usuário (0097)', to_regclass('public.agenda_event_people') is not null),
  (89, 'Notificações push (0098)', to_regprocedure('public.claim_push_deliveries(integer)') is not null),
  (90, 'Push sem avisos atrasados (0099)', coalesce(position('30 minutes' in pg_get_functiondef(to_regprocedure('public.claim_push_deliveries(integer)'))), 0) > 0),
  (91, 'Push: permissões do worker (0100)', coalesce(has_table_privilege('service_role', to_regclass('public.push_events'), 'update'), false)),
  (92, 'Lembretes dos compromissos (0101)', to_regprocedure('public.agenda_reminder_label(integer,boolean)') is not null),
  (93, 'Tipos e repetição dos compromissos (0102)', to_regprocedure('public.delete_agenda_event(uuid,text)') is not null
        and exists (select 1 from pg_trigger where tgname = 'agenda_people_push' and tgrelid = to_regclass('public.agenda_event_people'))),
  (94, 'Etiquetas de clientes (0103)', to_regprocedure('public.set_group_tags(uuid,uuid[])') is not null),
  (95, 'LGPD só para o administrador geral (0104)', exists (select 1 from pg_trigger where tgname = 'app_settings_guard_retention')),
  (96, 'Encaminhar e responder entre conversas (0105)', to_regprocedure('public.forward_message(text,uuid,text,uuid)') is not null),
  (97, 'Avisos no WhatsApp da equipe (0106)', to_regprocedure('public.claim_team_whatsapp(integer)') is not null),
  (98, 'Pessoas e setores sem cadastro duplicado (0107)', to_regprocedure('public.agenda_sectors()') is not null),
  (99, 'Limpeza do que fica sem uso (0108)', to_regprocedure('public.cleanup_old_data()') is not null),
  (100, 'Lista de contatos completa (0109)', to_regprocedure('public.contact_directory(text,integer)') is not null),
  (101, 'Agradecimento respondendo a equipe (0110)', exists (select 1 from public.schema_migrations where version = '0110')),
  (102, 'Reação da equipe conta como resposta (0111)', to_regprocedure('public.answer_by_reaction(uuid)') is not null),
  (103, 'Contatos (0112)', to_regprocedure('public.save_contact(uuid,text,text,text,text,text,uuid[])') is not null),
  (104, 'Contatos com nome e foto (0113)', exists (select 1 from pg_proc where proname = 'contact_directory' and prosrc like '%photo_jid%')),
  (105, 'Conversas privadas por usuário (0114)', coalesce(to_regprocedure('public.assign_private_chat(uuid,uuid)'), to_regprocedure('public.assign_private_chat(uuid,uuid,text)')) is not null),
  (106, 'Dashboard mais rápido (0115)', to_regprocedure('public.dashboard_bundle(timestamptz,timestamptz,uuid,uuid,boolean)') is not null),
  (107, 'Assinatura no privado (0116)', to_regprocedure('public.private_sign_text(uuid,uuid,text)') is not null),
  (108, 'Nome dos contatos sem número mascarado (0117)', to_regprocedure('public.contact_real_name(text)') is not null),
  (109, 'Marcar conversa como não lida (0118)', to_regprocedure('public.mark_private_chat_unread(uuid)') is not null),
  (110, 'Finalizar e transferir atendimento no privado (0119)', to_regprocedure('public.finish_private_chat(uuid)') is not null),
  (111, 'Avisos das conversas privadas (0120)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'app_settings' and column_name = 'private_alert_mine')),
  (112, 'Setor do número de WhatsApp (0121)', to_regprocedure('public.set_instance_sector(uuid,uuid)') is not null),
  (113, 'Grupos no setor do número (0122)', exists (select 1 from pg_proc where proname = 'groups_default_sector' and prosrc like '%whatsapp_instances%')),
  (114, 'Troca de senha no primeiro acesso (0123)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'must_change_password')),
  (115, 'Conversas aguardando para todos (0124)', exists (select 1 from pg_proc where proname = 'private_instance_ok' and (prosrc not like '%sector%' or prosrc like '%in_general_sector%'))),
  (116, 'Conversa assinada pelo WhatsApp fica com o usuário (0125)', exists (select 1 from pg_trigger where tgname = 'private_messages_signer_owner')),
  (117, 'Assinatura sem diferenciar acentos (0126)', to_regprocedure('public.private_name_key(text)') is not null),
  (118, 'Assinatura em qualquer formato (0127)', to_regprocedure('public.private_signature(text)') is not null),
  (119, 'Assinatura para todos os usuários (0128)', to_regprocedure('public.private_signer_names(uuid)') is not null),
  (120, 'Setor padrão vê tudo (0129)', to_regprocedure('public.private_sees_team()') is not null),
  (121, 'Dashboard do privado (0130)', to_regprocedure('public.private_dashboard(timestamptz,timestamptz,uuid,boolean)') is not null),
  (122, 'Dashboard mais rápido (0131)', to_regprocedure('public.ind_responses_calc(jsonb)') is not null),
  (123, 'Recalcular grupos em etapas (0132)', to_regprocedure('public.recalc_company_rebuild(uuid,uuid[])') is not null),
  (124, 'Outro número da empresa conta como empresa (0133)', coalesce(pg_get_functiondef('public.recalc_company_reclassify(uuid)'::regprocedure) like '%0133%', false)),
  (125, 'Privado por setor de novo (0134)', exists (select 1 from pg_proc where proname = 'private_instance_ok' and prosrc like '%in_general_sector%')),
  (126, 'Acompanhamento da plataforma (0135)', to_regprocedure('public.platform_monitor()') is not null),
  (127, 'Anexar arquivos nos grupos (0136)', exists (select 1 from pg_proc where proname = 'send_group_message' and prosrc like '%O arquivo passa de 50 MB%')),
  (128, 'Contato compartilhado clicável (0137)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'messages' and column_name = 'contact_cards')),
  (129, 'Mensagem apagada sem o texto (0138)', to_regprocedure('public.messages_deleted_scrub()') is not null),
  (130, 'Grupo de alertas fora do expediente (0139)', to_regprocedure('public.after_hours_sla_candidates(uuid)') is not null),
  (131, 'Minutos para avisar fora do expediente (0140)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'after_hours_alert_minutes')),
  (132, 'Aviso fora do expediente também das pendências da noite (0141)', coalesce(pg_get_functiondef('public.after_hours_sla_candidates(uuid)'::regprocedure) like '%2 days%', false)),
  (133, 'Um só aviso por grupo fora do expediente (0142)', coalesce(pg_get_functiondef('public.after_hours_sla_candidates(uuid)'::regprocedure) like '%group_jid%', false)),
  (134, 'Liga/desliga do aviso fora do expediente (0143)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'after_hours_alert_enabled')),
  (135, 'Automação de atendimento: acuse, alerta, aviso e cobrança (0144)', to_regclass('public.automation_rules') is not null
      and to_regprocedure('public.resolve_automation_pending(uuid)') is not null),
  (136, 'Chave geral da automação de atendimento (0145)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'app_settings' and column_name = 'automation_enabled')),
  (137, 'Excluir regra encerra a demanda aberta (0146)', to_regprocedure('public.automation_rule_deleted()') is not null),
  (138, 'Mencionar pessoas nas respostas do grupo (0147)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'outgoing_messages' and column_name = 'mentions')),
  (139, 'Índice dos alertas em aberto por grupo (0148)', exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'alerts_group_open_idx')),
  (140, 'Mensagem de encerramento: regras e respostas (0149)', to_regclass('public.closing_flows') is not null and to_regclass('public.closing_surveys') is not null),
  (141, 'Disparos em massa (0150)', to_regclass('public.broadcast_campaigns') is not null and to_regprocedure('public.can_use_broadcasts()') is not null),
  (142, 'Disparos: mídia, variações, públicos salvos, janela, reenvio e opt-out (0151)', to_regclass('public.broadcast_optouts') is not null and to_regclass('public.broadcast_audiences') is not null
      and to_regprocedure('public.broadcast_retry_failed(uuid)') is not null),
  (143, 'Disparos: recorrência, relatório e inatividade (0152)', to_regprocedure('public.broadcast_spawn_due()') is not null and to_regprocedure('public.broadcast_report(uuid)') is not null),
  (144, 'Disparos: gatilhos de etiqueta e aniversário (0153)', to_regclass('public.broadcast_triggers') is not null and to_regprocedure('public.broadcast_triggers_run()') is not null
      and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'contacts' and column_name = 'birthday')),
  (145, 'Gatilhos de disparo: arquivo, variações e janela (0154)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'broadcast_triggers' and column_name = 'media_path')),
  (146, 'Log de atividades ignora o aviso de presença (0155)', 'last_seen_at' = any(public.activity_noise())),
  (147, 'Monitoramento do grupo só para administradores (0156)', exists (select 1 from pg_trigger where tgname = 'groups_monitoring_guard' and not tgisinternal)),
  (148, 'Grupo sem monitoramento guarda as mensagens (0157)', exists (select 1 from pg_proc where proname = 'ingest_message' and pronamespace = 'public'::regnamespace and prosrc like '%untracked%')),
  (149, 'Automação: cobranças em etapas e responsável do setor (0158)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'sectors' and column_name = 'responsible_member_ids')
      and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'automation_rules' and column_name = 'escalation_steps')),
  (150, 'Automação: espera antes do acuse (0159)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'automation_rules' and column_name = 'ack_delay_sec')),
  (151, 'Figurinhas: biblioteca da empresa e envio pelo painel (0160)', to_regclass('public.stickers') is not null
      and exists (select 1 from pg_proc where proname = 'send_group_message' and pronamespace = 'public'::regnamespace and prosrc like '%''sticker''%')),
  (152, 'Recuperar mensagens antigas de um grupo, experimental (0161)', to_regclass('public.history_requests') is not null and to_regprocedure('public.request_history_recovery(uuid,integer)') is not null
      and to_regprocedure('public.request_history_recovery_all(integer,boolean)') is not null),
  (153, 'Administradores como responsáveis de todos os grupos (0162)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'app_settings' and column_name = 'admins_responsible_all')
      and to_regprocedure('public.admin_team_member_ids()') is not null),
  (154, 'Administradores como responsáveis: chave desligada por padrão (0163)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'app_settings' and column_name = 'admins_responsible_all' and column_default = 'false')),
  (155, 'Liberar conversa privada e histórico do atendimento (0164)', to_regclass('public.private_chat_events') is not null
      and to_regprocedure('public.release_private_chat(uuid,text)') is not null),
  (156, 'Diagnóstico de recebimento do grupo e mensagens não abertas (0165)', to_regprocedure('public.group_receive_diagnosis(uuid)') is not null
      and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'groups' and column_name = 'undecrypted_count')),
  (157, 'Cópias do mesmo grupo sincronizadas entre os números (0166)', to_regprocedure('public.sync_group_copies(uuid,integer)') is not null
      and to_regprocedure('public.sync_all_group_copies(integer)') is not null),
  (158, 'Pendência da conversa por regras: empresa ou cliente (0167)', to_regprocedure('public.dismiss_group_followup(uuid)') is not null
      and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'groups' and column_name = 'followup_status')),
  (159, 'Agenda: compromisso particular ou profissional, obrigatório (0168)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'agenda_events' and column_name = 'nature')
      and (to_regprocedure('public.save_agenda_event(uuid,text,text,timestamptz,boolean,uuid[],integer[],uuid,jsonb,text,text)') is not null
           or to_regprocedure('public.save_agenda_event(uuid,text,text,timestamptz,boolean,uuid[],integer[],uuid,jsonb,text,text,timestamptz)') is not null)),
  (160, 'Agenda: compromisso particular aparece só como Ocupado para os outros (0169)', to_regprocedure('public.agenda_busy(timestamptz,timestamptz,uuid[])') is not null),
  (161, 'Agenda: alerta em tela na hora do lembrete (0170)', to_regprocedure('public.my_agenda_reminders()') is not null),
  (162, 'Agenda: aviso em tela ao ser incluído em um compromisso (0171)', exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'agenda_event_people')),
  (163, 'Agenda: hora de término do compromisso (0172)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'agenda_events' and column_name = 'ends_at')
      and to_regprocedure('public.save_agenda_event(uuid,text,text,timestamptz,boolean,uuid[],integer[],uuid,jsonb,text,text,timestamptz)') is not null),
  (164, 'SLA do grupo só para administradores (0173)', coalesce(pg_get_functiondef('public.guard_group_monitoring()'::regprocedure) like '%SLA dos grupos%', false)),
  (165, 'Acompanhamento liberado para os administradores da empresa (0174)', coalesce(pg_get_functiondef('public.platform_monitor()'::regprocedure) like '%veem o acompanhamento%', false)),
  (166, 'Agenda: compromisso de vários dias, término em outro dia (0175)', coalesce(pg_get_functiondef('public.save_agenda_event(uuid,text,text,timestamptz,boolean,uuid[],integer[],uuid,jsonb,text,text,timestamptz)'::regprocedure) like '%até 31 dias%', false)),
  (167, 'Agenda: só quem criou o compromisso pode excluí-lo (0176)', to_regprocedure('public.can_delete_agenda_event(uuid)') is not null),
  (168, 'Pesquisa de mensagens nos grupos e conversas privadas (0177)', to_regprocedure('public.search_group_messages(text,uuid,integer)') is not null and to_regprocedure('public.search_private_messages(text,uuid,integer)') is not null),
  (169, 'Recuperar mensagens das conversas privadas, só administrador geral (0178)', to_regclass('public.private_history_requests') is not null and to_regprocedure('public.request_private_history_recovery(uuid,integer)') is not null),
  (170, 'Conversas privadas unidas por telefone (0179)', to_regprocedure('public.private_phone_key(text)') is not null and to_regprocedure('public.merge_duplicate_private_chats()') is not null),
  (171, 'Acompanhamento: últimas atividades de um usuário (0180)', to_regprocedure('public.user_recent_activity(text,integer)') is not null),
  (172, 'Excluir conversa privada, só administrador geral (0181)', to_regprocedure('public.delete_private_chat(uuid)') is not null),
  (173, 'Enviar contato pela conversa (0182)', to_regprocedure('public.send_group_contact(uuid,text,text,uuid)') is not null and to_regprocedure('public.send_private_contact(uuid,text,text)') is not null),
  (174, 'Painel de conversas privadas (0183)', to_regprocedure('public.private_panel()') is not null),
  (175, 'Painel de privadas: só o que chegou hoje conta como pendente (0184)', coalesce(pg_get_functiondef('public.private_panel()'::regprocedure) like '%desconsidera mensagens anteriores%', false)),
  (176, 'Conversas privadas: mensagem que não pede resposta fora das pendências (0185)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'private_messages' and column_name = 'opens_pending')),
  (177, 'Transferir a conversa privada mantém o histórico e une com a do outro setor (0186)', coalesce(pg_get_functiondef('public.assign_private_chat(uuid,uuid,text)'::regprocedure) like '%passou para o número%', false)),
  (178, 'Ignorar mensagens anteriores a uma data nas pendências (0187)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'app_settings' and column_name = 'pending_ignore_before') and to_regprocedure('public.apply_pending_cutoff(uuid)') is not null),
  (179, 'Painel de privadas: do último cliente que escreveu para o primeiro (0188)', coalesce(pg_get_functiondef('public.private_panel()'::regprocedure) like '%last_client_message_at%', false)),
  (180, 'Situação das notificações dos usuários, só administrador geral (0189)', to_regprocedure('public.platform_notification_status()') is not null),
  (181, 'Contato enviado pela conversa privada sem assinatura, chega com o telefone (0190)', coalesce(pg_get_functiondef('public.private_outgoing_sign()'::regprocedure) like '%''contact''%', false)),
  (182, 'Recuperar mensagens de todas as conversas privadas (0191)', to_regprocedure('public.request_private_history_recovery_all(integer,boolean)') is not null),
  (183, 'Acesso às telas por usuário (0192)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'screen_access')),
  (184, 'Acompanhamento liberado para quem recebeu a tela (0193)', to_regprocedure('public.has_screen_access(text)') is not null),
  (185, 'Alerta em tela de mensagem privada não entregue (0194)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'alerts' and column_name = 'user_ids')),
  (186, 'Histórico de desconexões dos números (0195)', to_regclass('public.whatsapp_connection_log') is not null),
  (187, 'Nova conversa reaproveita a conversa que a pessoa já tem (0196)', coalesce(pg_get_functiondef('public.start_private_chat(text,text,text)'::regprocedure) like '%0196%', false)),
  (188, 'Limpeza das conversas privadas vazias duplicadas (0197)', to_regprocedure('public.cleanup_empty_duplicate_private_chats()') is not null),
  (189, 'Mensagens por período no dashboard (0198)', to_regprocedure('public.messages_by_period(timestamptz,timestamptz,uuid,text,text,uuid)') is not null),
  (190, 'Reenviar mensagem privada não entregue (0199)', to_regprocedure('public.resend_private_message(uuid,uuid)') is not null),
  (191, 'Reenviar mensagem privada sem tique (0200)', exists (select 1 from pg_proc where proname = 'resend_private_message' and pronamespace = 'public'::regnamespace and prosrc like '%coalesce(wa_status, 0) < 2%')),
  (192, 'Reenvio com o nome do responsável (0201)', exists (select 1 from pg_proc where proname = 'resend_private_message' and pronamespace = 'public'::regnamespace and prosrc like '%v_user%')),
  (193, 'Trava de mensagem privada repetida (0202)', exists (select 1 from pg_proc where proname = 'send_private_message' and pronamespace = 'public'::regnamespace and prosrc like '%p_allow_duplicate%')),
  (194, 'Medição do atraso no envio (0203)', to_regprocedure('public.private_send_timing_stats(integer)') is not null),
  (195, 'Registro das quedas do tempo real (0204)', to_regprocedure('public.realtime_client_log_stats(integer)') is not null),
  (196, 'Aviso das conversas privadas por Broadcast (0205)', to_regprocedure('public.private_broadcast()') is not null),
  (197, 'Pendência: motivo, versão das regras e aprendizado (0206)', to_regprocedure('public.followup_review(integer)') is not null),
  (198, 'Revisão e aprendizado do sem resposta (0207)', exists (select 1 from pg_proc where proname = 'mark_group_answered' and pronamespace = 'public'::regnamespace and prosrc like '%no_reply%')),
  (199, 'Marcar como respondida definitivo (0208)', exists (select 1 from pg_proc where proname = 'mark_group_answered' and pronamespace = 'public'::regnamespace and prosrc like '%sustentam o%')),
  (200, 'Correção do registro da revisão (0209)', exists (select 1 from pg_proc where proname = 'mark_group_answered' and pronamespace = 'public'::regnamespace and prosrc like '%v_company%')),
  (201, 'Análise da conversa por IA (0210)', to_regprocedure('public.conversation_ai_summary(integer)') is not null),
  (202, 'Registro das quedas sem tempo em branco (0212)', exists (select 1 from pg_proc where proname = 'log_realtime_event' and pronamespace = 'public'::regnamespace and prosrc like '%p_down_ms is null%')),
  (203, 'Envio no grupo como no privado: fase 2 (0211)', to_regprocedure('public.resend_group_message(uuid,uuid)') is not null),
  (204, 'Pesquisa de conversas privadas por nome ou telefone (0213)', to_regprocedure('public.search_private_chats(text,integer)') is not null),
  (205, 'Motivo das quedas do tempo real (0214)', to_regprocedure('public.realtime_client_log_details(integer)') is not null),
  (206, 'Aviso das telas por Broadcast (0215)', to_regprocedure('public.app_broadcast()') is not null),
  (207, 'Resumo diário dos grupos pendentes no WhatsApp (0216)', to_regprocedure('public.queue_pending_daily()') is not null),
  (208, 'Resumo diário para números escolhidos (0217)', to_regprocedure('public.normalize_whats_phone(text)') is not null),
  (209, 'Testar o resumo diário agora (0218)', to_regprocedure('public.send_pending_daily_test()') is not null),
  (210, 'Resumo diário: sem quantidade e sem grupo repetido (0219)', (select prosrc like '%distinct on (coalesce(g.jid%' from pg_proc where proname = 'pending_daily_body' and pronamespace = 'public'::regnamespace)),
  (211, 'Resumo diário: vários horários e grupos de destino (0220)', to_regprocedure('public.pending_daily_slot(text[],timestamp)') is not null),
  (212, 'Resumo diário: número de envio e só grupos internos (0221)', to_regprocedure('public.internal_group_ids(uuid)') is not null),
  (213, 'Resumo diário: todos os grupos como destino, com marca de interno (0222)', exists (select 1 from pg_proc where proname = 'pending_daily_group_options' and pronamespace = 'public'::regnamespace and pg_get_function_result(oid) like '%internal%')),
  (214, 'Resumo diário: cada grupo uma vez só (0223)', exists (select 1 from pg_proc where proname = 'pending_daily_group_options' and pronamespace = 'public'::regnamespace and pg_get_function_result(oid) like '%jid%')),
  (215, 'Resumo diário: lista de grupos mais rápida (0224)', exists (select 1 from pg_proc where proname = 'pending_daily_group_options' and pronamespace = 'public'::regnamespace and prosrc like '%internal_ids as materialized%')),
  (216, 'Entradas e saídas no grupo, na conversa (0225)', to_regclass('public.group_events') is not null),
  (217, 'Análise de documentos, por regras ou IA (0226)', exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'app_settings' and column_name = 'document_ai_mode')),
  (218, 'Excluir conexão: cascata passa pela trava dos grupos (0227)', (select prosrc like '%exclusão em cascata (0227)%' from pg_proc where proname = 'guard_group_write' and pronamespace = 'public'::regnamespace)),
  (219, 'Isolamento por empresa: correções da auditoria (0228)', to_regprocedure('public.worker_status_view()') is not null),
  (220, 'Resumo diário: grupos de qualquer número (0229)', exists (select 1 from pg_proc where proname = 'pending_daily_targets' and pronamespace = 'public'::regnamespace and prosrc like '%i.status = ''connected''%')),
  (221, 'Relatório de conversas privadas sem interação (0230)', to_regprocedure('public.private_idle_report(integer,integer)') is not null),
  (222, 'Mensagem do cliente apagada não deixa o grupo pendente (0231)', exists (select 1 from pg_trigger where tgname = 'messages_deleted_rebuild' and not tgisinternal)),
  (223, 'Conteúdo bruto das mensagens interativas (0232)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'private_messages' and column_name = 'raw_content')),
  (224, 'Permissão para marcar como respondida e não pendente (0233)', to_regprocedure('public.has_action_access(text)') is not null),
  (225, 'Importar contatos e filtro por número (0234)', to_regclass('public.contact_imports') is not null),
  (226, 'Importar contatos mais rápido (0235)', to_regclass('public.private_chats_company_phone_key_idx') is not null),
  (227, 'Encaminhar conversa para outro setor (0236)', to_regclass('public.group_handoffs') is not null),
  (228, 'Recado do encaminhamento na conversa do grupo (0237)', exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'group_events' and column_name = 'detail')),
  (229, 'Demanda de documento com confirmação (0238)', to_regprocedure('public.confirm_document_demand(uuid,text,timestamptz,text)') is not null),
  (230, 'Disparos liberados por pessoa (0239)', pg_get_functiondef('public.can_use_broadcasts()'::regprocedure) like '%has_screen_access%'),
  (231, 'Chatbot de atendimento, desligado por padrão (0240)', to_regclass('public.chatbot_sessions') is not null),
  (232, 'Chatbot: menu em enquete (0241)', to_regclass('public.chatbot_polls') is not null),
  (233, 'Testar o chatbot sem ativar (0242)', to_regclass('public.chatbot_tests') is not null),
  (234, 'Indicadores no catálogo: ' || (select count(*) from public.indicators), (select count(*) from public.indicators) >= 24)
) as t(ord, item, ok)
order by ord;
