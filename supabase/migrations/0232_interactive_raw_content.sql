-- =====================================================================
-- 0232: conteúdo bruto das mensagens interativas (Pix, botões, listas, templates)
-- Guarda o que o WhatsApp enviou, para o texto poder ser lido de novo se o formato for melhorado
-- sem depender de buscar a mensagem no celular. Só as mensagens desse tipo usam a coluna.
-- =====================================================================
alter table public.messages add column if not exists raw_content jsonb;
alter table public.private_messages add column if not exists raw_content jsonb;

notify pgrst, 'reload schema';
