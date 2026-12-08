'use client';

import { BellRing, ClipboardList, FileSearch, Save } from 'lucide-react';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button, Card, CardHeader, Input } from '@/components/ui';
import { ALERT_UNREADABLE, DOCUMENT_KIND_LABEL, LEGAL_KINDS } from '@/lib/document-ai';
import { cn } from '@/lib/format';
import type { AppSettings } from '@/lib/types';
import { saveDocumentAiSettings } from './actions/replies';
import { Row } from './demand-settings';

export type DocumentAiSummary = {
  kinds: Record<string, number>;
  month_calls: number;
  month_input_tokens: number;
  month_output_tokens: number;
};

const MESSAGE_TYPES = [
  { key: 'document', label: 'Documentos (PDF, texto, CSV)' },
  { key: 'image', label: 'Fotos de documentos' },
];
const ALERT_OPTIONS = [
  ...Object.entries(DOCUMENT_KIND_LABEL)
    .filter(([k]) => k !== 'foto' && k !== 'outro')
    .map(([key, label]) => ({ key, label })),
  { key: ALERT_UNREADABLE, label: 'Arquivo ilegível' },
];
// jurídicos primeiro: é o uso principal da demanda automática
const DEMAND_OPTIONS = [
  ...LEGAL_KINDS.map((key) => ({ key, label: DOCUMENT_KIND_LABEL[key] })),
  ...Object.entries(DOCUMENT_KIND_LABEL)
    .filter(([k]) => !LEGAL_KINDS.includes(k) && k !== 'foto' && k !== 'outro')
    .map(([key, label]) => ({ key, label })),
];
const MODES: { key: 'rules' | 'ai'; label: string; text: string }[] = [
  {
    key: 'rules',
    label: 'Só regras (sem IA)',
    text: 'Sem custo. Lê o texto de PDFs (intimações do PJe, e-SAJ, Eproc, DJE), .txt e .csv e, por OCR, fotos e PDFs escaneados; procura processo, prazo, datas, audiência e a providência.',
  },
  {
    key: 'ai',
    label: 'Inteligência artificial (Claude)',
    text: 'Entende redações fora do padrão, lê fotos e faz resumo. Cada arquivo é uma chamada paga à API; precisa de ANTHROPIC_API_KEY no worker.',
  },
];
const nf = new Intl.NumberFormat('pt-BR');

