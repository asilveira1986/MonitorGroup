'use client';

import { ClipboardCheck, FileText, X } from 'lucide-react';
import { useEffect, useState, useTransition } from 'react';
import { toast } from 'sonner';
import { confirmDocumentDemand, dismissDocumentDemand } from '@/app/(app)/demands/actions';
import { Button, Textarea } from '@/components/ui';
import { DOCUMENT_KIND_LABEL } from '@/lib/document-ai';
import type { DocumentAiResult } from '@/lib/types';

const brDate = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : iso);

/** "2026-12-20T18:00:00-03:00" → "20/12/2026 às 18:00" (horário de Brasília, como está gravado) */
const brDateTime = (iso: string) => `${brDate(iso)}${/T\d{2}:\d{2}/.test(iso) ? ` às ${iso.slice(11, 16)}` : ''}`;

/**
 * Pergunta se a equipe quer abrir a demanda de um documento recebido (0238). Mostra o que é o documento, o prazo e a
 * ação; a descrição pode ser ajustada antes de confirmar.
 */
export function DocumentDemandDialog({ messageId, result: a, onClose }: { messageId: string; result: DocumentAiResult; onClose: () => void }) {
  const proposal = a.demand_proposal;
  const [description, setDescription] = useState(proposal?.description ?? '');
  const [pending, start] = useTransition();

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  if (!proposal) return null;
  const kind = DOCUMENT_KIND_LABEL[a.tipo] ?? 'Documento';
  const deadline = proposal.promised_at ? brDateTime(proposal.promised_at) : null;

  const confirm = () =>
    start(async () => {
      const r = await confirmDocumentDemand({ messageId, description });
      if (r.ok) {
        toast.success('Demanda criada');
        onClose();
      } else toast.error(r.error);
    });
  const dismiss = () =>
    start(async () => {
      const r = await dismissDocumentDemand(messageId);
      if (r.ok) onClose();
      else toast.error(r.error);
    });

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label="Criar demanda do documento?">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative flex max-h-[88dvh] w-full max-w-lg flex-col rounded-t-2xl bg-surface text-ink shadow-2xl sm:rounded-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <ClipboardCheck className="h-4 w-4" aria-hidden /> Criar demanda deste documento?
          </h2>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-ink-2 hover:bg-surface-2" aria-label="Fechar">
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="space-y-3 overflow-y-auto px-4 py-3 text-sm">
          <section>
            <h3 className="mb-0.5 flex items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted">
              <FileText className="h-3.5 w-3.5" aria-hidden /> O que é o documento
            </h3>
            <p className="font-medium">
              {kind}
              {a.titulo ? ` - ${a.titulo}` : ''}
            </p>
            {a.juridico?.processo && <p className="text-ink-2">Processo {a.juridico.processo}{a.juridico.orgao ? ` · ${a.juridico.orgao}` : ''}</p>}
            {a.resumo && <p className="mt-1 text-ink-2">{a.resumo}</p>}
          </section>
          <section>
            <h3 className="mb-0.5 text-xs font-semibold uppercase tracking-wide text-muted">Prazo</h3>
            {deadline ? (
              <p>
                <b>{deadline}</b>
                {proposal.deadline_text ? <span className="text-ink-2"> ({proposal.deadline_text})</span> : null}
              </p>
            ) : (
              <p className="text-ink-2">O documento não informa prazo.</p>
            )}
          </section>
          <section>
            <h3 className="mb-0.5 text-xs font-semibold uppercase tracking-wide text-muted">Ação</h3>
            <p>{a.acao || 'Sem ação identificada'}</p>
          </section>
          <section>
            <label htmlFor="doc-demand-desc" className="mb-0.5 block text-xs font-semibold uppercase tracking-wide text-muted">
              Descrição da demanda
            </label>
            <Textarea id="doc-demand-desc" rows={4} value={description} maxLength={1000} onChange={(e) => setDescription(e.target.value)} />
          </section>
          {a.confianca !== 'alta' && a.model !== 'regras' && <p className="text-xs text-muted">A leitura teve alguma dúvida: confira o documento antes de confirmar.</p>}
        </div>
        <div className="flex justify-end gap-2 border-t border-line px-4 py-3">
          <Button variant="secondary" onClick={dismiss} disabled={pending}>
            Não criar
          </Button>
          <Button onClick={confirm} disabled={pending || !description.trim()}>
            Criar demanda
          </Button>
        </div>
      </div>
    </div>
  );
}
