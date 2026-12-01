'use client';

import { Save, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button, Card, CardHeader, Input } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import type { AppSettings } from '@/lib/types';
import { saveConversationAiSettings } from './actions/replies';
import { Row } from './demand-settings';

export type ConversationAiSummary = {
  analyzed: number;
  used: number;
  agreed: number;
  diverged: number;
  uncertain: number;
  errors: number;
  month_calls: number;
  month_input_tokens: number;
  month_output_tokens: number;
};

export type ConversationAiDivergence = {
  group_id: string;
  group_name: string | null;
  rules_status: string;
  ai_status: string;
  summary: string | null;
  reason: string | null;
  confidence: string | null;
  analyzed_at: string;
};

const STATUS: Record<string, string> = { company: 'Pendente empresa', client: 'Pendente cliente', resolved: 'Sem pendência' };
const nf = new Intl.NumberFormat('pt-BR');

/**
 * Análise da conversa por IA (0210): o Claude Haiku lê as últimas mensagens de cada grupo e decide se está aguardando
 * resposta (da empresa ou do cliente) ou se o assunto está encerrado. Desligada por padrão. Mostra a concordância com as
 * regras e onde as duas discordaram, para testar antes de confiar.
 */
export function ConversationAiSettings({
  settings,
  summary,
  divergences,
  timeZone,
  disabled,
}: {
  settings: AppSettings;
  summary: ConversationAiSummary | null;
  divergences: ConversationAiDivergence[];
  timeZone?: string;
  disabled: boolean;
}) {
  const [enabled, setEnabled] = useState(Boolean(settings.conversation_ai_enabled));
  const [limit, setLimit] = useState(String(settings.conversation_ai_monthly_limit ?? 30000));
  const [pending, start] = useTransition();
  const lock = disabled || pending;
  const compared = summary ? summary.agreed + summary.diverged : 0;
  const agreement = compared ? Math.round((summary!.agreed / compared) * 100) : null;

  return (
    <Card>
      <CardHeader
        title="Análise da conversa por IA"
        description='O Claude Haiku lê as últimas mensagens de cada grupo e decide se está aguardando resposta ("Pendente empresa" ou "Pendente cliente") ou se o assunto está encerrado. Desligada por padrão.'
      />
      <div className="divide-y divide-line px-4 pb-4 sm:px-5">
        <Row
          icon={Sparkles}
          title="Usar a IA para decidir a pendência da conversa"
          text={
            <>
              Ligada, a IA <b>substitui</b> a pendência por regras (etiquetas do Painel de grupos e a barra em cima da conversa). Desligada, ou quando a IA
              não tem certeza, dá erro ou o limite do mês acaba, <b>vale a pendência por regras</b> de sempre. O “Aguardando resposta” (fila, SLA e alertas) não muda.
              São enviadas as últimas 40 mensagens, com e-mail, telefone, CPF/CNPJ e números longos mascarados. Precisa de <code>ANTHROPIC_API_KEY</code> no worker.
            </>
          }
          checked={enabled}
          onChange={setEnabled}
          disabled={lock}
        />
        <div className="space-y-1 py-3">
          <label className="text-sm font-medium" htmlFor="conversation-ai-limit">
            Limite de análises por mês
          </label>
          <p className="text-xs text-ink-2">Quando passa disso, as conversas voltam a usar as regras até o mês seguinte. Use 0 para não limitar. A análise só roda de novo quando a conversa muda.</p>
          <Input id="conversation-ai-limit" type="number" min={0} max={1000000} value={limit} onChange={(e) => setLimit(e.target.value)} disabled={lock} className="max-w-40" />
        </div>
        {summary && (
          <div className="space-y-3 py-3">
            <h3 className="text-sm font-semibold">Últimos 14 dias</h3>
            <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
              {[
                ['Conversas analisadas', nf.format(summary.analyzed)],
                ['Concordância com as regras', agreement === null ? '—' : `${agreement}%`],
                ['Divergências', nf.format(summary.diverged)],
                ['IA em dúvida (valeu a regra)', nf.format(summary.uncertain)],
              ].map(([label, value]) => (
                <div key={label} className="rounded-lg border border-line px-3 py-2">
                  <dt className="text-xs text-muted">{label}</dt>
                  <dd className="text-lg font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
            <p className="text-xs text-muted">
              Neste mês: {nf.format(summary.month_calls)} chamadas à IA, {nf.format(summary.month_input_tokens)} tokens de entrada e {nf.format(summary.month_output_tokens)} de saída.
              {summary.errors > 0 && ` ${nf.format(summary.errors)} conversa(s) com erro na última análise (valeu a regra).`}
            </p>
            {divergences.length > 0 && (
              <div>
                <h3 className="text-sm font-semibold">Onde a IA e as regras discordaram</h3>
                <p className="mb-2 text-xs text-muted">Confira quem estava certo antes de confiar na IA. A IA vale no lugar da regra nestes grupos.</p>
                <ul className="divide-y divide-line rounded-lg border border-line">
                  {divergences.map((d) => (
                    <li key={`${d.group_id}-${d.analyzed_at}`} className="px-3 py-2 text-sm">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <Link href={`/groups/${d.group_id}`} className="font-medium hover:underline">
                          {d.group_name ?? 'grupo'}
                        </Link>
                        <span className="text-xs text-muted">
                          regras: <b>{STATUS[d.rules_status] ?? d.rules_status}</b> · IA: <b>{STATUS[d.ai_status] ?? d.ai_status}</b>
                          {d.confidence ? ` (confiança ${d.confidence})` : ''} · {formatDateTime(d.analyzed_at, timeZone)}
                        </span>
                      </div>
                      {(d.summary || d.reason) && (
                        <p className="text-xs text-ink-2">
                          {d.summary}
                          {d.summary && d.reason ? ' — ' : ''}
                          {d.reason}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        <div className="flex justify-end pt-3">
          <Button
            type="button"
            disabled={lock}
            onClick={() =>
              start(async () => {
                const res = await saveConversationAiSettings({ enabled, monthlyLimit: Number(limit) });
                if (!res.ok) return void toast.error(res.error);
                toast.success(enabled ? 'Salvo. A IA analisa os grupos nos próximos minutos.' : 'Salvo. Vale a pendência por regras.');
              })
            }
          >
            <Save className="h-4 w-4" /> Salvar
          </Button>
        </div>
      </div>
    </Card>
  );
}
