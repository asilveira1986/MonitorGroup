# Guia de manutenção do MonitorGroup

Para quem vai mexer no código. O [README](../README.md) explica o produto e como colocar no ar; este guia explica **onde
fica cada coisa, como fazer as mudanças mais comuns e o que não pode ser esquecido**.

## 1. Visão geral

```
 Navegador ──► Painel (web/ · Next.js · Vercel) ──► Supabase (Postgres + Auth + Realtime + Storage)
                                                        ▲
 WhatsApp ◄──► Worker (worker/ · Node + Baileys · Railway) ─┘
```

- O **painel** lê e grava no Supabase com a sessão de quem está logado; as permissões ficam no banco (RLS e funções).
- O **worker** usa a chave de serviço, **nunca** é chamado pelo painel: os dois só conversam pelo banco. O painel
  grava numa fila (por exemplo `outgoing_messages`) e o worker, que fica consultando, envia pelo WhatsApp.
- O tempo real do painel (avisos em tela, contadores) é o **Realtime do Supabase**: gravar numa tabela já avisa as telas.
- O worker precisa estar **sempre ligado** (uma só cópia por vez: há uma trava no banco). O painel é *serverless*.

| Pasta | O que é | Raiz do deploy |
|---|---|---|
| `supabase/migrations` | Banco: tabelas, RLS, funções, métricas | SQL Editor do Supabase (scripts gerados) |
| `worker` | Conexão com o WhatsApp, filas, alertas, automação | Railway (`worker/Dockerfile`) |
| `web` | Painel | Vercel (Root Directory = `web`) |
| `docs` | Este guia | – |
| `scripts` | `check.sh`: roda tudo o que o CI roda | – |

## 2. Worker (`worker/src`)

Uma pasta com um arquivo por assunto. O ponto de entrada é `index.ts`; quase tudo passa por `whatsapp.ts`.

