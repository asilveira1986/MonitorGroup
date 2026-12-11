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
