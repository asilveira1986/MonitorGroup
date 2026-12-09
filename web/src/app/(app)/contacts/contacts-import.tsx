'use client';

import { CheckCircle2, ChevronDown, FileSpreadsheet, Loader2, TriangleAlert, Upload, X, XCircle } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button, Card, Select } from '@/components/ui';
import { chunks, IMPORT_CHUNK, IMPORT_TEMPLATE, parseCsv, sheetToRows, type ImportRow } from '@/lib/contact-import';
import { cn } from '@/lib/format';
import { createClient } from '@/lib/supabase/client';
import { finishContactImport, importContactsChunk, startContactImport, type ImportCounts } from './actions';

export type WaNumber = { id: string; name: string; phone: string | null };
export const numberLabel = (n: WaNumber) => (n.phone ? `${n.name} · +${n.phone}` : n.name);

type ImportRecord = {
  id: string;
  instance_id: string | null;
  file_name: string | null;
  status: 'processing' | 'done' | 'failed';
  total: number;
  processed: number;
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  errors: { line: number; reason: string }[];
  error: string | null;
  created_at: string;
};
const STALE_MS = 30 * 60 * 1000;

/** Importação interrompida: ficou "em andamento" e parou de andar (a aba foi fechada no meio). */
const stalled = (i: ImportRecord) => i.status === 'processing' && Date.now() - new Date(i.created_at).getTime() > STALE_MS;

function StatusBadge({ i }: { i: ImportRecord }) {
  if (stalled(i)) return <span className="rounded-full bg-warning/20 px-2 py-0.5 text-[10px] font-semibold text-warning-ink">Interrompida</span>;
  if (i.status === 'processing') return <span className="inline-flex items-center gap-1 rounded-full bg-brand-soft px-2 py-0.5 text-[10px] font-semibold text-brand-text"><Loader2 className="h-3 w-3 animate-spin" /> Em andamento</span>;
  if (i.status === 'failed') return <span className="rounded-full bg-critical/15 px-2 py-0.5 text-[10px] font-semibold text-critical-ink">Falhou</span>;
  return <span className="rounded-full bg-good/15 px-2 py-0.5 text-[10px] font-semibold text-good-ink">Concluída</span>;
}

