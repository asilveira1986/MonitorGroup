# Auditoria de isolamento por empresa

Escopo: revisão do código e das migrations (0001–0225). **Não foi consultado o banco de produção**; o que só o banco
real mostra está em `supabase/auditoria_isolamento.sql` (somente leitura, para rodar no SQL Editor).

## O que está certo
- Todas as 70 tabelas criadas nas migrations têm RLS ligada; as que não têm política (`push_config`, `wa_auth_state`,
  `team_whatsapp_queue`, `broadcast_trigger_log`, `after_hours_sla_notices`, `push_events`, `realtime_client_log`) só
  são acessadas pelo worker (service_role).
- `company_id` existe nas tabelas de dados (as mensagens são isoladas pelo grupo; a migration 0030 adiciona por laço, por isso uma leitura simples
  dos arquivos não o vê); `company_id` padrão = empresa de quem insere e há gatilho (`fill_company_id`) para as filhas.
- As políticas filtram por empresa (`current_company_id()`), por grupos visíveis (`visible_group_ids()`) ou herdam da
  tabela pai. Nenhuma política aberta (`using (true)`) encontrada no código.
- Views usam `security_invoker = true`.
- Funções de manutenção do worker (`mark_group_removed`, `rebuild_group_state`, `recalc_company_*`, `link_wa_contacts`,
  `merge_private_chats`…) têm `revoke` de anon/authenticated e só o service_role executa.
- Rotas que usam o cliente administrativo (`/media`, `/avatar`, `/sticker`, `/team-photo`, `/profile-photo`,
  `/private-media`, `/company-logo`) consultam primeiro com o cliente do usuário (RLS) e só então assinam o link.
- Arquivos no Storage são gravados em `<company_id>/…`, bucket só acessado por link assinado.
- Ações que usam o cliente administrativo conferem a empresa (`users.ts`, `people.ts`, `alerts.ts`, LGPD).
- LGPD (`lgpd_person_*`) filtra tudo por `current_company_id()`.

## Achados

| # | Gravidade | Onde | Problema |
|---|---|---|---|
| 1 | **Média** | `worker_status` (política `worker_status_read`, 0005) | Qualquer usuário ativo de **qualquer empresa** lê `info.sessions` do worker, que lista o `instanceId` e o número do WhatsApp (`user`) conectado de **todas** as empresas. |
| 2 | Baixa | `update_demand`, `register_demand_followup` (0010), `retry_group_message` (0012) | `SECURITY DEFINER` (ignora RLS) que só confere o papel do usuário, não a empresa do registro (`where id = p_id`). Quem conhecer o UUID de uma demanda/mensagem de outra empresa poderia alterá-la. Mitigação atual: UUID não adivinhável. |
| 3 | Baixa | `worker_status` / `worker_lock` | Linha global única, legível por todos (versão do worker, host). Sem dado de cliente além do item 1. |
| 4 | Informativo | Várias funções `SECURITY DEFINER` com `grant ... to authenticated` | Conferidas por amostragem (`set_private_chat_tags`, `mark_private_chat_read`, `broadcast_preview`, `delete_agenda_event`…): têm checagem de visibilidade. A consulta 6 do script lista as restantes para conferência no banco real. |

## Correções aplicadas (migration 0228)
1. **Item 1** (feito): o painel passa a ler o status por uma função que devolve só `last_seen_at`, versões e as sessões das
   conexões da própria empresa (`whatsapp_instances.company_id = current_company_id()`); a política de leitura direta
   da tabela é removida para usuários (o worker continua gravando com service_role). Sem mudança visual.
2. **Item 2** (feito): acrescentar o filtro de empresa nessas três funções (`... and company_id = public.current_company_id()`
   ou via grupo visível); o administrador da plataforma dentro de uma empresa continua funcionando.
3. Teste automático (feito, `web/src/lib/company-isolation.test.ts`; PGlite) com duas empresas, provando que um usuário da empresa A não lê nem altera nada da B
   nessas tabelas/funções.
4. Pendente: rodar `auditoria_isolamento.sql` no banco real e tratar o que sair.
