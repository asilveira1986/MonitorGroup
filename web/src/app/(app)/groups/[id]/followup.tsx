'use client';

import { CheckCheck, ListTodo, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { cn, formatDateTime } from '@/lib/format';
import { followupBadge, type FollowupInfo } from '@/lib/followup-view';
import { dismissGroupFollowup, reanalyzeGroupFollowup } from '../followup-actions';

/**
 * Pendência da conversa por regras (0167), em cima da conversa do grupo: com quem ficou a próxima ação, o porquê (o
 * trecho da mensagem) e o prazo citado. "Não está pendente" corrige à mão quando a regra errou.
 * Com a análise por IA ligada (0210), a pendência pode vir da IA (`followup_kind` = 'ai'): aparece a etiqueta "IA", com o
 * motivo ao passar o mouse, e o botão "Reanalisar".
 */
export function FollowupBar({
  groupId,
  info,
  canEdit,
  canDismiss,
  timeZone,
  messageAt,
}: {
  groupId: string;
  info: FollowupInfo;
  canEdit: boolean;
  /** "Não está pendente": só administradores ou quem recebeu a liberação (0233) */
  canDismiss: boolean;
  timeZone?: string;
  /** quando a mensagem do trecho foi enviada (a pendência pode ter começado antes, numa mensagem mais antiga) */
  messageAt?: string | null;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [reanalyzing, setReanalyzing] = useState(false);
  // hora de referência para o "prazo vencido" (a página recarrega sozinha a cada mensagem nova)
  const [now] = useState(() => Date.now());
  const fmt = (iso: string) => formatDateTime(iso, timeZone);
  const b = followupBadge(info, now, fmt);
  if (!b) return null;
  const isAi = info.followup_kind === 'ai';
  const reanalyze = async () => {
    setReanalyzing(true);
    try {
      const res = await reanalyzeGroupFollowup(groupId);
      if (!res.ok) return void toast.error(res.error);
      toast.success('Reanálise pedida. A IA analisa a conversa em poucos minutos.');
      router.refresh();
    } finally {
      setReanalyzing(false);
    }
  };
  const dismiss = async () => {
    setBusy(true);
    try {
      const res = await dismissGroupFollowup(groupId);
      if (!res.ok) return void toast.error(res.error);
      toast.success('Pendência retirada. Novas mensagens voltam a contar.');
      router.refresh();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className={cn(
        'mx-4 mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border px-3 py-1.5 text-xs sm:mx-5',
        b.overdue ? 'border-critical/40 bg-critical/[0.07]' : b.side === 'company' ? 'border-warning/40 bg-warning/[0.07]' : 'border-brand-line bg-brand-soft/40',
      )}
      role="status"
      aria-label="Pendência da conversa"
    >
      <span
        className={cn(
          'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[9px] font-semibold',
          b.overdue ? 'bg-critical text-white' : b.side === 'company' ? 'bg-warning/20 text-warning-ink' : 'bg-brand-soft text-brand-text',
        )}
      >
        <ListTodo className="h-3 w-3" aria-hidden /> {b.label}
      </span>
      {isAi && (
        <span
          className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-soft px-2 py-0.5 text-[9px] font-semibold text-brand-text"
          title={info.followup_why ?? 'Pendência decidida pela análise da conversa por IA'}
        >
          <Sparkles className="h-3 w-3" aria-hidden /> IA
        </span>
      )}
      <span className="min-w-0 flex-1 text-ink-2">
        <span className="font-medium text-ink">{info.followup_reason}</span>
        {info.followup_excerpt && (
          <>
            {' · '}
            <span className="italic">“{info.followup_excerpt}”</span>
            {(info.followup_actor || messageAt) && (
              <>
                {' '}
                ({[info.followup_actor, messageAt ? fmt(messageAt) : info.followup_since ? fmt(info.followup_since) : null].filter(Boolean).join(', ')})
              </>
            )}
            {/* a pendência pode ter começado numa mensagem anterior sem resposta: a data do começo fica à parte */}
            {info.followup_since && messageAt && Math.abs(new Date(messageAt).getTime() - new Date(info.followup_since).getTime()) > 5 * 60_000 && (
              <span className="ml-1 whitespace-nowrap text-muted" title="A primeira mensagem do cliente que ficou sem resposta, antes desta">
                · sem resposta desde {fmt(info.followup_since)}
              </span>
            )}
            {info.followup_message_id && messageAt && (
              <button
                type="button"
                onClick={() => window.dispatchEvent(new CustomEvent('group:jump', { detail: { id: info.followup_message_id, sent_at: messageAt } }))}
                className="ml-1.5 whitespace-nowrap font-medium text-brand-text underline-offset-2 hover:underline"
                title="Rolar a conversa até esta mensagem"
              >
                Ver mensagem
              </button>
            )}
          </>
        )}
        {info.followup_trigger && (
          <span className="ml-1 whitespace-nowrap text-muted" title="A frase da mensagem que disparou esta pendência. Se estiver errada, use Não está pendente.">
            · frase detectada: “{info.followup_trigger}”
          </span>
        )}
        {info.followup_due_at && (
          <span className={cn('ml-1 whitespace-nowrap', b.overdue && 'font-semibold text-critical-ink')}>
            · prazo {fmt(info.followup_due_at)}
            {b.overdue && ' (vencido)'}
          </span>
        )}
      </span>
      {canEdit && isAi && (
        <button
          type="button"
          onClick={() => void reanalyze()}
          disabled={reanalyzing}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-surface px-2 py-0.5 text-[9px] font-medium text-ink-2 hover:text-ink disabled:opacity-50"
          title="Pede uma análise nova desta conversa pela IA."
        >
          {reanalyzing ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />} Reanalisar
        </button>
      )}
      {canEdit && canDismiss && (
        <button
          type="button"
          onClick={() => void dismiss()}
          disabled={busy}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-surface px-2 py-0.5 text-[9px] font-medium text-ink-2 hover:text-ink disabled:opacity-50"
          title={isAi ? 'A IA errou? Tira a pendência; as próximas mensagens voltam a contar.' : 'A regra errou? Tira a pendência; as próximas mensagens voltam a contar.'}
        >
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <CheckCheck className="h-3 w-3" />} Não está pendente
        </button>
      )}
    </div>
  );
}
