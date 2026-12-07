'use server';

import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { dbResult as result, type ActionResult as Result } from '@/lib/action-result';
import { normalizeShortcut, type QuickReply } from '@/lib/quick-replies';
import { reapplyIgnoreRules, type ReapplySummary } from '@/lib/reapply-ignore';
import { createClient } from '@/lib/supabase/server';

/** Mensagens a ignorar: agradecimentos, figurinha/emoji e frases da empresa. */
export async function saveIgnoreSettings(values: {
  acknowledgements: boolean;
  stickers: boolean;
  phrases: string[];
  /** reação da equipe conta como resposta (0111) */
  reactions?: boolean;
}): Promise<Result & { summary?: ReapplySummary }> {
  const profile = await requireAdmin();
  const phrases = [...new Set(values.phrases.map((p) => p.trim().replace(/\s+/g, ' ')).filter(Boolean))]
    .map((p) => p.slice(0, 120))
    .slice(0, 200);
  const supabase = await createClient();
  const { error } = await supabase
    .from('app_settings')
    .update({
      ignore_acknowledgements: values.acknowledgements,
      ignore_stickers_emoji: values.stickers,
      ignore_phrases: phrases,
      updated_at: new Date().toISOString(),
    })
    .eq('company_id', profile.company_id);
  if (error) return result(error);
  // à parte: sem o script 0111 a coluna não existe e o resto salva normal
  if (values.reactions !== undefined) {
    await supabase.from('app_settings').update({ reaction_answers: values.reactions }).eq('company_id', profile.company_id);
  }
  // as mensagens já recebidas passam pelas mesmas regras
  let summary: ReapplySummary | undefined;
  try {
    if (profile.company_id) summary = await reapplyIgnoreRules(profile.company_id, {
      acknowledgements: values.acknowledgements,
      stickers: values.stickers,
      phrases,
    });
  } catch (err) {
    revalidatePath('/', 'layout');
    return { ok: false, error: `Regras salvas, mas não foi possível atualizar as mensagens já recebidas: ${(err as Error).message}` };
  }
  revalidatePath('/', 'layout');
  return { ok: true, summary };
}

export async function saveQuickReply(values: {
  id: string | null;
  shortcut: string;
  title: string;
  body: string;
}): Promise<Result & { item?: QuickReply }> {
  await requireAdmin();
  const shortcut = normalizeShortcut(values.shortcut);
  const body = values.body.trim();
  if (!shortcut) return { ok: false, error: 'Informe o atalho (letras, números, - ou _).' };
  if (!body) return { ok: false, error: 'Escreva o texto da mensagem.' };
  const row = { shortcut, title: values.title.trim() || null, body: body.slice(0, 4000), updated_at: new Date().toISOString() };
  const supabase = await createClient();
  const query = values.id
    ? supabase.from('quick_replies').update(row).eq('id', values.id)
    : supabase.from('quick_replies').insert(row);
  const { data, error } = await query.select('id, shortcut, title, body').single();
  if (error?.code === '23505') return { ok: false, error: `Já existe uma mensagem rápida com o atalho \\${shortcut}.` };
  if (error) return result(error);
  revalidatePath('/settings/quick-replies');
  revalidatePath('/groups', 'layout');
  return { ok: true, item: data as QuickReply };
}

/** Qual mensagem rápida encerra a conversa (padrão \fechamento). */
export async function saveClosingShortcut(shortcut: string): Promise<Result> {
  const profile = await requireAdmin();
  const value = normalizeShortcut(shortcut);
  if (!value) return { ok: false, error: 'Escolha a mensagem rápida de fechamento.' };
  const supabase = await createClient();
  const { error } = await supabase
    .from('app_settings')
    .update({ closing_shortcut: value, updated_at: new Date().toISOString() })
    .eq('company_id', profile.company_id);
  revalidatePath('/', 'layout');
  return result(error);
}

export async function deleteQuickReply(id: string): Promise<Result> {
  await requireAdmin();
  const supabase = await createClient();
  const { error } = await supabase.from('quick_replies').delete().eq('id', id);
  revalidatePath('/settings/quick-replies');
  return result(error);
}

export async function saveReplySettings(values: {
  enabled: boolean;
  signName: boolean;
  allowed: 'all' | 'admin';
  /** assinatura no privado (0116) */
  signPrivate?: boolean;
}): Promise<Result> {
  await requireAdmin();
  const supabase = await createClient();
  const { error } = await supabase
    .from('app_settings')
    .update({
      reply_enabled: values.enabled,
      reply_sign_name: values.signName,
      reply_allowed: values.allowed === 'admin' ? 'admin' : 'all',
      ...(values.signPrivate === undefined ? {} : { private_sign_name: values.signPrivate }),
      updated_at: new Date().toISOString(),
    })
    .eq('company_id', (await requireAdmin()).company_id);
  revalidatePath('/', 'layout');
  return result(error);
}

