import { AdminNotice } from '@/components/admin-notice';
import { appSettings } from '@/lib/app-settings';
import { requireProfile } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import type { AppSettings } from '@/lib/types';
import { ConversationAiSettings, type ConversationAiDivergence, type ConversationAiSummary } from '../conversation-ai-settings';
import { DocumentAiSettings, type DocumentAiSummary } from '../document-ai-settings';
import { FollowupReview, type FollowupReviewRow } from '../followup-review';
import { FollowupSettings } from '../followup-settings';
import { IgnoreSettings } from '../ignore-settings';
import { ReplySettings } from '../reply-settings';

// salvar "Mensagens a ignorar" reavalia as mensagens já recebidas (pode levar alguns segundos)
export const maxDuration = 60;

/** Atendimento › Respostas e mensagens: responder pelo sistema e as mensagens a ignorar. */
export default async function ServiceSettingsPage() {
  const profile = await requireProfile();
  const { data } = await appSettings();
  const disabled = profile.role !== 'admin';
  // revisão das pendências (0206): só administradores; sem o script a função não existe
  const supabase = await createClient();
  const review = disabled ? null : await supabase.rpc('followup_review', { p_days: 14 });
  // análise por IA (0210): números e divergências; sem o script as funções não existem e o quadro some
  const [aiSummary, aiDivergences, docSummary] = disabled
    ? [null, null, null]
    : await Promise.all([
        supabase.rpc('conversation_ai_summary', { p_days: 14 }),
        supabase.rpc('conversation_ai_divergences', { p_days: 14, p_limit: 50 }),
        // análise de documentos (0226): sem o script a função não existe e o resumo some
        supabase.rpc('document_ai_summary', { p_days: 30 }),
      ]);
  return (
    <div className="space-y-4">
      {disabled && <AdminNotice />}
      <ReplySettings settings={data as AppSettings} disabled={disabled} />
      <IgnoreSettings settings={data as AppSettings} disabled={disabled} />
      <FollowupSettings settings={data as AppSettings} disabled={disabled} />
      <ConversationAiSettings
        settings={data as AppSettings}
        summary={aiSummary && !aiSummary.error ? (aiSummary.data as ConversationAiSummary) : null}
        divergences={aiDivergences && !aiDivergences.error ? ((aiDivergences.data ?? []) as ConversationAiDivergence[]) : []}
        timeZone={(data as AppSettings | null)?.timezone}
        disabled={disabled}
      />
      <DocumentAiSettings
        settings={data as AppSettings}
        summary={docSummary && !docSummary.error ? (docSummary.data as DocumentAiSummary) : null}
        disabled={disabled}
      />
      {review && !review.error && <FollowupReview rows={(review.data ?? []) as FollowupReviewRow[]} timeZone={(data as AppSettings | null)?.timezone} disabled={disabled} />}
    </div>
  );
}
