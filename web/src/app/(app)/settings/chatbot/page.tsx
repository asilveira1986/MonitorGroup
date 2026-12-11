import { AlertTriangle } from 'lucide-react';
import type { Metadata } from 'next';
import { AdminNotice } from '@/components/admin-notice';
import { Card, EmptyState } from '@/components/ui';
import { requireProfile } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { ChatbotPanel, type ChatbotOptionItem, type ChatbotTestItem, type ChatbotSessionItem, type ChatbotSettingsItem } from './chatbot-panel';

/** Teste em andamento: ativo e ainda dentro dos 30 minutos. */
function withLive(rows: Omit<ChatbotTestItem, 'live'>[]): ChatbotTestItem[] {
  const now = Date.now();
  return rows.map((t) => ({ ...t, live: t.status === 'active' && Boolean(t.expires_at) && new Date(t.expires_at!).getTime() > now }));
}

export const metadata: Metadata = { title: 'Monitor Group · Chatbot de atendimento' };

/**
 * Atendimento › Chatbot: primeira mensagem, menu de opções (setor, mensagem personalizada ou atendente) para as
 * conversas privadas (0240). Nasce desligado: sem ligar aqui, o sistema funciona exatamente como antes.
 */
export default async function ChatbotPage() {
  const profile = await requireProfile();
  const isAdmin = profile.role === 'admin' || profile.platform_admin;
  const supabase = await createClient();
  const [settings, options, sectors, sessions, tests] = await Promise.all([
    supabase.from('chatbot_settings').select('*').maybeSingle(),
    supabase.from('chatbot_options').select('id, label, kind, sector_id, reply, enabled').order('position').order('created_at'),
    supabase.from('sectors').select('id, name').order('name'),
    supabase
      .from('chatbot_sessions')
      .select('chat_id, status, option_label, sector_name, updated_at, private_chats(name, phone)')
      .order('updated_at', { ascending: false })
      .limit(20),
    isAdmin ? supabase.from('chatbot_tests').select('id, phone, status, error, created_at, expires_at').order('created_at', { ascending: false }).limit(5) : Promise.resolve({ data: [], error: null }),
  ]);

  // sem o script do banco (0240) as tabelas não existem
  if (settings.error || options.error) {
    return (
      <Card>
        <EmptyState
          icon={<AlertTriangle />}
          title="Falta atualizar o banco de dados"
          description="Rode no SQL Editor do Supabase o script supabase/atualizar_banco_parte2.sql (item 0240) e recarregue esta página."
        />
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      {!isAdmin && <AdminNotice />}
      <ChatbotPanel
        isAdmin={isAdmin}
        settings={(settings.data ?? null) as ChatbotSettingsItem | null}
        options={(options.data ?? []) as unknown as ChatbotOptionItem[]}
        sectors={(sectors.data ?? []) as { id: string; name: string }[]}
        tests={withLive((tests.error ? [] : (tests.data ?? [])) as unknown as Omit<ChatbotTestItem, 'live'>[])}
        sessions={(sessions.error ? [] : (sessions.data ?? [])) as unknown as ChatbotSessionItem[]}
      />
    </div>
  );
}