| Assunto | Arquivos |
|---|---|
| **Núcleo** | `index.ts` (início, trava de cópia única, tarefas periódicas), `whatsapp.ts` (uma conexão Baileys por número: entrada das mensagens e envio das filas), `env.ts`, `db.ts` (cliente Supabase e tipos de linha), `cache.ts` (configurações, equipe e empresas em memória), `auth-state.ts` (sessão do WhatsApp no Postgres), `connection-profile.ts`, `logger.ts` |
| **Ler uma mensagem** | `text.ts` (texto, tipo, citação, reação, edição, menções), `template.ts` (templates e botões), `media.ts` + `media-info.ts` (arquivos), `audio.ts`, `avatars.ts`, `receipts.ts`, `private.ts` + `private-jid.ts` (conversas privadas e contatos) |
| **Regras de negócio** | `acknowledgement.ts` (o que ignorar: "ok", "obrigado"), `commitment.ts` (equipe assumiu uma tarefa), `closing.ts`, `dates.ts` (prazos em português), `demands.ts` + `ai.ts` (demandas e IA), `business-hours.ts`, `duration.ts` |
| **Análise da conversa por IA** | 0210: `conversation-ai-core.ts` (puro e testado: texto enviado com dados mascarados, prompt, `statusOf`/`toFollowup`), `conversation-ai.ts` (chamada ao Claude Haiku, limite mensal, cache por conversa, gravação em `conversation_analyses`), encaixada em `refreshFollowup` (`whatsapp.ts`): com `app_settings.conversation_ai_enabled` ligado, o resultado da IA grava nas mesmas colunas `followup_*` (`followup_kind = 'ai'`) no lugar das regras; desligada, sem chave, em dúvida (`incerto` ou confiança baixa), erro ou limite, vale `classifyFollowup`. O "aguardando resposta" (SLA) não usa a IA. `conversation_analyses` guarda o que as regras diziam na hora (`rules_status`, `agreed`) para medir a concordância; `conversation_ai_usage` soma chamadas e tokens por mês. Painel: `settings/conversation-ai-settings.tsx` (liga/desliga, limite, números e divergências) e a etiqueta/"Reanalisar" em `groups/[id]/followup.tsx` (`reanalyze_group_followup`) |
| **Alertas e avisos** | `alerts.ts` (regras de alerta, a cada minuto e a cada mensagem), `recipients.ts` (quem recebe), `notify.ts` (WhatsApp, e-mail, webhook), `push.ts` (push), `team-whatsapp.ts` (avisos à equipe), `after-hours.ts` (grupo de alertas fora do expediente) |
| **Automação de atendimento** | `automation/` — `service.ts` (regras de negócio), `store.ts` (Supabase), `sender.ts` (fila de envio), `hours.ts`, `setup.ts`, `types.ts` |
| **Mensagem de encerramento** | `closing-flow/` — `service.ts` (agenda após o fechamento, lê voto/resposta digitada, ações), `poll.ts` (decifra o voto da enquete), `store.ts`, `setup.ts`, `types.ts`. O “botão” é uma **enquete**: o WhatsApp não entrega botões a números comuns em grupos |
| **Envio do painel sem espera** | `worker/src/outbox-fast.ts` (puro, testado) + `whatsapp.ts`: o banco avisa o worker (Realtime, INSERT nas filas `outgoing_messages`, `private_outgoing`, `message_actions`, `private_actions`) e o worker atende só a fila que recebeu na hora, sem esperar o ciclo de 1 s. `SerialRunner` garante um atendimento por vez para cada número (o ciclo de 1 s e o aviso nunca atendem o mesmo número juntos; duas mensagens seguidas saem na ordem). Rede de segurança: o ciclo de 1 s, o canal que reabre sozinho (`realtimeRetryMs`) e a vigia (`outboxWatchdog`, a cada 10 s) que atende o que está parado há mais de 3 s. O log traz `espera das mensagens do painel na fila (últimos 5 min)` (média, p95, máximo) e `mensagens do painel esperando na fila` quando a vigia age |
| **Mensagem privada aparece na hora** | `private/inbox.tsx`: ao enviar texto, a mensagem entra na conversa com o relógio "enviando…" antes de o servidor responder (item local `local-…`, trocado pela linha real que a ação devolve). Trava contra repetição: o painel pede confirmação se o mesmo texto vai de novo em 8 s na mesma conversa, e o banco (`send_private_message`, 0202) recusa a repetição da mesma pessoa em 8 s, a menos que `p_allow_duplicate` seja enviado |
| **Medição do atraso no envio** | 0203: `private_outgoing.picked_at` (o worker grava ao pegar; `whatsapp.ts` segue sem a coluna se o script não rodou), `client_action_ms` e `client_seen_ms` (o navegador informa por `report_private_send_timing`). `private_send_timing_stats(horas)` resume por etapa (servidor, fila, WhatsApp, total: média, p95, máximo), mostrado em Configurações › WhatsApp (administradores) com o diagnóstico de `lib/send-timing.ts` |
| **Tempo real que se recupera** | `lib/use-realtime.ts` (todas as telas): o canal do Supabase Realtime é só o aviso rápido, não a fonte da verdade. O hook recria o canal sozinho quando cai ou fica mudo (espera 1→15 s, `lib/realtime-health.ts`), renova o login do canal quando o token é renovado (`onAuthStateChange` → `realtime.setAuth`) e chama `onResync` ao reconectar, ao voltar à aba (fora por mais de 3 s) e quando a internet volta; `pollMs` confere de tempos em tempos com a aba visível. Conversa privada aberta (`inbox.tsx`, `resyncChat`): busca as últimas 60 mensagens e a fila a cada 15 s e ao ressincronizar; a lista busca de novo a cada 60 s. Aviso "Reconectando…" (`components/realtime-status.tsx`) e registro das quedas (0204, `realtime_client_log`, quadro em Configurações › WhatsApp). 0214: `realtime_client_log_details` resume as quedas pelo motivo; o navegador grava a mensagem do erro com o contexto (`dropContext`: aba oculta/visível, sem internet, token vencido) e o quadro mostra "Motivo das quedas" |
| **Aviso das telas por Broadcast** | 0215: o canal `app-realtime` de todas as telas (`components/realtime-listener.tsx`) ouvia sete tabelas por postgres_changes (permissão conferida por pessoa a cada mudança; `groups` muda o tempo todo por causa do worker). Agora o gatilho `app_broadcast` manda só `{ table, op }` (sem dados) por `realtime.send` no canal privado `app:<empresa>` quando muda `alerts` (INSERT), `groups` e `app_settings` (UPDATE que muda algo), `company_indicators`, `company_indicator_blocks`, `holidays` e `demands`; falha do aviso nunca atrapalha a gravação. Política em `realtime.messages`: usuário ativo, só a própria empresa. A tela assina com `useRealtime(..., { private, optional, pollMs: 2 min })`: sem o script 0215 não mostra "Reconectando…" e se atualiza a cada 2 minutos |
| **Resumo diário de pendências** | 0216: `queue_pending_daily()` (o worker chama a cada minuto em `worker/src/team-whatsapp.ts`) enfileira em `team_whatsapp_queue` (0106) um resumo por pessoa por dia, na janela de 2 h a partir do horário em Configurações › Avisos automáticos (`app_settings.pending_daily_whats*`, desligado por padrão). Cada pessoa recebe só os grupos pendentes que ela enxerga (a função assume o usuário na sessão para usar `visible_group_ids()`), com o link `/pending`; sem pendência, não envia. 0217: também para números digitados (`pending_daily_whats_phones`, todos os grupos pendentes da empresa) e a equipe pode ser desligada (`pending_daily_whats_team`); `lib/phones.ts` normaliza os números. 0218: botão "Testar agora" (`send_pending_daily_test()`, só administrador) manda o resumo na hora para quem clicou e para os números salvos. 0219: a linha traz só o tempo sem resposta e o mesmo grupo em dois números (mesmo `jid`, veja 0166) entra uma vez, com a maior espera. 0220: até 6 horários por dia (`pending_daily_whats_times`; cada um vale por 2 h ou até o próximo, `pending_daily_slot()`) e grupos do WhatsApp de destino (`pending_daily_whats_group_ids`): `team_whatsapp_queue.group_id` é enviado pelo worker com `sendWhatsAppToGroup`. 0221: número de envio escolhido (`pending_daily_whats_instance_id` e `team_whatsapp_queue.instance_id`; `sendText` usa só esse número) e só grupos internos como destino (`internal_group_ids()`: todos os participantes são da equipe ou números conectados; conferido também na hora de enviar). 0222 desfaz a restrição: a tela volta a listar todos os grupos (com a marca "interno" e filtrados pelo número de envio) e o envio não confere mais se o grupo é interno. 0223: cada grupo uma vez só (cópias com o mesmo `jid`, `lib/group-options.ts` na tela e `pending_daily_targets()` no envio) e a lista tem pesquisa por nome. 0224: a lista calcula os grupos internos uma vez só (antes uma por grupo, estourava o tempo com muitos grupos) e a tela busca em páginas de 1000 (`lib/paginate.ts`) e, se a consulta falhar, cai na lista simples de grupos com o motivo na tela. 0229: os grupos de destino são de qualquer número e setor (a lista não filtra mais pelo número de envio); cada grupo recebe pelo número que participa dele e, com cópias do mesmo `jid`, fica a do número escolhido ou de um conectado. |
| **Entradas e saídas no grupo** | 0225: o worker (`recordParticipantEvent` em `whatsapp.ts`, montado por `group-events.ts`) grava em `group_events` quando alguém é adicionado, entra por link, é removido ou sai (`group-participants.update`); `people`/`actor` guardam nome e telefone da época. A conversa do painel (`groups/[id]/conversation.tsx`, `lib/group-events.ts`) mostra uma linha no horário do evento ("João adicionou Maria") e recebe novos em tempo real. RLS: só dos grupos visíveis. |
| **Isolamento por empresa (auditoria)** | `docs/AUDITORIA_ISOLAMENTO.md` e `supabase/auditoria_isolamento.sql` (conferência somente leitura do banco). 0228: `worker_status` deixa de ser lido direto pelos usuários (`worker_status_view()` não devolve as sessões, que têm o número de WhatsApp de todas as empresas) e `update_demand`, `register_demand_followup` e `retry_group_message` só alcançam registros da empresa de quem chama (`same_company_or_service()`; o worker/service_role alcança todas). Teste: `web/src/lib/company-isolation.test.ts`. |
| **Relatório de conversas privadas sem interação** | Gestão › Relatórios (`/reports`) lista só os títulos dos relatórios: Indicadores (`reports/indicators`), Mensagens por período (`reports/messages`) e Conversas privadas sem interação (`reports/private-idle`, só onde as conversas privadas estão ligadas). Cada um abre com os filtros e só carrega os dados depois de Aplicar (`aplicar=1` na URL, `reports/back-link.tsx`). 0230: `private_idle_report(p_days)` (sem SECURITY DEFINER: a RLS das conversas decide o que cada pessoa vê) lista as conversas em aberto sem mensagem, de qualquer lado, há X dias, com quem falou por último; filtros por quem falou por último e por responsável, atalhos de dias e exportação em CSV (`lib/private-idle.ts`). |
| **Mensagem apagada não deixa o grupo pendente** | 0231: `rebuild_group_state()` ignora as mensagens do cliente apagadas (`deleted_at`) e o gatilho `messages_deleted_rebuild` refaz o estado do grupo quando uma mensagem do cliente é apagada (do WhatsApp ou do painel), sem descartar pendências antigas; a migration também conserta os grupos que já estavam pendentes por isso. A mensagem apagada da equipe continua valendo como resposta dada. |
| **Aviso rápido por Broadcast (privadas)** | 0205: gatilho `private_broadcast` (mensagens, fila de envio, conversas e reações) manda a linha alterada com `realtime.send` para o canal privado `private:<empresa>` (política em `realtime.messages`: só quem tem as conversas privadas, da própria empresa). Mensagens com mais de 10 min (importação de histórico) não avisam; falha do aviso nunca atrapalha a gravação. `PrivateInbox` assina uma vez (`useRealtime` com `private` e `optional`: sem permissão ou sem o script, não mostra "Reconectando…" e tenta devagar) e repassa pelo `bus` à conversa aberta; os mesmos `apply*` tratam o aviso lento (postgres_changes) e o rápido, com proteção contra aviso velho desfazer o novo (`keepNewer`, `sentOut`, `broadcastAt`). Rede de segurança continua: reconexão, `resyncChat` (15 s) e a lista (60 s) |
| **Pendência com motivo, versão e aprendizado** | 0206: `groups.followup_why` (frase com a regra que decidiu, mostrada na conversa) e `followup_rules_version`: `worker/src/followup-rules.ts` guarda a versão das regras e um hash de `acknowledgement.ts`, `followup.ts` e `followup-phrases.ts`; o teste `followup-rules.test.ts` falha se as regras mudarem sem subir a versão, e o `sweepFollowups` recalcula sozinho as conversas calculadas com versão antiga (300 por ciclo de 2 min). O worker informa no sinal de vida (`worker_status.info.followup`) a versão das regras, a última reavaliação e quantas esperam; Configurações › WhatsApp mostra e avisa se parar por mais de 15 min. Resposta curta logo depois da equipe (até 5 palavras, sem pergunta, pedido, número, cumprimento nem negação; `isShortCourtesyAfterTeam`) é cortesia e fica registrada em `followup_feedback` (kind `soft_courtesy`). "Não está pendente" guarda o texto (`dismiss_group_followup`); a mesma frase curta dispensada por 2 pessoas entra sozinha em `ignore_phrases` (`followup_learn`); "Era pedido" em Configurações › Atendimento (`followup_mark_request`) desfaz e grava a frase em `followup_not_courtesy`, que nunca vale como cortesia |
| **Sem resposta com motivo e aprendizado** | 0207: "Marcar como respondida" (`mark_group_answered`) guarda o texto da mensagem do cliente que estava sem resposta em `followup_feedback` (kind `no_reply`); a mesma frase curta (sem pergunta, número nem endereço) marcada por 2 pessoas diferentes entra sozinha em `ignore_phrases` (`followup_learn` conta `not_pending` e `no_reply` juntos). A barra "Sem resposta" da conversa mostra qual mensagem a mantém e por quê. Configurações › Atendimento › Revisão das pendências lista os três tipos (dispensadas à mão, sem resposta marcadas como respondidas, cortesia pela regra curta); "Era pedido" (`followup_mark_request`) reabre o aguardando resposta. Não registra o que o sistema ignora sozinho na hora da mensagem (listas de agradecimento) |
| **Reação da equipe na pendência da conversa** | `followup.ts` (regras versão 2): a reação (👍) da equipe (`message_reactions.from_team`) à mensagem mais recente do cliente que sustenta a pendência encerra a pendência (`kind 'reacted'`, "Equipe reagiu à mensagem do cliente"), como já fazia o "aguardando resposta" (`answer_by_reaction`, 0111); respeita o liga/desliga `reaction_answers`. Reação a mensagem anterior (o cliente escreveu depois) e promessa da equipe não encerram. Ao gravar a reação da equipe, `refreshFollowup` recalcula a conversa |
| **Aviso antecipado do envio (✓ na hora)** | `worker/src/early-broadcast.ts`: logo depois de o WhatsApp aceitar um texto simples do painel (sem arquivo, citação nem encaminhada), o worker avisa a tela pela API HTTP do Realtime (canal privado `private:<empresa>`, `op: 'EARLY'`) sem esperar gravar no banco. A tela (`inbox.tsx`, `applyEarly`) tira o "enviando…" e mostra a mensagem provisória (id `early-<id do WhatsApp>`, ✓); a linha real, que chega pelo gatilho do banco (0205), a substitui (`lib/early-message.ts`, `mergeRows`); sem menu de ações enquanto provisória. O balão "enviando…" tem o mesmo visual do enviado (cor, margens, nome e hora), só com relógio no lugar do tique |
| **Envio no grupo como no privado** | Fase 1 (`groups/[id]/composer.tsx` + `conversation.tsx`): texto entra na fila da conversa na hora (`track.upsert`, id `local-…`) e a caixa é limpa (volta se falhar); trava de repetição (8 s, confirma). `sendGroupMessage` devolve a linha criada; `watchOut` a acompanha consultando a fila (350 ms → 4 s) até sair e então entra com a mensagem real (`arrived`), sem `router.refresh`; arquivo e áudio igual. A fila junta a da página e a da tela (`lib/group-queue.ts`). Fase 2 (0211): `send_group_message` com trava no banco (`p_allow_duplicate`); recusa do WhatsApp (status 0) é reenviada pelo worker com o mesmo id (até 2×, `handleGroupSendError`, como no privado) e, se não der, marca a mensagem como "Não entregue" (Ticks) e cria alerta em tela só para quem escreveu (`alerts.user_ids`, `groupFailureAlert`); botão **Reenviar** na mensagem recusada e no envio que passou de 5 min sem voltar do WhatsApp (`resend_group_message`); aviso rápido pelo canal privado `group:<id do grupo>` (gatilho `group_broadcast` em `messages` e `outgoing_messages`, política em `realtime.messages` para quem vê o grupo; o worker avisa o ✓ do envio antes de gravar, `groupEarlyPayload`). Os avisos rápido e lento chegam fora de ordem sem desfazer o novo (`keepNewerMessage`) |
| **Carregamento das telas** | Cada ida ao Supabase custa uma viagem de rede (com a Vercel nos EUA e o banco em São Paulo, ~130 ms; na mesma região, poucos ms): por isso as páginas juntam as consultas num `Promise.all` e só deixam em sequência o que depende do resultado anterior (`panel`, `private`, `groups/[id]` já enxutos). `next.config.ts` → `experimental.staleTimes.dynamic = 20`: voltar a uma tela visitada há menos de 20 s abre do cache do navegador; mudanças da própria pessoa e `router.refresh` limpam o cache. A região das funções da Vercel precisa ficar perto do banco (Settings › Functions › Function Region ou `vercel.json` `regions`); `preferredRegion` no código está obsoleto no Next 16. O `RealtimeListener` refaz a página inteira (layout + página) a cada alteração de grupo, no máximo a cada 4 s nas telas de grupos: é o maior consumo de consultas com muita gente |
| **Conversa ativa na tela de Contatos** | `contacts/contacts-book.tsx` + `lib/active-chat.ts`: a lista mostra "conversa ativa · com <responsável>" (laranja quando é de um colega) para o contato que tem conversa aberta (`closed_at` nulo), casando pelo identificador ou pelo telefone sem o 9 (`phoneKey`, igual ao `phone_key` do banco); filtro "Conversa ativa". Ao clicar em Conversar num contato cuja conversa aberta é de OUTRA pessoa, abre um aviso e NÃO abre a conversa: manda pedir ao responsável que transfira (o sistema mantém uma conversa por contato e número conectado, `unique (instance_id, jid)`) |
| **Pesquisa de conversas privadas** | `private/inbox.tsx` + `lib/chat-search.ts` (`matchesChat`) + 0213 (`search_private_chats`): a pesquisa ignora acento e maiúscula, cada palavra digitada precisa estar no nome ou no telefone, e o número casa com ou sem o 9 do celular. Pesquisando, vale **todas as abas** (abertas e finalizadas, sem o limite de período) e o banco acha também o que a lista não carregou (as 300 abertas mais recentes); quem não vê a equipe toda continua sem ver conversas de colegas. A etiqueta de cada conversa mostra a situação (aguardando, responsável, finalizado) |
| **Cartões que expandem e retraem (Configurações)** | `components/collapsible-card.tsx` (client; `Card` e `CardHeader` são reexportados por `components/ui.tsx`): dentro de `<CollapseScope>` (o layout de Configurações) cada cartão ganha uma seta no título que recolhe o conteúdo (só o cabeçalho fica, por CSS `[data-collapsed] > :not([data-card-header])`); a escolha de cada cartão (pelo título) fica no `localStorage` (`card-collapsed:<título>`); `<CollapseToolbar>` tem "Recolher tudo / Expandir tudo". Só recolhe quando o cabeçalho é filho direto do cartão (senão não há como expandir); fora do escopo o cartão é o de sempre; `CardHeader` aceita `summary`, uma linha mostrada só com o cartão recolhido (nos avisos automáticos é o texto salvo, `lib/notice-summary.ts`) |
| **Prazos para o que pode ficar pendurado (worker)** | A fila de mensagens de cada número anda uma de cada vez (`session.queue`); uma chamada de rede que nunca responde segura todas as mensagens dele. Por isso: `http-timeout.ts` dá prazo a toda chamada ao Supabase (60 s; 180 s para arquivos) no cliente `db`; o cliente da IA (`ai.ts`) tem prazo de 45 s e 1 nova tentativa (o padrão esperava 10 min); webhook e e-mail de alerta (`notify.ts`) têm 10 e 15 s; o download/guarda de arquivos (`media.ts`) roda no máximo 3 por vez (`gate.ts`), porque cada um fica inteiro na memória (até 50 MB) e uma rajada de vídeos podia estourar a memória e reiniciar o servidor. Fora do código: a Railway não pode estar com "Serverless/App Sleeping" ligado, e a memória do serviço precisa ter folga |
| **Disparos em massa** | `broadcast/` — `service.ts` (variáveis do texto, intervalos, limites; puro), `runner.ts` (ciclo de envio, com arquivo, variações, janela de horário e opt-out: um por número com intervalo aleatório, pausa por lote, limite de 24 h, pausa automática após falhas seguidas), `store.ts` (Supabase), `setup.ts` (também lê "SAIR" nas respostas privadas e cadastra o opt-out, grava respostas e recibos de entrega/leitura para o relatório). Disparo recorrente = campanha "série" (`status = 'series'`): a cada 30 s o ciclo chama `broadcast_spawn_due()`, que cria a campanha filha com o público do momento (`broadcast_audience_for`). Gatilhos (etiqueta aplicada, aniversário): a cada minuto o ciclo chama `broadcast_triggers_run()`, que compara quem se encaixa na regra com `broadcast_trigger_log` e cria o envio só para quem é novo; a regra "etiqueta aplicada" não precisa de gancho nas etiquetas. O eco da mensagem enviada é ignorado em `whatsapp.ts` (`setBroadcast`), como na automação |
| **Chatbot de atendimento (privadas)** | 0240: `chatbot/` — `service.ts` (puro e testado: boas-vindas + menu numerado, leitura da escolha por número ou texto, direcionamento, resposta personalizada, limite de respostas inválidas), `store.ts` (Supabase; qualquer erro ou a falta do script vale como desligado), `setup.ts`. Encaixado em `handlePrivateMessage` (`whatsapp.ts`, só mensagem nova do cliente, com menos de 5 min, `void` com `catch`: falha nunca atrapalha a gravação). **Desligado por padrão** (`chatbot_settings.enabled`; sem a linha da empresa o worker não faz nada; configuração em cache de 30 s). Não age com atendente responsável e conversa aberta (`private_chats.assigned_to`); `chatbot_sessions` guarda o ponto da conversa (`menu`/`handoff`) e, direcionada, o robô fica em silêncio até `reset_hours`. O direcionamento cria alerta em tela (`chatbot_handoff`, `alerts.private_chat_id`, `user_ids` = membros do setor ou, sem eles, administradores). O eco das mensagens do robô entra na conversa como enviado pelo número conectado. 0241: `chatbot_settings.menu_style` (`numbered` padrão, `poll`): no estilo enquete o menu vai como enquete (`sendPoll` em `chatbot/setup.ts`, a mensagem serializada fica em `chatbot_polls`, só o worker lê) e o voto chega por `handlePrivatePollVote` (`whatsapp.ts`, `decodeVote` do `closing-flow/poll.ts`) → `handleVote`; voto de enquete antiga, de conversa já direcionada ou de menu que mudou é ignorado. 0242: teste sem ativar — o painel grava `chatbot_tests` (`startChatbotTest`), o worker (`runTests`, a cada 4 s) manda o convite ao número e marca `active` por 30 min; nesse período `hasActiveTest` (casa os 8 últimos dígitos do telefone da conversa) faz o chatbot responder só àquela conversa mesmo desligado, ignorando o responsável e sem criar aviso ao setor. `getSettings` agora devolve a configuração também desligada (`enabled` decide). Painel: `settings/chatbot/*` + `lib/chatbot.ts` (validação testada) |
| **Limpeza** | `cleanup.ts` |

