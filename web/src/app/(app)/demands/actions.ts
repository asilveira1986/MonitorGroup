'use server';

import { revalidatePath } from 'next/cache';
import type { ActionResult as Result } from '@/lib/action-result';
import { requireAdmin, requireProfile } from '@/lib/auth';
import { friendlyDbError } from '@/lib/db-errors';
import { parsePhones } from '@/lib/phones';
import { createClient } from '@/lib/supabase/server';
import type { DemandStatus } from '@/lib/types';

const result = (error: { message: string } | null | undefined): Result =>
  error ? { ok: false, error: error.message } : { ok: true };

const isoOrNull = (v: FormDataEntryValue | string | null | undefined) => {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** Cria uma demanda (manual). Aceita uma mensagem de origem. */
export async function createDemand(input: {
  groupId: string;
  description: string;
  messageId?: string | null;
  type?: string | null;
  assigneeId?: string | null;
  promisedAt?: string | null;
}): Promise<Result> {
  const profile = await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('create_demand', {
    p_group_id: input.groupId,
    p_description: input.description,
    p_message_id: input.messageId || null,
    p_type: input.type || null,
    p_assignee_id: input.assigneeId || null,
    p_promised_at: isoOrNull(input.promisedAt),
    p_source: 'manual',
    p_actor: profile.full_name || profile.email,
  });
  revalidatePath('/', 'layout');
  return result(error);
}

/** Confirma a demanda proposta a partir de um documento (0238); a equipe pode ajustar o texto e o prazo. */
export async function confirmDocumentDemand(input: { messageId: string; description?: string; promisedAt?: string | null }): Promise<Result> {
  const profile = await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('confirm_document_demand', {
    p_message_id: input.messageId,
    p_description: input.description?.trim() || null,
    p_promised_at: isoOrNull(input.promisedAt),
    p_actor: profile.full_name || profile.email,
  });
  revalidatePath('/', 'layout');
  return result(error);
}

/** Dispensa a demanda proposta a partir de um documento (0238). */
export async function dismissDocumentDemand(messageId: string): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('dismiss_document_demand', { p_message_id: messageId });
  revalidatePath('/', 'layout');
  return result(error);
}

export async function updateDemand(
  id: string,
  changes: {
    status?: DemandStatus;
    assignee_id?: string | null;
    promised_at?: string | null;
    description?: string;
    type?: string | null;
    confirmed?: boolean;
  },
): Promise<Result> {
  const profile = await requireProfile();
  const supabase = await createClient();
  const payload: Record<string, unknown> = { ...changes };
  if ('promised_at' in changes) payload.promised_at = isoOrNull(changes.promised_at);
  const { error } = await supabase.rpc('update_demand', {
    p_id: id,
    p_changes: payload,
    p_actor: profile.full_name || profile.email,
  });
  revalidatePath('/', 'layout');
  return result(error);
}

export async function registerFollowup(id: string): Promise<Result> {
  const profile = await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('register_demand_followup', {
    p_id: id,
    p_actor: profile.full_name || profile.email,
  });
  revalidatePath('/', 'layout');
  return result(error);
}

/** Origens de demanda (somente admin). */
export async function saveDemandSettings(values: {
  manual: boolean;
  command: boolean;
  keyword: boolean;
  keywords: string[];
  ai: boolean;
  commitment: boolean;
  commitmentKeywords: string[];
  commitmentVerbs: string[];
}): Promise<Result> {
  await requireAdmin();
  const supabase = await createClient();
  const { error } = await supabase
    .from('app_settings')
    .update({
      demand_manual_enabled: values.manual,
      demand_command_enabled: values.command,
      demand_keyword_enabled: values.keyword,
      demand_keywords: values.keywords.map((k) => k.trim()).filter(Boolean),
      demand_ai_enabled: values.ai,
      demand_commitment_enabled: values.commitment,
      demand_commitment_keywords: values.commitmentKeywords.map((k) => k.trim()).filter(Boolean),
      demand_commitment_verbs: values.commitmentVerbs.map((k) => k.trim().toLowerCase()).filter(Boolean),
      updated_at: new Date().toISOString(),
    })
    .eq('company_id', (await requireAdmin()).company_id);
  revalidatePath('/', 'layout');
  return result(error);
}

/** Avisos ao cliente (0091 registro, 0092 conclusão): liga/desliga e o texto (vazio = o padrão). */
/** colunas de cada aviso (ligado, texto): ao cliente (0091/0092) e no WhatsApp da equipe (0106) */
const NOTICE_COLUMNS = {
  created: ['demand_notify_client', 'demand_notify_template'],
  done: ['demand_done_notify', 'demand_done_template'],
  agenda_new: ['agenda_whats_new', 'agenda_whats_new_template'],
  agenda_reminder: ['agenda_whats_reminder', 'agenda_whats_reminder_template'],
  demand_assignee: ['demand_whats_assignee', 'demand_whats_assignee_template'],
  pending_daily: ['pending_daily_whats', 'pending_daily_whats_template'],
} as const;

