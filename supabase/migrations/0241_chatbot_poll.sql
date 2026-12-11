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