Cada arquivo de regra tem um teste ao lado (`*.test.ts`). A automação é testada com banco, envio e relógio simulados
(`automation/automation.test.ts`), o que permite testar sem WhatsApp.

## 3. Painel (`web/src`)

| Onde | O que tem |
|---|---|
| `app/(app)/<tela>/page.tsx` | Uma pasta por tela: `dashboard`, `broadcasts` (disparos: lista, `new/`, `[id]/`, `triggers/`; `fields.tsx` tem o arquivo, as variações e a janela, usados no assistente e nos gatilhos), `panel`, `groups`, `pending`, `alerts`, `demands`, `agenda`, `private`, `contacts`, `reports`, `acompanhamento`, `logs`, `platform`, `profile` e `settings` |
| `app/(app)/settings/*` | Uma pasta por página de configuração; `automation/` é a automação de atendimento |
| `app/(app)/settings/actions/*.ts` | **Ações do servidor das configurações, uma por assunto**: `company`, `images`, `whatsapp`, `alerts`, `replies`, `users`, `people`, `demand-types`, `indicators`, `sectors`, `menus` |
| `app/(app)/*/actions.ts` | Ações das outras telas (grupos, agenda, demandas, privado, perfil) |
| `components/` | Peças compartilhadas: `ui.tsx` (botões, campos, cartões), `message-notifier.tsx` (avisos em tela), `sidebar.tsx`, gráficos e indicadores |
| `lib/` | Regras sem tela (veja abaixo) |