function Chips({ options, selected, onToggle, disabled }: { options: { key: string; label: string }[]; selected: string[]; onToggle: (k: string) => void; disabled: boolean }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          disabled={disabled}
          aria-pressed={selected.includes(o.key)}
          onClick={() => onToggle(o.key)}
          className={cn(
            'rounded-full border px-3 py-1 text-xs font-medium transition disabled:opacity-50',
            selected.includes(o.key) ? 'border-brand-line bg-brand-soft text-brand-text' : 'border-line text-ink-2 hover:border-brand-line hover:text-ink',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const toggle = (list: string[], key: string) => (list.includes(key) ? list.filter((x) => x !== key) : [...list, key]);

/**
 * Análise de documentos (0226), por regras (padrão, sem IA) ou pelo Claude: lê os documentos que os clientes mandam nos
 * grupos e mostra embaixo do arquivo o tipo, um resumo, os dados principais e a ação pedida. Tipos escolhidos abrem alerta.
 */
export function DocumentAiSettings({ settings, summary, disabled }: { settings: AppSettings; summary: DocumentAiSummary | null; disabled: boolean }) {
  const [enabled, setEnabled] = useState(Boolean(settings.document_ai_enabled));
  const [mode, setMode] = useState<'rules' | 'ai'>(settings.document_ai_mode === 'ai' ? 'ai' : 'rules');
  const [types, setTypes] = useState<string[]>(settings.document_ai_types?.length ? settings.document_ai_types : ['document']);
  const [alertKinds, setAlertKinds] = useState<string[]>(settings.document_ai_alert_kinds ?? []);
  const [demandKinds, setDemandKinds] = useState<string[]>(settings.document_ai_demand_kinds ?? ['intimacao', 'citacao', 'decisao_judicial', 'notificacao']);
  const [limit, setLimit] = useState(String(settings.document_ai_monthly_limit ?? 3000));
  const [pending, start] = useTransition();
  const lock = disabled || pending;
  const kinds = Object.entries(summary?.kinds ?? {}).sort((a, b) => b[1] - a[1]);
  const mediaOff = settings.media_store_enabled === false;

  return (
    <Card>
      <CardHeader
        title="Análise de documentos"
        description="O sistema lê os arquivos que os clientes mandam nos grupos e mostra, embaixo de cada um, o que é (intimação, citação, notificação, comprovante, boleto…), os dados principais e a providência que pede da equipe. Pode abrir alertas e demandas. Desligada por padrão."
      />
      <div className="divide-y divide-line px-4 pb-4 sm:px-5">
        <Row
          icon={FileSearch}
          title="Analisar os arquivos recebidos dos clientes"
          text={
            <>
              Só arquivos de clientes que chegam a partir de agora, em grupos monitorados e <b>guardados no sistema</b> (Configurações › WhatsApp › Imagens e
              arquivos). PDF até 10 MB; Word e Excel ainda não são lidos. O resultado sai junto com o arquivo no prazo de guarda.
              {mode === 'ai' && <> No modo IA, o arquivo vai inteiro para a API (dados pessoais incluídos).</>}
              {mediaOff && <b className="mt-1 block text-warning-ink">A guarda de arquivos está desligada: nada será analisado.</b>}
            </>
          }
          checked={enabled}
          onChange={setEnabled}
          disabled={lock}
        />
        <div className="py-3">
          <p className="text-sm font-medium">Como ler os arquivos</p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {MODES.map((m) => (
              <button
                key={m.key}
                type="button"
                disabled={lock}
                aria-pressed={mode === m.key}
                onClick={() => setMode(m.key)}
                className={cn(
                  'rounded-xl border px-3 py-2 text-left transition disabled:opacity-50',
                  mode === m.key ? 'border-brand-line bg-brand-soft' : 'border-line hover:border-brand-line',
                )}
              >
                <span className={cn('block text-sm font-medium', mode === m.key && 'text-brand-text')}>{m.label}</span>
                <span className="mt-0.5 block text-xs text-ink-2">{m.text}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="py-3">
          <p className="text-sm font-medium">O que analisar</p>
          <p className="mt-0.5 text-xs text-ink-2">
            {mode === 'ai'
              ? 'Fotos são muitas e cada uma conta como uma análise; ligue se os clientes costumam fotografar documentos.'
              : 'Fotos passam pelo OCR (leitura do texto da imagem, inclusive foto de lado); só aparecem na conversa quando são um documento reconhecido. Precisa de "Imagens" marcado em WhatsApp › Conexão e arquivos.'}
          </p>
          <Chips options={MESSAGE_TYPES} selected={types} onToggle={(k) => setTypes((t) => toggle(t, k))} disabled={lock} />
        </div>
        <div className="py-3">
          <p className="inline-flex items-center gap-1.5 text-sm font-medium">
            <BellRing className="h-4 w-4 text-muted" aria-hidden /> Abrir alerta quando chegar
          </p>
          <p className="mt-0.5 text-xs text-ink-2">O alerta aparece no painel, com o grupo, quem enviou e a ação. Leituras incertas (tipo não reconhecido) não abrem alerta.</p>
          <Chips options={ALERT_OPTIONS} selected={alertKinds} onToggle={(k) => setAlertKinds((t) => toggle(t, k))} disabled={lock} />
        </div>
        <div className="py-3">
          <p className="inline-flex items-center gap-1.5 text-sm font-medium">
            <ClipboardList className="h-4 w-4 text-muted" aria-hidden /> Abrir demanda quando chegar
          </p>
          <p className="mt-0.5 text-xs text-ink-2">
            Quando o documento pede uma providência, o sistema abre uma demanda no grupo com a ação (ex.: &quot;Apresentar contestação&quot;) e, nos jurídicos, o
            número do processo e o prazo. O prazo vem da data escrita no documento ou é contado em dias úteis a partir da ciência, sem feriados locais
            nem do tribunal: <b>confira sempre antes de confiar</b>. A demanda aparece com a origem &quot;Documento&quot;.
          </p>
          <Chips options={DEMAND_OPTIONS} selected={demandKinds} onToggle={(k) => setDemandKinds((t) => toggle(t, k))} disabled={lock} />
        </div>
        {mode === 'ai' && (
        <div className="space-y-1 py-3">
          <label className="text-sm font-medium" htmlFor="document-ai-limit">
            Limite de análises por mês
          </label>
          <p className="text-xs text-ink-2">Quando passa disso, os arquivos ficam sem análise até o mês seguinte. Use 0 para não limitar.</p>
          <Input id="document-ai-limit" type="number" min={0} max={1000000} value={limit} onChange={(e) => setLimit(e.target.value)} disabled={lock} className="max-w-40" />
        </div>
        )}
        {summary && (
          <div className="space-y-2 py-3">
            <h3 className="text-sm font-semibold">Últimos 30 dias</h3>
            {kinds.length ? (
              <ul className="flex flex-wrap gap-2 text-xs">
                {kinds.map(([k, n]) => (
                  <li key={k} className="rounded-lg border border-line px-2.5 py-1">
                    {DOCUMENT_KIND_LABEL[k] ?? k}: <b>{nf.format(n)}</b>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted">Nenhum documento analisado ainda.</p>
            )}
            <p className="text-xs text-muted">
              Neste mês: {nf.format(summary.month_calls)} análises, {nf.format(summary.month_input_tokens)} tokens de entrada e {nf.format(summary.month_output_tokens)} de saída.
            </p>
          </div>
        )}
        <div className="flex justify-end pt-3">
          <Button
            type="button"
            disabled={lock}
            onClick={() =>
              start(async () => {
                const res = await saveDocumentAiSettings({ enabled, mode, types, alertKinds, demandKinds, monthlyLimit: Number(limit) });
                if (!res.ok) return void toast.error(res.error);
                toast.success(enabled ? 'Salvo. Os próximos arquivos dos clientes serão analisados.' : 'Salvo. A análise de documentos está desligada.');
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
