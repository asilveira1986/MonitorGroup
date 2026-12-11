#!/bin/sh
# Gera supabase/atualizar_banco.sql juntando os scripts 0002 em diante, na ordem.
# Uso: sh supabase/build-updates.sh
cd "$(dirname "$0")"
# itens da conferência: (ordem, rótulo com a versão entre parênteses, está aplicado?)
# usados no fim do arquivo e na primeira execução com o controle de versões
CHECKS=$(cat <<'SQL'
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
SQL
)
VERSIONS=$(ls migrations | grep -E '^0[0-9]{3}_' | grep -v '^0001_' | cut -c1-4 | paste -sd, -)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
# cabeçalho: controle dos scripts aplicados (vai no arquivo completo e em cada parte)
{
  echo "-- ====================================================================="
  echo "-- ATUALIZAÇÃO COMPLETA DO BANCO (gerado por supabase/build-updates.sh)"
  echo "-- Junta os scripts 0002 em diante, na ordem. Pode ser executado quantas"
  echo "-- vezes quiser."
  echo "-- Pré-requisito: 0001_schema.sql já executado (instalação inicial)."
  echo "--"
  echo "-- O banco guarda quais scripts já foram aplicados (schema_migrations):"
  echo "-- só os que faltam rodam, então quase nada é travado. Se mesmo assim o"
  echo "-- banco acusar \"deadlock detected\" (o worker e o painel usando as tabelas),"
  echo "-- a parte é repetida sozinha, até 5 vezes. Se ainda assim falhar, o que já"
  echo "-- foi aplicado fica e basta executar de novo."
  echo "-- ====================================================================="
  cat <<'SQL'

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
SQL
  printf '%s\n' "$CHECKS"
  cat <<SQL
      ) as t(ord, item, ok)
      where not coalesce(ok, false)
    \$q\$ into v_fail;
  exception when others then
    v_fail := null; -- banco antigo: aplica tudo (o que já existe é mantido)
  end;
  if v_fail is not null then
    insert into public.schema_migrations (version)
    select v from unnest(string_to_array('$VERSIONS', ',')) v where v < v_fail
    on conflict do nothing;
  end if;
end \$seed\$;
SQL
} > "$TMP/head.sql"
# cada script, no seu trecho
for f in migrations/0*.sql; do
  case "$f" in migrations/0001_*) continue ;; esac
  v=$(basename "$f" | cut -c1-4)
  {
    echo ""
    echo "-- >>>>>>>>>>>>>>>>>>>> $(basename "$f") <<<<<<<<<<<<<<<<<<<<"
    echo "select public._apply_migration('$v', \$mig$v\$"
    cat "$f"
    echo "\$mig$v\$);"
    # grava ao fim de cada script: as travas das tabelas duram só aquele trecho
    echo "commit;"
  } > "$TMP/m$v.sql"
done
# fim: trava de acesso, recarga da API e conferência
{
  echo ""
  echo "-- segurança (0095): reaplica a trava de acesso sem login, também nas funções criadas acima"
  echo "do \$lock\$ begin if to_regprocedure('public.lock_down_public_access()') is not null then perform public.lock_down_public_access(); end if; end \$lock\$;"
  echo "commit;"
  echo ""
  echo "notify pgrst, 'reload schema';"
  cat <<'SQL'

-- ---------------------------------------------------------------------
-- Conferência: o SQL Editor mostra esta tabela no final.
-- Todas as linhas com "OK" = banco atualizado.
-- ---------------------------------------------------------------------
select item as "Item", case when ok then 'OK' else 'FALTANDO' end as "Situação"
from (values
SQL
  printf '%s\n' "$CHECKS"
  cat <<'SQL'
) as t(ord, item, ok)
order by ord;
SQL
} > "$TMP/tail.sql"
cat "$TMP/head.sql" "$TMP"/m*.sql "$TMP/tail.sql" > atualizar_banco.sql

# O SQL Editor do Supabase corta o texto colado perto de 1 MB: o arquivo completo também é
# gerado em partes menores (atualizar_banco_parte1.sql, parte2...), para rodar uma depois da outra.
LIMIT=800000
rm -f atualizar_banco_parte*.sql
n=1
size=0
for f in "$TMP"/m*.sql; do
  sz=$(wc -c < "$f")
  if [ "$size" -gt 0 ] && [ $((size + sz)) -gt "$LIMIT" ]; then
    n=$((n + 1))
    size=0
  fi
  echo "$f" >> "$TMP/parte$n.list"
  size=$((size + sz))
done
i=1
while [ "$i" -le "$n" ]; do
  {
    sed "s/^-- ATUALIZAÇÃO COMPLETA DO BANCO (gerado por supabase\/build-updates.sh)/-- ATUALIZAÇÃO DO BANCO, PARTE $i DE $n (gerado por supabase\/build-updates.sh)\n-- Rode as partes na ordem (1, 2...). Cada uma pode ser repetida./" "$TMP/head.sql"
    cat $(cat "$TMP/parte$i.list")
    if [ "$i" -lt "$n" ]; then
      echo ""
      echo "notify pgrst, 'reload schema';"
      echo "select 'Parte $i de $n concluída. Agora rode a parte $((i + 1)): supabase/atualizar_banco_parte$((i + 1)).sql' as \"Próximo passo\";"
    else
      cat "$TMP/tail.sql"
    fi
  } > "atualizar_banco_parte$i.sql"
  i=$((i + 1))
done
# só a conferência, para checar o banco sem executar tudo de novo
sed -n '/^-- Conferência/,$p' atualizar_banco.sql | sed '1i -- ---------------------------------------------------------------------' > conferir_banco.sql
echo "gerado: supabase/atualizar_banco.sql (e em $n partes: atualizar_banco_parte1..$n.sql) e supabase/conferir_banco.sql"