Módulos de `lib/` que mais se usa:

- `app-settings.ts`: **configurações da empresa, uma leitura por requisição**. Use `appSettings()`; não consulte
  `app_settings` direto nas páginas.
- `auth.ts`: `requireProfile`, `requireAdmin`, `requireMenu`.
- `action-result.ts`: tipo e auxiliar de resposta das ações (`dbResult`), com a mensagem "rode o script SQL".
- `format.ts`: formatação de datas, tempos, telefones, tamanhos e iniciais. Antes de criar um formatador, procure aqui.
- `settings-nav.ts`: menu das Configurações. `types.ts`: tipos das linhas do banco.
- `mentions.ts`, `quick-replies.ts`, `automation-rules.ts`, `broadcast.ts`, `nav.ts`: lógica sem tela, com testes (`*.test.ts`).

## 4. Banco (`supabase/migrations`)

- Um arquivo por mudança, numerado e **só para a frente**: `0149_nome.sql`. Nunca edite uma migração antiga.
- **Mudou a assinatura de uma função?** (ex.: ganhou um parâmetro, como `send_group_message` na 0147) procure o nome em
  `supabase/build-updates.sh` e ajuste as conferências antigas que citam a assinatura anterior. Senão `conferir_banco.sql`
  acusa "FALTANDO" para um recurso que existe (aconteceu com 0043 e 0074).
