'use client';

import { CornerUpRight, Loader2, Search, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button, Select, Textarea } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { CHAT_SEARCH_EVENT, HEADER_BTN } from '@/lib/header-button';
import { createGroupHandoff, resolveGroupHandoff } from '../handoff-actions';

export type OpenHandoff = { id: string; to_sector_id: string; requested_by_name: string | null; note: string; created_at: string };

/**
 * Encaminhar a conversa para outro setor (0236). Botão no canto do cabeçalho da conversa; abre uma janela com o setor de
 * destino e o recado. O setor de destino recebe aviso, vê o grupo e responde por ele; fecha quando ele conclui ou responde.
 */
export function HandoffButton({ groupId, sectors, groupSectorId }: { groupId: string; sectors: { id: string; name: string }[]; groupSectorId: string | null }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [sector, setSector] = useState('');
  const [note, setNote] = useState('');
  const [busy, start] = useTransition();
  const options = sectors.filter((s) => s.id !== groupSectorId);
  if (!options.length) return null;

  const close = () => setOpen(false);
  const send = () =>
    start(async () => {
      const res = await createGroupHandoff(groupId, sector, note);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Encaminhado para ${options.find((s) => s.id === sector)?.name ?? 'o setor'}`);
      close();
      setSector('');
      setNote('');
      router.refresh();
    });

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Encaminhar a conversa para outro setor"
        className={HEADER_BTN}
      >
        <CornerUpRight className="h-3.5 w-3.5" /> Encaminhar
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label="Encaminhar para outro setor">
          <div className="absolute inset-0 bg-black/40" onClick={close} />
          <div className="relative flex w-full max-w-md flex-col rounded-t-2xl bg-surface shadow-2xl sm:rounded-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-line p-4">
              <div>
                <h2 className="text-base font-semibold">Encaminhar para outro setor</h2>
                <p className="text-xs text-ink-2">O setor é avisado, passa a ver o grupo e pode responder o cliente por ele. A pendência fica com o setor de destino.</p>
              </div>
              <button type="button" onClick={close} className="rounded-lg p-1 text-muted hover:text-ink" aria-label="Fechar">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="space-y-3 p-4">
              <Select value={sector} onChange={(e) => setSector(e.target.value)} aria-label="Setor de destino">
                <option value="">Qual setor?</option>
                {options.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={4} placeholder="Recado para o setor (o que o cliente precisa, o que já foi falado)" />
            </div>
            <div className="flex justify-end gap-2 border-t border-line p-4">
              <Button type="button" variant="ghost" disabled={busy} onClick={close}>
                Cancelar
              </Button>
              <Button type="button" disabled={busy || !sector || !note.trim()} onClick={send}>
                {busy && <Loader2 className="size-4 animate-spin" />} Encaminhar
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** Pesquisar na conversa: fica no cabeçalho, ao lado dos outros botões; a conversa escuta o evento e abre a busca. */
export function ChatSearchButton() {
  return (
    <button type="button" className={HEADER_BTN} title="Pesquisar nesta conversa" aria-label="Pesquisar nesta conversa" onClick={() => window.dispatchEvent(new Event(CHAT_SEARCH_EVENT))}>
      <Search className="h-3.5 w-3.5" /> Pesquisar
    </button>
  );
}

/** Encaminhamentos abertos do grupo: uma linha por encaminhamento (some quando não há nenhum). */
export function HandoffList({ sectors, handoffs, timeZone }: { sectors: { id: string; name: string }[]; handoffs: OpenHandoff[]; timeZone?: string }) {
  const router = useRouter();
  const [busy, start] = useTransition();
  if (!handoffs.length) return null;
  const done = (id: string) =>
    start(async () => {
      const res = await resolveGroupHandoff(id);
      if (!res.ok) return void toast.error(res.error);
      toast.success('Encaminhamento concluído');
      router.refresh();
    });
  return (
    <div className="space-y-1 border-b border-line px-4 py-1.5 text-xs">
      {handoffs.map((h) => (
        <div key={h.id} className="flex items-center gap-2" title={h.note}>
          <CornerUpRight className="size-3.5 shrink-0 text-brand-text" />
          <p className="min-w-0 flex-1 truncate">
            <span className="font-medium">Encaminhado para {sectors.find((s) => s.id === h.to_sector_id)?.name ?? 'setor'}</span>
            <span className="text-muted">
              {' '}
              · {h.requested_by_name ?? 'alguém'} · {formatDateTime(h.created_at, timeZone)} · {h.note}
            </span>
          </p>
          <button type="button" disabled={busy} onClick={() => done(h.id)} className="shrink-0 font-medium text-brand-text hover:underline disabled:opacity-50">
            Concluir
          </button>
        </div>
      ))}
    </div>
  );
}
