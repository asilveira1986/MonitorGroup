'use server';

import { revalidatePath } from 'next/cache';
import type { ActionResult as Result } from '@/lib/action-result';
import { canDoAction } from '@/lib/action-access';
import { requireProfile } from '@/lib/auth';
import { friendlyDbError } from '@/lib/db-errors';
import { createClient } from '@/lib/supabase/server';

/** "Não está pendente" (0167): tira a pendência da conversa; só as mensagens seguintes voltam a contar. */
export async function dismissGroupFollowup(groupId: string): Promise<Result> {
  const me = await requireProfile();
  if (!canDoAction(me, 'not_pending')) return { ok: false, error: 'Você não tem permissão para marcar como sem pendência. Peça a um administrador.' };
  const supabase = await createClient();
  const { error } = await supabase.rpc('dismiss_group_followup', { p_group_id: groupId });
  if (error) return { ok: false, error: friendlyDbError(error.message) };
  revalidatePath(`/groups/${groupId}`);
  revalidatePath('/panel');
  return { ok: true };
}

/** "Reanalisar" (0210): pede uma análise nova da conversa por IA; o worker refaz em poucos minutos. */
export async function reanalyzeGroupFollowup(groupId: string): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('reanalyze_group_followup', { p_group_id: groupId });
  if (error) return { ok: false, error: /reanalyze_group_followup/.test(error.message) ? 'Falta aplicar o script do banco (item 0210).' : friendlyDbError(error.message) };
  revalidatePath(`/groups/${groupId}`);
  revalidatePath('/panel');
  return { ok: true };
}