- Escreva para poder rodar de novo (`if not exists`, `create or replace`, `drop ... if exists`). Quem atualiza o banco
  roda o script completo outra vez.
- Em geral, funções do painel usam `security invoker` (respeitam o RLS) e funções só do worker, `security definer` com
  `grant ... to service_role`; siga o padrão de uma função parecida.
- **Depois de criar uma migração:** (1) acrescente o item de conferência em `supabase/build-updates.sh`, (2) liste o
  arquivo na seção de scripts do README, (3) rode `sh supabase/build-updates.sh`, que gera `atualizar_banco*.sql` e
  `conferir_banco.sql`. Commite os arquivos gerados junto.
- Uma tela que usa uma coluna nova deve funcionar (mostrar o aviso "rode o script") quando o script ainda não foi rodado.
  Por isso `appSettings()` lê `select('*')` e as ações passam o erro por `dbResult`.
- **Atualização do banco (manual):** as migrations novas são aplicadas na mão, rodando `supabase/atualizar_banco.sql` no SQL
  Editor do Supabase. O fluxo `.github/workflows/atualizar-banco.yml` faz o mesmo, mas **só quando alguém clica em Run
  workflow** (não roda a cada mesclagem). Precisa do segredo `SUPABASE_DB_URL` (string do **Session pooler**; a conexão direta
  só tem IPv6 e o GitHub só IPv4). Escreva as migrations para poderem rodar de novo e sem apagar dados.

