'use server';

import { revalidatePath } from 'next/cache';
import { requireProfile } from '@/lib/auth';
import { friendlyDbError } from '@/lib/db-errors';
import { createClient } from '@/lib/supabase/server';

type Result = { ok: true } | { ok: false; error: string };

/** Encaminha a conversa do grupo para outro setor, com um recado (0236). */
export async function createGroupHandoff(groupId: string, toSectorId: string, note: string): Promise<Result> {
  await requireProfile();
  const { error } = await (await createClient()).rpc('create_group_handoff', { p_group: groupId, p_to_sector: toSectorId, p_note: note });
  if (error) return { ok: false, error: friendlyDbError(error.message) };
  revalidatePath('/groups', 'layout');
  revalidatePath('/pending');
  return { ok: true };
}

/** Conclui o encaminhamento (o setor de destino deixa de ter acesso ao grupo). */
export async function resolveGroupHandoff(id: string): Promise<Result> {
  await requireProfile();
  const { error } = await (await createClient()).rpc('resolve_group_handoff', { p_id: id });
  if (error) return { ok: false, error: friendlyDbError(error.message) };
  revalidatePath('/groups', 'layout');
  revalidatePath('/pending');
  return { ok: true };
}
