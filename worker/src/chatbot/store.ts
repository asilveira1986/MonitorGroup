import { db } from '../db.js';
import type { ChatState, ChatbotMenuStyle, ChatbotOption, ChatbotPoll, ChatbotTest, ChatbotSession, ChatbotSettings, ChatbotStore } from './types.js';

type SettingsRow = {
  company_id: string;
  enabled: boolean;
  welcome_message: string;
  menu_prompt: string;
  invalid_message: string;
  handoff_message: string;
  menu_style?: ChatbotMenuStyle | null;
  reset_hours: number;
  max_invalid: number;
};
type OptionRow = {
  id: string;
  label: string;
  kind: ChatbotOption['kind'];
  sector_id: string | null;
  reply: string;
  sectors?: { name: string } | null;
};

const CACHE_MS = 30_000;

/** Últimos 8 dígitos do telefone: casa o número com ou sem o 55 e o 9 do celular. */
const lastDigits = (phone: string | null | undefined) => {
  const d = (phone ?? '').replace(/\D/g, '');
  return d.length >= 8 ? d.slice(-8) : '';
};

/** Chatbot sobre o Supabase. Qualquer erro (inclusive o script 0240 não rodado) vale como "desligado". */
export function createSupabaseChatbotStore(): ChatbotStore {
  const cache = new Map<string, { at: number; value: ChatbotSettings | null }>();

  return {
    async getSettings(companyId) {
      const hit = cache.get(companyId);
      if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
      let value: ChatbotSettings | null = null;
      const { data, error } = await db.from('chatbot_settings').select('*').eq('company_id', companyId).maybeSingle();
      const row = data as SettingsRow | null;
      if (!error && row) {
        const opts = await db
          .from('chatbot_options')
          .select('id, label, kind, sector_id, reply, sectors(name)')
          .eq('company_id', companyId)
          .eq('enabled', true)
          .order('position')
          .order('created_at');
        if (!opts.error) {
          value = {
            companyId,
            enabled: row.enabled,
            menuStyle: row.menu_style === 'poll' ? 'poll' : 'numbered',
            welcomeMessage: row.welcome_message,
            menuPrompt: row.menu_prompt,
            invalidMessage: row.invalid_message,
            handoffMessage: row.handoff_message,
            resetHours: row.reset_hours,
            maxInvalid: row.max_invalid,
            options: ((opts.data ?? []) as unknown as OptionRow[]).map((o) => ({
              id: o.id,
              label: o.label,
              kind: o.kind,
              sectorId: o.sector_id,
              sectorName: o.sectors?.name ?? null,
              reply: o.reply,
            })),
          };
        }
      }
      cache.set(companyId, { at: Date.now(), value });
      return value;
    },
    async getChatState(chatId) {
      const { data } = await db.from('private_chats').select('assigned_to, closed_at').eq('id', chatId).maybeSingle();
      const r = data as { assigned_to: string | null; closed_at: string | null } | null;
      return r ? ({ assignedTo: r.assigned_to, closedAt: r.closed_at ? new Date(r.closed_at) : null } satisfies ChatState) : null;
    },
    async getSession(chatId) {
      const { data } = await db.from('chatbot_sessions').select('chat_id, status, invalid_count, updated_at').eq('chat_id', chatId).maybeSingle();
      const r = data as { chat_id: string; status: 'menu' | 'handoff'; invalid_count: number; updated_at: string } | null;
      return r ? ({ chatId: r.chat_id, status: r.status, invalidCount: r.invalid_count, updatedAt: new Date(r.updated_at) } satisfies ChatbotSession) : null;
    },
    async saveSession(s) {
      const at = s.at.toISOString();
      const { error } = await db.from('chatbot_sessions').upsert(
        {
          chat_id: s.chatId,
          company_id: s.companyId,
          status: s.status,
          invalid_count: s.invalidCount,
          option_id: s.option?.id ?? null,
          option_label: s.option?.label ?? null,
          sector_id: s.option?.sectorId ?? null,
          sector_name: s.option?.sectorName ?? null,
          updated_at: at,
          started_at: at,
          handoff_at: s.status === 'handoff' ? at : null,
        },
        { onConflict: 'chat_id' },
      );
      if (error) throw new Error(`chatbot session: ${error.message}`);
    },
    async createHandoffAlert(a) {
      // quem é do setor recebe o aviso em tela; sem setor (ou sem membros), os administradores
      let userIds: string[] = [];
      if (a.sectorId) {
        const { data } = await db.from('sector_members').select('user_id').eq('sector_id', a.sectorId);
        userIds = ((data ?? []) as { user_id: string }[]).map((r) => r.user_id);
      }
      if (userIds.length === 0) {
        const { data } = await db.from('profiles').select('id').eq('company_id', a.companyId).eq('role', 'admin').eq('active', true);
        userIds = ((data ?? []) as { id: string }[]).map((r) => r.id);
      }
      if (userIds.length === 0) return;
      const { error } = await db.from('alerts').insert({
        rule_id: null,
        type: 'chatbot_handoff',
        severity: 'info',
        group_id: null,
        instance_id: a.instanceId,
        private_chat_id: a.chatId,
        user_ids: userIds,
        title: a.title,
        description: a.description,
      });
      if (error) throw new Error(`chatbot alert: ${error.message}`);
    },
    async hasActiveTest(companyId, chatId) {
      const { data: chat } = await db.from('private_chats').select('phone').eq('id', chatId).maybeSingle();
      const key = lastDigits((chat as { phone: string | null } | null)?.phone);
      if (!key) return false;
      const { data, error } = await db.from('chatbot_tests').select('phone').eq('company_id', companyId).eq('status', 'active').gt('expires_at', new Date().toISOString());
      if (error) return false;
      return ((data ?? []) as { phone: string }[]).some((t) => lastDigits(t.phone) === key);
    },
    async listPendingTests() {
      const { data, error } = await db.from('chatbot_tests').select('id, company_id, instance_id, phone').eq('status', 'pending').order('created_at').limit(10);
      if (error) return [];
      return ((data ?? []) as { id: string; company_id: string; instance_id: string; phone: string }[]).map((r) => ({ id: r.id, companyId: r.company_id, instanceId: r.instance_id, phone: r.phone }) satisfies ChatbotTest);
    },
    async resetSessionsByPhone(companyId, phone) {
      const { data } = await db.from('private_chats').select('id, phone').eq('company_id', companyId).not('phone', 'is', null);
      const key = lastDigits(phone);
      const ids = ((data ?? []) as { id: string; phone: string | null }[]).filter((c) => lastDigits(c.phone) === key).map((c) => c.id);
      if (ids.length) await db.from('chatbot_sessions').delete().in('chat_id', ids);
    },
    async markTest(id, status, info) {
      await db.from('chatbot_tests').update({ status, error: info.error ?? null, expires_at: info.expiresAt?.toISOString() ?? null }).eq('id', id);
    },
    async savePoll(p) {
      const { error } = await db.from('chatbot_polls').upsert(
        { poll_wa_id: p.pollWaId, company_id: p.companyId, chat_id: p.chatId, instance_id: p.instanceId, jid: p.jid, option_ids: p.optionIds, poll_message: p.message },
        { onConflict: 'poll_wa_id' },
      );
      if (error) throw new Error(`chatbot poll: ${error.message}`);
    },
    async getPoll(pollWaId) {
      const { data } = await db.from('chatbot_polls').select('poll_wa_id, company_id, chat_id, instance_id, jid, option_ids').eq('poll_wa_id', pollWaId).maybeSingle();
      const r = data as { poll_wa_id: string; company_id: string; chat_id: string; instance_id: string; jid: string; option_ids: string[] } | null;
      return r ? ({ pollWaId: r.poll_wa_id, companyId: r.company_id, chatId: r.chat_id, instanceId: r.instance_id, jid: r.jid, optionIds: r.option_ids ?? [] } satisfies ChatbotPoll) : null;
    },
  };
}

/** Mensagem da enquete guardada (BufferJSON) pelo id: a chave para abrir os votos. */
export async function loadChatbotPollMessage(pollWaId: string): Promise<string | null> {
  const { data } = await db.from('chatbot_polls').select('poll_message').eq('poll_wa_id', pollWaId).maybeSingle();
  return (data as { poll_message: string | null } | null)?.poll_message ?? null;
}