## 5. Receitas

**Nova configuração da empresa (liga/desliga ou valor):**
1. Migração com `alter table public.app_settings add column if not exists ...` (+ item em `build-updates.sh`).
2. Ação em `web/src/app/(app)/settings/actions/<assunto>.ts` (`requireAdmin`, `update` em `app_settings`, `dbResult`).
3. Leia com `appSettings()` na página; mostre com um `Toggle`/`Field` de `components/ui.tsx`.
4. Se o worker usa: leia em `cache.ts` (`getSettings`), que renova a cada minuto.

**Nova ação do servidor:** coloque no arquivo do assunto em `settings/actions/` (ou no `actions.ts` da tela). O arquivo
começa com `'use server'` e **só pode exportar funções `async` e tipos**; auxiliares ficam sem `export`.

**Novo tipo de alerta:** `alerts.type` é texto livre (as regras de `alert_rules.type` têm lista própria). Dê um rótulo em
`ALERT_TYPE_LABEL` (`lib/format.ts`) e trate no `message-notifier.tsx` se precisar de comportamento próprio.

**Nova fila do painel para o worker:** tabela com `status` (`pending`/`sending`/`sent`/`failed`) e índice parcial em
`pending` (veja `outgoing_messages`); o worker reserva a linha (`update ... where status = 'pending'`) antes de enviar.

