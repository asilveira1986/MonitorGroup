'use server';

import { revalidatePath } from 'next/cache';
import type { ActionResult as Result } from '@/lib/action-result';
import { requireAdmin } from '@/lib/auth';
import { validateChatbot, type ChatbotInput } from '@/lib/chatbot';
import { friendlyDbError } from '@/lib/db-errors';
import { createClient } from '@/lib/supabase/server';

/** Salva o chatbot da empresa: liga/desliga, textos, tempos e as opções do menu (só administradores). */
export async function saveChatbot(input: ChatbotInput): Promise<Result> {
  const profile = await requireAdmin();
  const checked = validateChatbot(input);
  if (!checked.ok) return checked;
  const v = checked.value;
  const supabase = await createClient();

  // os setores precisam ser da empresa (a leitura respeita as permissões de quem pede)
  const sectorIds = [...new Set(v.options.map((o) => o.sectorId).filter((s): s is string => Boolean(s)))];
  if (sectorIds.length) {
    const { data, error } = await supabase.from('sectors').select('id').in('id', sectorIds);
    if (error) return { ok: false, error: friendlyDbError(error.message) };
    if ((data ?? []).length !== sectorIds.length) return { ok: false, error: 'Algum setor não foi encontrado.' };
  }

  // opções primeiro: se o script do banco não rodou, o erro aparece antes de mexer em qualquer coisa
  const { data: current, error: listError } = await supabase.from('chatbot_options').select('id');
  if (listError) return { ok: false, error: friendlyDbError(listError.message) };
  const existing = new Set(((current ?? []) as { id: string }[]).map((o) => o.id));
  const kept = new Set(v.options.map((o) => o.id).filter((id): id is string => Boolean(id && existing.has(id))));
  const removed = [...existing].filter((id) => !kept.has(id));
  if (removed.length) {
    const { error } = await supabase.from('chatbot_options').delete().in('id', removed);
    if (error) return { ok: false, error: friendlyDbError(error.message) };
  }
  for (const [position, o] of v.options.entries()) {
    const row = { position, label: o.label, kind: o.kind, sector_id: o.sectorId, reply: o.reply, enabled: o.enabled };
    const { error } =
      o.id && kept.has(o.id)
        ? await supabase.from('chatbot_options').update(row).eq('id', o.id)
        : await supabase.from('chatbot_options').insert({ ...row, company_id: profile.company_id });
    if (error) return { ok: false, error: friendlyDbError(error.message) };
  }

  const { error } = await supabase.from('chatbot_settings').upsert(
    {
      company_id: profile.company_id,
      enabled: v.enabled,
      menu_style: v.menuStyle,
      welcome_message: v.welcomeMessage,
      menu_prompt: v.menuPrompt,
      invalid_message: v.invalidMessage,
      handoff_message: v.handoffMessage,
      reset_hours: v.resetHours,
      max_invalid: v.maxInvalid,
      updated_at: new Date().toISOString(),
      updated_by: profile.id,
    },
    { onConflict: 'company_id' },
  );
  revalidatePath('/settings/chatbot');
  return error ? { ok: false, error: friendlyDbError(error.message) } : { ok: true };
}