/** Janela de importação: escolhe o número, lê a planilha, manda em lotes e mostra o andamento ao vivo. */
function ImportDialog({ numbers, onClose, onDone }: { numbers: WaNumber[]; onClose: () => void; onDone: () => void }) {
  const [instance, setInstance] = useState(numbers.length === 1 ? numbers[0].id : '');
  const [file, setFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<{ rows: ImportRow[]; ignored: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [counts, setCounts] = useState<ImportCounts | null>(null);
  const [finished, setFinished] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !running && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose, running]);

  const pick = async (f: File | null) => {
    setFile(f);
    setParsed(null);
    setError(null);
    setCounts(null);
    setFinished(false);
    if (!f) return;
    try {
      let table: unknown[][];
      if (/\.xlsx$/i.test(f.name)) {
        const { readSheet } = await import('read-excel-file/browser');
        table = (await readSheet(f)) as unknown[][];
      } else if (/\.(csv|txt|tsv)$/i.test(f.name)) {
        table = parseCsv(await f.text());
      } else {
        return void setError('Use um arquivo .xlsx (Excel) ou .csv.');
      }
      const r = sheetToRows(table);
      if (r.error) return void setError(r.error);
      setParsed({ rows: r.rows, ignored: r.ignored });
    } catch {
      setError('Não consegui ler a planilha. Confira se o arquivo não está protegido por senha ou corrompido.');
    }
  };

  const run = async () => {
    if (!file || !parsed) return;
    setRunning(true);
    setCounts({ processed: 0, created: 0, updated: 0, unchanged: 0, skipped: 0 });
    const started = await startContactImport(file.name, instance || null, parsed.rows.length);
    if (!started.ok || !started.data) {
      setRunning(false);
      return void toast.error(started.ok ? 'Não foi possível iniciar a importação.' : started.error);
    }
    const id = started.data.id;
    try {
      for (const part of chunks(parsed.rows, IMPORT_CHUNK)) {
        // o lote é seguro de repetir (quem já foi completado não muda): tenta de novo se o banco demorar ou a rede falhar
        let res = await importContactsChunk(id, part).catch(() => null);
        for (let attempt = 0; attempt < 2 && !res?.ok; attempt++) {
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          res = await importContactsChunk(id, part).catch(() => null);
        }
        if (!res || !res.ok || !res.data) throw new Error(res && !res.ok ? res.error : 'Falha ao importar.');
        setCounts(res.data);
      }
      await finishContactImport(id, false);
      setFinished(true);
      toast.success('Importação concluída');
    } catch (e) {
      await finishContactImport(id, true, e instanceof Error ? e.message : 'Falha ao importar');
      toast.error(e instanceof Error ? e.message : 'A importação falhou');
      setFinished(true);
    } finally {
      setRunning(false);
      onDone();
    }
  };

  const total = parsed?.rows.length ?? 0;
  const pct = total && counts ? Math.min(100, Math.round((counts.processed / total) * 100)) : 0;
  const download = () => {
    const url = URL.createObjectURL(new Blob([IMPORT_TEMPLATE], { type: 'text/csv;charset=utf-8' }));
    Object.assign(document.createElement('a'), { href: url, download: 'modelo-contatos.csv' }).click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label="Importar contatos">
      <div className="absolute inset-0 bg-black/40" onClick={() => !running && onClose()} />
      <div className="relative flex max-h-[90vh] w-full max-w-lg flex-col overflow-y-auto rounded-t-2xl bg-surface p-5 shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Importar contatos</h2>
            <p className="mt-1 text-xs text-ink-2">
              Planilha .xlsx ou .csv com as colunas <b>Nome, Telefone, E-mail, Empresa, Observações e Etiquetas</b> (as que tiver). Quem já existe só recebe o
              que faltava; quem não existe é incluído completo.
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={running} aria-label="Fechar" className="rounded-lg p-1 text-muted hover:text-ink disabled:opacity-40">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4 space-y-3">
          <label className="block text-xs font-medium text-ink-2">
            De qual número conectado é esta lista?
            <Select value={instance} onChange={(e) => setInstance(e.target.value)} disabled={running} className="mt-1 w-full">
              <option value="">Sem número definido</option>
              {numbers.map((n) => (
                <option key={n.id} value={n.id}>
                  {numberLabel(n)}
                </option>
              ))}
            </Select>
          </label>

          <div>
            <input ref={input} type="file" accept=".xlsx,.csv,.txt,.tsv" className="hidden" onChange={(e) => void pick(e.target.files?.[0] ?? null)} />
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="secondary" disabled={running} onClick={() => input.current?.click()}>
                <FileSpreadsheet className="h-4 w-4" /> {file ? 'Trocar planilha' : 'Escolher planilha'}
              </Button>
              <button type="button" onClick={download} className="text-xs font-medium text-ink-2 underline-offset-2 hover:text-ink hover:underline">
                Baixar modelo
              </button>
            </div>
            {file && <p className="mt-1.5 truncate text-xs text-ink-2">{file.name}</p>}
            {error && (
              <p className="mt-2 flex items-start gap-1.5 rounded-xl bg-critical/10 px-3 py-2 text-xs text-critical-ink">
                <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {error}
              </p>
            )}
            {parsed && !counts && (
              <p className="mt-2 rounded-xl bg-surface-2 px-3 py-2 text-xs text-ink-2">
                <b className="text-ink">{total}</b> contato(s) encontrados{parsed.ignored ? ` (${parsed.ignored} linha(s) vazia(s) ignorada(s))` : ''}.
              </p>
            )}
          </div>

          {counts && (
            <div className="space-y-2 rounded-xl border border-line p-3" aria-live="polite">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  {finished ? <CheckCircle2 className="h-4 w-4 text-good-ink" /> : <Loader2 className="h-4 w-4 animate-spin" />}
                  {finished ? 'Importação concluída' : 'Importando…'}
                </span>
                <span className="tabular text-muted">
                  {counts.processed} de {total} ({pct}%)
                </span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-surface-2">
                <div className="h-full rounded-full bg-brand transition-all" style={{ width: `${pct}%` }} />
              </div>
              <dl className="grid grid-cols-4 gap-2 text-center text-xs">
                {[
                  ['Novos', counts.created],
                  ['Atualizados', counts.updated],
                  ['Sem mudança', counts.unchanged],
                  ['Ignorados', counts.skipped],
                ].map(([label, n]) => (
                  <div key={label as string} className="rounded-lg bg-surface-2 px-1 py-1.5">
                    <dd className="tabular text-sm font-semibold">{n}</dd>
                    <dt className="text-[10px] text-muted">{label}</dt>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={running}>
            {finished ? 'Fechar' : 'Cancelar'}
          </Button>
          {!finished && (
            <Button type="button" onClick={() => void run()} disabled={running || !parsed || !total}>
              {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} {running ? 'Importando…' : `Importar ${total || ''} contato(s)`}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

/** Botão "Importar planilha" e o histórico das importações (status, totais e linhas com erro). */
export function ContactsImport({ numbers, onImported }: { numbers: WaNumber[]; onImported: () => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState<ImportRecord[] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(() => {
    void createClient()
      .from('contact_imports')
      .select('id, instance_id, file_name, status, total, processed, created, updated, unchanged, skipped, errors, error, created_at')
      .order('created_at', { ascending: false })
      .limit(10)
      .then(({ data, error }) => setHistory(error ? [] : ((data ?? []) as ImportRecord[])));
  }, []);
  useEffect(load, [load]);
  // enquanto há importação em andamento (de outra aba ou pessoa), atualiza sozinho
  const running = (history ?? []).some((i) => i.status === 'processing' && !stalled(i));
  useEffect(() => {
    if (!running) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [running, load]);

  const done = () => {
    load();
    onImported();
    router.refresh();
  };
  const numberOf = (id: string | null) => {
    const n = numbers.find((x) => x.id === id);
    return n ? numberLabel(n) : 'Sem número definido';
  };
  const last = history?.[0];

  return (
    <>
      <Card className="mb-3 p-0">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 text-sm font-medium">
              <FileSpreadsheet className="h-4 w-4 text-ink-2" /> Importar lista de contatos
              {last && <StatusBadge i={last} />}
            </p>
            <p className="text-xs text-muted">
              {last
                ? `Última: ${last.file_name ?? 'planilha'} · ${last.processed} de ${last.total} · ${last.created} novo(s), ${last.updated} atualizado(s)`
                : 'Suba uma planilha: quem já existe é completado, quem não existe é incluído.'}
            </p>
          </div>
          {(history?.length ?? 0) > 0 && (
            <button type="button" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded} className="inline-flex items-center gap-1 text-xs font-medium text-ink-2 hover:text-ink">
              Histórico <ChevronDown className={cn('h-4 w-4 transition', expanded && 'rotate-180')} />
            </button>
          )}
          <Button type="button" onClick={() => setOpen(true)}>
            <Upload className="h-4 w-4" /> Importar planilha
          </Button>
        </div>
        {expanded && history && (
          <ul className="divide-y divide-line border-t border-line">
            {history.map((i) => (
              <li key={i.id} className="px-4 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0 flex-1 truncate font-medium">{i.file_name ?? 'planilha'}</span>
                  <StatusBadge i={i} />
                  <span className="text-muted">{new Date(i.created_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</span>
                </div>
                <p className="mt-0.5 text-muted">
                  {numberOf(i.instance_id)} · {i.processed} de {i.total} · {i.created} novo(s) · {i.updated} atualizado(s) · {i.unchanged} sem mudança · {i.skipped} ignorado(s)
                </p>
                {i.error && <p className="mt-0.5 text-critical-ink">{i.error}</p>}
                {i.errors?.length > 0 && (
                  <>
                    <button type="button" onClick={() => setOpenId(openId === i.id ? null : i.id)} className="mt-1 inline-flex items-center gap-1 font-medium text-warning-ink">
                      <TriangleAlert className="h-3.5 w-3.5" /> {i.errors.length} linha(s) com problema
                    </button>
                    {openId === i.id && (
                      <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto rounded-lg bg-surface-2 p-2">
                        {i.errors.map((e, n) => (
                          <li key={n}>
                            Linha {e.line}: {e.reason}
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {open && <ImportDialog numbers={numbers} onClose={() => setOpen(false)} onDone={done} />}
    </>
  );
}
