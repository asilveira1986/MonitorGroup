'use server';

import { revalidatePath } from 'next/cache';
import { requireAdmin } from '@/lib/auth';
import { dbResult as result, type ActionResult as Result } from '@/lib/action-result';
import { createClient } from '@/lib/supabase/server';

/**
 * "Era pedido" (0206): a mensagem não era cortesia. A frase deixa de ser ignorada, passa a valer como pedido e a conversa
 * é recalculada pelo worker.
 */
export async function markFollowupAsRequest(feedbackId: number): Promise<Result> {
  await requireAdmin();
  const supabase = await createClient();
  const { error } = await supabase.rpc('followup_mark_request', { p_feedback_id: feedbackId });
  if (!error) {
    revalidatePath('/settings/atendimento');
    revalidatePath('/panel');
  }
  return result(error);
}
