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
