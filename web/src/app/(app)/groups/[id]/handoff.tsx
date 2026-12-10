'use client';

import { CornerUpRight, Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button, Select, Textarea } from '@/components/ui';
import { formatDateTime } from '@/lib/format';
import { createGroupHandoff, resolveGroupHandoff } from '../handoff-actions';

export type OpenHandoff = { id: string; to_sector_id: string; requested_by_name: string | null; note: string; created_at: string };

/**
 * Encaminhar a conversa para outro setor (0236): quem está no Cível, por exemplo, passa o assunto trabalhista para o
 * Trabalhista com um recado. O setor de destino recebe aviso, vê o grupo e responde por ele; o encaminhamento fecha
 * quando ele conclui ou responde o cliente. Mostra também os encaminhamentos abertos deste grupo.
 */
export function HandoffPanel({
  groupId,
  sectors,
  groupSectorId,
  handoffs,
  canCreate,
  timeZone,
}: {
  groupId: string;
  sectors: { id: string; name: string }[];
  groupSectorId: string | null;
  handoffs: OpenHandoff[];
  canCreate: boolean;
  timeZone?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [sector, setSector] = useState('');
  const [note, setNote] = useState('');
  const [busy, start] = useTransition();
  const sectorName = (id: string) => sectors.find((s) => s.id === id)?.name ?? 'Setor';
  const options = sectors.filter((s) => s.id !== groupSectorId);

  const send = () =>
    start(async () => {
      const res = await createGroupHandoff(groupId, sector, note);
      if (!res.ok) return void toast.error(res.error);
      toast.success(`Encaminhado para ${sectorName(sector)}`);
      setOpen(false);
      setSector('');
      setNote('');
      router.refresh();
    });

  const done = (id: string) =>
    start(async () => {
      const res = await resolveGroupHandoff(id);
      if (!res.ok) return void toast.error(res.error);
      toast.success('Encaminhamento concluído');
      router.refresh();
    });

  if (!handoffs.length && !canCreate) return null;
  return (
    <div className="space-y-2 border-b border-line px-4 py-2 text-[13px]">
      {handoffs.map((h) => (
        <div key={h.id} className="flex flex-wrap items-start gap-2 rounded-xl bg-brand-soft px-3 py-2">
          <CornerUpRight className="mt-0.5 size-4 shrink-0 text-brand-text" />
          <div className="min-w-0 flex-1">
            <p className="font-medium">
              Encaminhado para {sectorName(h.to_sector_id)}
              <span className="font-normal text-muted">
                {' '}
                · {h.requested_by_name ?? 'alguém'} · {formatDateTime(h.created_at, timeZone)}
              </span>
            </p>
            <p className="whitespace-pre-wrap break-words text-muted">{h.note}</p>
          </div>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => done(h.id)}>
            Concluir
          </Button>
        </div>
      ))}
      {canCreate && options.length > 0 &&
        (open ? (
          <div className="space-y-2 rounded-xl border border-line p-3">
            <Select value={sector} onChange={(e) => setSector(e.target.value)} aria-label="Setor de destino">
              <option value="">Encaminhar para qual setor?</option>
              {options.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
            <Textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={1000}
              rows={3}
              placeholder="Recado para o setor (o que o cliente precisa, o que já foi falado)"
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
                Cancelar
              </Button>
              <Button type="button" disabled={busy || !sector || !note.trim()} onClick={send}>
                {busy && <Loader2 className="size-4 animate-spin" />} Encaminhar
              </Button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1.5 text-[12px] font-medium text-brand-text hover:underline">
            <CornerUpRight className="size-3.5" /> Encaminhar para outro setor
          </button>
        ))}
    </div>
  );
}
