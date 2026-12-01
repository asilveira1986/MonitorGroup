'use client';

import { CheckCheck, Sparkles, Undo2 } from 'lucide-react';
import Link from 'next/link';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Card, CardHeader } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { markFollowupAsRequest } from './actions/followup-review';

export type FollowupReviewRow = {
  id: number;
  kind: 'not_pending' | 'soft_courtesy' | 'no_reply';
  group_id: string | null;
  group_name: string | null;
  body: string | null;
  created_at: string;
  by_name: string | null;
  learned_at: string | null;
  reverted_at: string | null;
};

/**
 * Revisão das pendências (0206/0207): o que a equipe dispensou à mão ("Não está pendente" e "Marcar como respondida" do sem
 * resposta) e o que a regra de resposta curta tratou como cortesia, nos últimos 14 dias. A mesma frase dispensada por duas pessoas entra sozinha em "Mensagens a ignorar";
 * "Era pedido" desfaz e a conversa volta a ser pendente.
 */
export function FollowupReview({ rows, timeZone, disabled }: { rows: FollowupReviewRow[]; timeZone?: string; disabled: boolean }) {
  const [pending, start] = useTransition();
  const [done, setDone] = useState<Set<number>>(new Set());
  const mark = (id: number) =>
    start(async () => {
      const res = await markFollowupAsRequest(id);
      if (!res.ok) return void toast.error(res.error);
      setDone((prev) => new Set(prev).add(id));
      toast.success('Frase marcada como pedido. A conversa será recalculada.');
    });
  const manual = rows.filter((r) => r.kind === 'not_pending');
  const soft = rows.filter((r) => r.kind === 'soft_courtesy');
  const noReply = rows.filter((r) => r.kind === 'no_reply');
  const section = (title: string, hint: string, list: FollowupReviewRow[]) => (
    <div>
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="mb-2 text-xs text-muted">{hint}</p>
      {list.length === 0 ? (
        <p className="rounded-lg bg-surface-2/60 px-3 py-2 text-sm text-ink-2">Nada nos últimos 14 dias.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {list.map((r) => {
            const reverted = Boolean(r.reverted_at) || done.has(r.id);
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="italic">“{r.body}”</span>
                  <span className="ml-2 text-xs text-muted">
                    {r.group_id ? (
                      <Link href={`/groups/${r.group_id}`} className="hover:underline">
                        {r.group_name ?? 'grupo'}
                      </Link>
                    ) : (
                      (r.group_name ?? '')
                    )}{' '}
                    · {formatDateTime(r.created_at, timeZone)}
                    {r.by_name && ` · ${r.by_name}`}
                  </span>
                </span>
                {r.learned_at && !reverted && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-good/10 px-2 py-0.5 text-[10px] font-semibold text-good-ink" title="Duas pessoas dispensaram a mesma frase: agora ela é ignorada sozinha (Mensagens a ignorar)">
                    <Sparkles className="h-3 w-3" aria-hidden /> aprendida
                  </span>
                )}
                {reverted ? (
                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-muted">
                    <Undo2 className="h-3 w-3" aria-hidden /> marcada como pedido
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={disabled || pending}
                    onClick={() => mark(r.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-ink-2 hover:text-ink disabled:opacity-50"
                    title="Não era cortesia: a frase volta a pedir resposta e a conversa é recalculada"
                  >
                    <CheckCheck className="h-3 w-3" aria-hidden /> Era pedido
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
  return (
    <Card>
      <CardHeader
        title="Revisão das pendências"
        description="O que a equipe dispensou à mão (pendente e sem resposta) e o que o sistema tratou como cortesia. Se algo era um pedido de verdade, use Era pedido: a regra aprende."
      />
      <div className="space-y-5 p-4 sm:p-5">
        {section('Dispensadas à mão (Não está pendente)', 'A mesma frase dispensada por duas pessoas diferentes passa a ser ignorada sozinha.', manual)}
        {section('Sem resposta marcadas como respondidas à mão', 'Mensagens do cliente que estavam em Aguardando resposta e alguém marcou como respondida. Se a mesma frase curta foi marcada por duas pessoas, passa a ser ignorada sozinha.', noReply)}
        {section('Tratadas como cortesia pela regra de resposta curta', 'Resposta curta logo depois da equipe, sem pergunta, pedido, número nem problema.', soft)}
      </div>
    </Card>
  );
}
