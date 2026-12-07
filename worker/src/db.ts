import { createClient } from '@supabase/supabase-js';
import { env } from './env.js';
import { withTimeout } from './http-timeout.js';

export const db = createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
  // prazo em toda chamada ao Supabase: uma conexão pendurada não segura a fila de mensagens do número (http-timeout.ts)
  global: { fetch: withTimeout() },
});

export type InstanceRow = {
  id: string;
  company_id: string;
  name: string;
  phone: string | null;
  status: 'disconnected' | 'connecting' | 'qr' | 'connected';
  requested_action: 'connect' | 'logout' | 'reimport' | 'sync_contacts' | null;
  connected_at: string | null;
};

export type GroupRow = {
  id: string;
  company_id: string;
  instance_id: string;
  jid: string;
  name: string;
  monitored: boolean;
  sla_minutes: number | null;
  pending_since: string | null;
  last_message_at: string | null;
  removed_at: string | null;
  created_at: string;
};

export type TeamMemberRow = {
  id: string;
  company_id: string;
  name: string;
  phone: string | null;
  jid: string | null;
  active: boolean;
};

export type AppSettings = {
  company_id: string;
  company_name: string;
  timezone: string;
  business_days: number[];
  business_start: string;
  business_end: string;
  default_sla_minutes: number;
  auto_monitor_new_groups: boolean;
  ignore_acknowledgements: boolean;
  ignore_stickers_emoji?: boolean;
  /** frases do cliente a ignorar (além dos agradecimentos padrão) */
  ignore_phrases?: string[];
  /** atalho da mensagem rápida que encerra a conversa (padrão "fechamento") */
  closing_shortcut?: string;
  /** fotos de perfil dos participantes e do grupo */
  avatars_enabled?: boolean;
  media_store_enabled?: boolean;
  media_store_types?: string[];
  media_retention_days?: number;
  history_import_days: number;
  demand_manual_enabled: boolean;
  demand_command_enabled: boolean;
  demand_keyword_enabled: boolean;
  demand_keywords: string[];
  demand_ai_enabled: boolean;
  demand_commitment_enabled?: boolean;
  demand_commitment_keywords?: string[];
  demand_commitment_verbs?: string[];
  /** pendência da conversa por regras (0167) */
  followup_enabled?: boolean;
  /** mensagens recebidas antes desta data não contam como pendentes (0187) */
  pending_ignore_before?: string | null;
  followup_request_phrases?: string[] | null;
  followup_delivery_phrases?: string[] | null;
  /** análise da conversa por IA no lugar da pendência por regras (0210; desligada por padrão) */
  conversation_ai_enabled?: boolean;
  /** teto de análises por mês (0 = sem limite) */
  conversation_ai_monthly_limit?: number | null;
  /** análise de documentos por IA (0226; desligada por padrão) */
  document_ai_enabled?: boolean;
  /** tipos de mensagem analisados ('document', 'image') */
  document_ai_types?: string[] | null;
  /** tipos de documento que abrem alerta (+ 'ilegivel') */
  document_ai_alert_kinds?: string[] | null;
  /** teto de análises por mês (0 = sem limite) */
  document_ai_monthly_limit?: number | null;
  /** tipos de documento que abrem demanda (intimação, citação...) */
  document_ai_demand_kinds?: string[] | null;
};

export type AlertRule = {
  id: string;
  company_id: string;
  name: string;
  type:
    | 'no_response'
    | 'keyword'
    | 'high_volume'
    | 'disconnected'
    | 'inactivity'
    | 'deadline_missed'
    | 'rework'
    | 'recurrence';
  severity: 'info' | 'warning' | 'critical';
  active: boolean;
  threshold_minutes: number | null;
  threshold_count: number | null;
  keywords: string[] | null;
  group_ids: string[] | null;
  business_hours_only: boolean;
  cooldown_minutes: number;
  notify_in_app: boolean;
  notify_emails: string[];
  notify_whatsapp: string[];
  notify_webhook_url: string | null;
  /** avisa também os responsáveis do grupo (0056) */
  notify_responsibles?: boolean;
  indicator_key?: string | null;
};

/** Lança erro se a resposta do Supabase tiver falhado. */
export function check<T>(res: { data: T; error: { message: string } | null }, context: string): T {
  if (res.error) {
    throw new Error(`${context}: ${res.error.message}`);
  }
  return res.data;
}
