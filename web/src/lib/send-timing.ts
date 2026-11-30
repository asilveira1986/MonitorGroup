/** Medição do atraso no envio de mensagens privadas (0203): nomes das etapas e o diagnóstico em palavras. */
export type SendTimingRow = { stage: string; n: number; avg_ms: number; p50_ms: number; p95_ms: number; max_ms: number };

export const STAGE_LABEL: Record<string, { name: string; hint: string }> = {
  servidor: { name: 'Clique até o servidor responder', hint: 'Navegador → Vercel → Supabase e de volta. Sobe se as regiões estão distantes.' },
  fila: { name: 'Espera na fila do worker', hint: 'Do envio gravado até o worker (Railway) pegar. Sobe se o worker está lento, reiniciando ou longe do banco.' },
  whatsapp: { name: 'Envio ao WhatsApp', hint: 'Do worker pegar até o WhatsApp aceitar a mensagem. Depende do WhatsApp e da conexão do número.' },
  total: { name: 'Clique até aparecer enviada', hint: 'O que a equipe sente: do clique até a mensagem chegar na tela com o tique.' },
};

/** Etapa mais lenta (pelo percentil 95) entre as três de caminho; o total fica de fora. */
export function slowestStage(rows: SendTimingRow[]): SendTimingRow | null {
  const parts = rows.filter((r) => r.stage !== 'total' && r.n > 0);
  if (!parts.length) return null;
  return parts.reduce((a, b) => (b.p95_ms > a.p95_ms ? b : a));
}

/** Frase de diagnóstico: onde está o tempo e se vale mexer. */
export function timingVerdict(rows: SendTimingRow[]): string {
  const total = rows.find((r) => r.stage === 'total');
  if (!total || total.n < 5) return 'Ainda há poucas mensagens medidas. Envie mensagens de texto pelo painel e volte aqui.';
  const slow = slowestStage(rows);
  if (total.p95_ms <= 1500) return `Está bom: 95% das mensagens aparecem enviadas em até ${(total.p95_ms / 1000).toFixed(1)} s.`;
  if (!slow) return `95% das mensagens levam até ${(total.p95_ms / 1000).toFixed(1)} s para aparecer enviadas.`;
  const name = STAGE_LABEL[slow.stage]?.name.toLowerCase() ?? slow.stage;
  return `95% das mensagens levam até ${(total.p95_ms / 1000).toFixed(1)} s. A etapa mais lenta é "${name}" (até ${(slow.p95_ms / 1000).toFixed(1)} s).`;
}