**Algo novo no worker:** crie o arquivo ao lado do assunto, com o teste ao lado, e ligue em `whatsapp.ts` ou `index.ts`.
Prefira funções puras (sem banco) para a regra e uma camada fina para o banco, como em `automation/`.

**Novo item no menu lateral:** adicione em `NAV_TREE` (`web/src/lib/nav.ts`), solto ou dentro de um grupo (Grupos, Conversas,
Automações, Gestão), com o ícone em `components/sidebar-nav.tsx` (`ICONS`). Item de uso só da plataforma leva
`platformOnly: true`; grupo sem nenhum item visível some sozinho. O menu fixo e o do celular usam o mesmo componente
(`SidebarNav`). A largura do menu é `w-[17rem]` em `sidebar.tsx` e `lg:pl-[17rem]` em `(app)/layout.tsx`: mude os dois
juntos (cabe o nome mais comprido com contador de dois dígitos, "Aguardando resposta 99+").

## 6. Verificar antes de publicar

```bash
sh scripts/check.sh      # tipos, testes, lint e build do worker e do painel (o mesmo do CI)
```

O CI (`.github/workflows/ci.yml`) roda isso a cada envio. Dependências instaladas com `npm ci` (use `npm install` só
para mudar dependências).

## 7. Armadilhas conhecidas