export async function saveDemandNotice(values: { kind?: keyof typeof NOTICE_COLUMNS; enabled: boolean; template: string; times?: string[]; phones?: string; team?: boolean; groupIds?: string[]; instanceId?: string | null }): Promise<Result> {
  const admin = await requireAdmin();
  const supabase = await createClient();
  const [on, text] = NOTICE_COLUMNS[values.kind ?? 'created'];
  // resumo diário de pendências: horários "HH:MM" (0220, até 6), números (0217) e grupos de destino (0220)
  const extra: Record<string, string | boolean | string[] | null> = {};
  if (values.kind === 'pending_daily') {
    const times = [...new Set(values.times ?? [])].sort();
    if (times.length < 1 || times.length > 6 || !times.every((x) => /^([01]\d|2[0-3]):[0-5]\d$/.test(x)))
      return { ok: false, error: 'Informe de 1 a 6 horários do envio (ex.: 12:00 e 18:00).' };
    extra.pending_daily_whats_times = times;
    extra.pending_daily_whats_time = times[0];
    const phones = parsePhones(values.phones ?? '');
    if (!phones.ok) return { ok: false, error: `Número inválido: ${phones.bad}. Use DDD + número, ex.: (11) 91234-5678.` };
    extra.pending_daily_whats_phones = phones.list;
    extra.pending_daily_whats_team = values.team ?? true;
    // número de envio (0221): um número conectado da empresa, ou nenhum (o primeiro conectado)
    let instanceId: string | null = null;
    if (values.instanceId) {
      const { data: inst } = await supabase.from('whatsapp_instances').select('id').eq('id', values.instanceId).maybeSingle();
      if (!inst) return { ok: false, error: 'Número de envio não encontrado.' };
      instanceId = inst.id as string;
    }
    extra.pending_daily_whats_instance_id = instanceId;
    // grupos de destino: qualquer grupo da empresa, de qualquer número conectado (0229)
    const { data: options } = await supabase.rpc('pending_daily_group_options');
    const allowed = new Set(
      ((options ?? []) as { id: string }[]).map((g) => g.id),
    );
    extra.pending_daily_whats_group_ids = [...new Set(values.groupIds ?? [])].filter((id) => allowed.has(id));
  }
  const { error } = await supabase
    .from('app_settings')
    .update({ [on]: values.enabled, [text]: values.template.trim() || null, ...extra, updated_at: new Date().toISOString() })
    .eq('company_id', admin.company_id);
  revalidatePath('/settings/demand-types');
  revalidatePath('/settings/notices');
  return result(error);
}

/**
 * Testar o resumo diário de pendências agora (0218): manda ao administrador e aos números salvos,
 * sem esperar o horário. Devolve a mensagem para mostrar.
 */
export async function testPendingDaily(): Promise<{ ok: true; message: string } | { ok: false; error: string }> {
  await requireAdmin();
  const { data, error } = await (await createClient()).rpc('send_pending_daily_test');
  if (error) return { ok: false, error: friendlyDbError(error.message) };
  const r = (data ?? {}) as { queued?: number; groups?: number };
  if (!r.groups) return { ok: true, message: 'Nenhum grupo pendente agora: não há o que enviar.' };
  if (!r.queued) return { ok: false, error: 'Ninguém para receber: cadastre seu telefone em Meu perfil ou digite um número, escolha um grupo e salve.' };
  return { ok: true, message: `Teste na fila: ${r.queued} mensagem(ns) saem em instantes pelo WhatsApp.` };
}

/**
 * "Demanda entregue" com observação opcional (0092): a observação vai no aviso de conclusão ao
 * cliente. Sem o script, só marca a entrega.
 */
export async function deliverDemand(id: string, note: string): Promise<Result> {
  const profile = await requireProfile();
  const supabase = await createClient();
  const actor = profile.full_name || profile.email;
  const { error } = await supabase.rpc('deliver_demand', { p_id: id, p_note: note.trim() || null, p_actor: actor });
  if (error && /deliver_demand/.test(error.message)) {
    const r = await supabase.rpc('update_demand', { p_id: id, p_changes: { status: 'entregue' }, p_actor: actor });
    revalidatePath('/', 'layout');
    return result(r.error);
  }
  revalidatePath('/', 'layout');
  return result(error);
}