/** Mensagens recebidas antes desta data (YYYY-MM-DD, início do dia) não contam como pendentes; vazio = tudo conta (0187). */
export async function savePendingCutoff(date: string | null): Promise<Result & { updated?: number }> {
  await requireAdmin();
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: 'Data inválida.' };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('set_pending_ignore_before', { p_date: date || null });
  if (error) return /set_pending_ignore_before/.test(error.message) ? { ok: false, error: 'Falta aplicar o script do banco (item 0187).' } : result(error);
  revalidatePath('/', 'layout');
  return { ok: true, updated: Number(data ?? 0) };
}

/** Pendência da conversa por regras (0167): liga/desliga e as frases de pedido ao cliente e de entrega (vazio = padrão). */
export async function saveFollowupSettings(values: { enabled: boolean; requestPhrases: string[]; deliveryPhrases: string[] }): Promise<Result> {
  const profile = await requireAdmin();
  const clean = (list: string[]) => {
    const out = [...new Set(list.map((p) => p.trim().replace(/\s+/g, ' ').toLowerCase()).filter(Boolean))].map((p) => p.slice(0, 80)).slice(0, 300);
    return out.length ? out : null;
  };
  const supabase = await createClient();
  const { error } = await supabase
    .from('app_settings')
    .update({
      followup_enabled: values.enabled,
      followup_request_phrases: clean(values.requestPhrases),
      followup_delivery_phrases: clean(values.deliveryPhrases),
      updated_at: new Date().toISOString(),
    })
    .eq('company_id', profile.company_id);
  if (error) return result(error);
  // regras novas: o worker recalcula a pendência dos grupos aos poucos
  await supabase.rpc('recompute_followups');
  revalidatePath('/', 'layout');
  return { ok: true };
}

/**
 * Análise da conversa por IA (0210): liga/desliga e o teto de análises por mês (0 = sem limite). Ligada, a IA decide a
 * pendência da conversa no lugar das regras; desligada, valem as regras. Nos dois casos o worker recalcula os grupos aos poucos.
 */
export async function saveConversationAiSettings(values: { enabled: boolean; monthlyLimit: number }): Promise<Result> {
  const profile = await requireAdmin();
  const limit = Math.floor(Number(values.monthlyLimit));
  if (!Number.isFinite(limit) || limit < 0 || limit > 1_000_000) return { ok: false, error: 'Informe um limite entre 0 e 1.000.000 (0 = sem limite).' };
  const supabase = await createClient();
  const { error } = await supabase
    .from('app_settings')
    .update({ conversation_ai_enabled: values.enabled, conversation_ai_monthly_limit: limit, updated_at: new Date().toISOString() })
    .eq('company_id', profile.company_id);
  if (error) return /conversation_ai/.test(error.message) ? { ok: false, error: 'Falta aplicar o script do banco (item 0210).' } : result(error);
  await supabase.rpc('recompute_followups');
  revalidatePath('/', 'layout');
  return { ok: true };
}

const DOCUMENT_AI_MESSAGE_TYPES = ['document', 'image'];

/** Análise de documentos (0226): liga/desliga, modo (regras ou IA), o que analisar, o que vira alerta e o limite do mês. */
export async function saveDocumentAiSettings(values: {
  enabled: boolean;
  mode: 'rules' | 'ai';
  types: string[];
  alertKinds: string[];
  demandKinds: string[];
  monthlyLimit: number;
}): Promise<Result> {
  const profile = await requireAdmin();
  const limit = Math.floor(Number(values.monthlyLimit));
  if (!Number.isFinite(limit) || limit < 0 || limit > 1_000_000) return { ok: false, error: 'Informe um limite entre 0 e 1.000.000 (0 = sem limite).' };
  const types = values.types.filter((t) => DOCUMENT_AI_MESSAGE_TYPES.includes(t));
  if (values.enabled && !types.length) return { ok: false, error: 'Escolha ao menos um tipo de arquivo para analisar.' };
  const alertKinds = [...new Set(values.alertKinds.map((k) => k.trim()).filter((k) => /^[a-z_]{2,40}$/.test(k)))].slice(0, 20);
  const demandKinds = [...new Set(values.demandKinds.map((k) => k.trim()).filter((k) => /^[a-z_]{2,40}$/.test(k)))].slice(0, 20);
  const supabase = await createClient();
  const { error } = await supabase
    .from('app_settings')
    .update({
      document_ai_demand_kinds: demandKinds,
      document_ai_mode: values.mode === 'ai' ? 'ai' : 'rules',
      document_ai_enabled: values.enabled,
      document_ai_types: types.length ? types : ['document'],
      document_ai_alert_kinds: alertKinds,
      document_ai_monthly_limit: limit,
      updated_at: new Date().toISOString(),
    })
    .eq('company_id', profile.company_id);
  if (error) return /document_ai/.test(error.message) ? { ok: false, error: 'Falta aplicar o script do banco (item 0226).' } : result(error);
  revalidatePath('/', 'layout');
  return { ok: true };
}