- **Cópias idênticas entre os pacotes:** `acknowledgement.ts` e `commitment.ts` existem em `worker/src` e `web/src/lib`
  (cada pacote é implantado à parte). Mude os dois; os testes `acknowledgement.test.ts` e `commitment.test.ts` falham
  se divergirem.
- **Mensagem do número conectado conta como equipe.** Por isso as mensagens da automação (acuse, aviso, cobrança) têm o
  id registrado e são ignoradas na entrada (`automation/service.ts`, `BotRegistry`); ao enviar outra coisa
  automaticamente pelo worker, faça o mesmo ou ela encerrará pendências.
- **`useRealtime` e `router.refresh`:** o painel já atualiza por Realtime em várias telas; não acrescente `setInterval`
  de recarga sem necessidade.
- **Cache do worker:** configurações, equipe e empresas ficam em memória e renovam sozinhas (cerca de 1 minuto).
  Uma mudança no painel pode levar esse tempo para valer no worker; a automação lê a chave geral a cada 30 s.
- **Grupo com o monitoramento desligado guarda as mensagens, mas não aciona nada (0157).** `ingest_message` grava a
  mensagem (histórico) e só atualiza a última atividade; não abre pendência, não calcula tempo de resposta nem resolve
  alertas. O worker (`whatsapp.ts`, variável `tracked`) também não guarda arquivos nem aciona avisos, demandas, automação
  de atendimento ou pesquisa de encerramento. Se criar outro efeito colateral por mensagem, coloque-o atrás de `tracked`,
  senão ele passa a valer em grupos desligados (resposta automática a cliente, por exemplo).
- **Cobranças da automação em etapas (0158).** `automation_rules.escalation_steps` (jsonb) tem uma etapa por cobrança;
  `stepFor`/`waitMinutesFor` (`automation/service.ts`) escolhem a etapa e o tempo, e `store.resolveResponsibles` traduz
  os responsáveis do grupo e do setor em WhatsApp na hora de cobrar (sem cópia em memória). Lista vazia = comportamento
  antigo (`mention_jids` em todas). O formulário (`settings/automation/automation-panel.tsx`) sempre grava ao menos uma etapa.
- **Recuperar mensagens antigas (0161, experimental).** O passeio para trás no histórico do celular fica em
  `worker/src/history-recovery.ts` (função pura, com testes; quem chama injeta o pedido ao WhatsApp e a gravação); a
  ligação com o Baileys está em `whatsapp.ts` (`processRecoveries`, `fetchHistoryPage`, `ingestRecovered`). As
  mensagens entram como histórico (`opens_pending = false`) e **não** passam por `handleMessage`; não chame
  `rebuild_group_state` aqui sem pensar: ele recalcula a situação do grupo a partir das mensagens.
- **Mensagens e textos da tela em português.** Erros devolvidos pelas ações são mostrados ao usuário como estão.
- **Vercel x Railway:** o painel não pode enviar WhatsApp nem rodar tarefas contínuas; tudo que precisa do número
  conectado fica no worker.

- **Fontes do painel ficam no repositório** (`web/src/app/fonts`, carregadas por `next/font/local`). Não volte para
  `next/font/google`: o build passa a baixar a fonte do Google a cada execução, e esse download falhava de vez em quando
  no CI ("next/font/google queries have exactly one entry"), derrubando o check `web` sem ter relação com o código.

## 8. Próximos passos sugeridos (não feitos de propósito)

São mudanças maiores, que valem fazer com o sistema rodando para conferir o comportamento:

- **Dividir `worker/src/whatsapp.ts` (≈2.000 linhas)**: a classe mistura conexão, entrada de mensagens, filas de envio,
  histórico e conversas privadas. Um primeiro corte seguro é extrair as filas de envio (`processOutbox`, `processPrivate*`)
  e a importação do histórico para arquivos próprios, mantendo a classe como orquestradora.
- **Agrupar `worker/src` em pastas por assunto** (como já é `automation/`): `messages/`, `alerts/`, `rules/`.
- **Dividir telas muito grandes** (`private/inbox.tsx`, `message-notifier.tsx`, `agenda/event-controls.tsx`,
  `groups/[id]/conversation.tsx`) em componentes menores.
