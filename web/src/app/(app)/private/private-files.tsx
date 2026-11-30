'use client';

import { ChevronDown, Download, FileText, Film, FolderOpen, Loader2, Mic, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { EmptyState } from '@/components/ui';
import { cn, formatDateTime } from '@/lib/format';
import { createClient } from '@/lib/supabase/client';
import { Lightbox } from '../groups/[id]/message-media';

type FileRow = {
  id: string;
  message_type: string;
  body: string | null;
  media_size: number | null;
  sent_at: string;
  sender_name: string | null;
  from_me: boolean;
};

const PAGE = 48;
const KINDS = [
  { key: 'all', label: 'Todos', types: ['image', 'video', 'document', 'audio', 'sticker'] },
  { key: 'image', label: 'Imagens', types: ['image', 'sticker'] },
  { key: 'video', label: 'Vídeos', types: ['video'] },
  { key: 'document', label: 'Documentos', types: ['document'] },
  { key: 'audio', label: 'Áudios', types: ['audio'] },
] as const;
const DIRECTIONS = [
  { key: 'all', label: 'Enviados e recebidos' },
  { key: 'in', label: 'Recebidos' },
  { key: 'out', label: 'Enviados' },
] as const;

const size = (b: number | null) =>
  b == null ? '' : b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;

/**
 * Arquivos da conversa privada, enviados e recebidos: imagens, vídeos, documentos e áudios guardados, para ver sem rolar a
 * conversa (como "Arquivos do grupo" no painel de grupos). Só carrega quando o painel está aberto.
 */
export function PrivateFiles({ chatId, timeZone, contactName }: { chatId: string; timeZone?: string; contactName: string }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<(typeof KINDS)[number]['key']>('all');
  const [direction, setDirection] = useState<(typeof DIRECTIONS)[number]['key']>('all');
  const [rows, setRows] = useState<FileRow[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState<FileRow | null>(null);
  const loading = busy;

  // uma página de arquivos (sem mexer no estado); `after` = a hora do último já mostrado
  const fetchPage = (which: (typeof KINDS)[number]['key'], dir: (typeof DIRECTIONS)[number]['key'], after: string | null) => {
    const types = KINDS.find((k) => k.key === which)!.types as readonly string[];
    let q = createClient()
      .from('private_messages')
      .select('id, message_type, body, media_size, sent_at, sender_name, from_me')
      .eq('chat_id', chatId)
      .not('media_path', 'is', null)
      .is('deleted_at', null)
      .in('message_type', [...types])
      .order('sent_at', { ascending: false })
      .limit(PAGE);
    if (dir === 'in') q = q.eq('from_me', false);
    if (dir === 'out') q = q.eq('from_me', true);
    if (after) q = q.lt('sent_at', after);
    return Promise.resolve(q).then(({ data }) => (data ?? []) as FileRow[]);
  };

  // chamado pelos botões (escolher o tipo, enviados/recebidos, atualizar, carregar mais)
  const load = async (reset: boolean, which = kind, dir = direction) => {
    setBusy(true);
    const page = await fetchPage(which, dir, reset ? null : (rows?.[rows.length - 1]?.sent_at ?? null));
    setRows((prev) => (reset ? page : [...(prev ?? []), ...page]));
    setMore(page.length === PAGE);
    setBusy(false);
  };

  const list = rows ?? [];
  const visual = list.filter((r) => r.message_type === 'image' || r.message_type === 'sticker' || r.message_type === 'video');
  const others = list.filter((r) => !visual.includes(r));
  const who = (r: FileRow) => (r.from_me ? `Enviado${r.sender_name ? ` por ${r.sender_name}` : ''}` : `Recebido de ${contactName}`);
  const chip = (on: boolean) => cn('rounded-full border px-3 py-1 text-xs font-medium', on ? 'border-ink bg-ink text-bg' : 'border-line text-ink-2 hover:text-ink');

  return (
    <div className="shrink-0 border-b border-line bg-surface">
      {/* fechado é só esta linha (como "Arquivos do grupo" no painel de grupos); aberto, carrega e mostra a lista */}
      <button
        type="button"
        onClick={() => {
          if (!open) void load(true);
          setOpen(!open);
        }}
        className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left"
        aria-expanded={open}
      >
        <span className="flex items-center gap-2">
          <FolderOpen className="h-4 w-4 shrink-0 text-muted" />
          <span>
            <span className="block text-sm font-semibold leading-tight">Arquivos da conversa</span>
            <span className="block text-xs text-ink-2">Imagens, vídeos, documentos e áudios, enviados e recebidos</span>
          </span>
        </span>
        <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted transition', open && 'rotate-180')} />
      </button>

      {open && (
        <div className="border-t border-line px-3 pb-3 pt-3 sm:px-4" style={{ maxHeight: '45vh', overflowY: 'auto' }}>
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Tipo de arquivo">
              {KINDS.map((k) => (
                <button key={k.key} type="button" aria-pressed={kind === k.key} className={chip(kind === k.key)} onClick={() => (setKind(k.key), void load(true, k.key, direction))}>
                  {k.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void load(true)}
              className="ml-auto inline-flex h-7 items-center gap-1 rounded-lg border border-line px-2 text-xs text-ink-2 hover:bg-surface-2 hover:text-ink"
              title="Atualizar a lista"
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} aria-hidden /> <span className="hidden sm:inline">Atualizar</span>
            </button>
          </div>
          <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Enviados ou recebidos">
            {DIRECTIONS.map((d) => (
              <button key={d.key} type="button" aria-pressed={direction === d.key} className={chip(direction === d.key)} onClick={() => (setDirection(d.key), void load(true, kind, d.key))}>
                {d.label}
              </button>
            ))}
          </div>

          {list.length === 0 && !loading && rows !== null ? (
            <EmptyState
              icon={<FolderOpen />}
              title="Nenhum arquivo guardado"
              description="Os arquivos enviados e recebidos nesta conversa aparecem aqui (os anteriores à função ficam só com a indicação do tipo na conversa)."
            />
          ) : (
            <>
              {visual.length > 0 && (
                <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-6">
                  {visual.map((r) => (
                    <li key={r.id} className="group relative aspect-square overflow-hidden rounded-xl bg-surface-2">
                      {r.message_type === 'video' ? (
                        <a href={`/private-media/${r.id}`} target="_blank" rel="noreferrer" className="flex h-full w-full items-center justify-center">
                          <video src={`/private-media/${r.id}`} preload="metadata" muted className="h-full w-full object-cover" />
                          <Film className="absolute h-7 w-7 text-white drop-shadow" />
                        </a>
                      ) : (
                        <button type="button" onClick={() => setZoom(r)} className="h-full w-full" title="Ampliar">
                          {/* eslint-disable-next-line @next/next/no-img-element -- arquivo privado por link temporário */}
                          <img src={`/private-media/${r.id}`} alt={r.body ?? 'Imagem'} loading="lazy" className="h-full w-full object-cover" />
                        </button>
                      )}
                      <span className={cn('pointer-events-none absolute left-1 top-1 rounded-full px-1.5 py-0.5 text-[9px] font-semibold text-white', r.from_me ? 'bg-brand/90' : 'bg-black/60')}>
                        {r.from_me ? 'Enviado' : 'Recebido'}
                      </span>
                      <span className="pointer-events-none absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/70 to-transparent px-1.5 pb-1 pt-4 text-[9px] text-white">
                        {formatDateTime(r.sent_at, timeZone)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {others.length > 0 && (
                <ul className={cn('divide-y divide-line rounded-xl border border-line', visual.length > 0 && 'mt-3')}>
                  {others.map((r) => (
                    <li key={r.id} className="flex items-center gap-3 px-3 py-2">
                      {r.message_type === 'audio' ? <Mic className="h-5 w-5 shrink-0 text-muted" /> : <FileText className="h-5 w-5 shrink-0 text-muted" />}
                      <div className="min-w-0 flex-1">
                        {r.message_type === 'audio' ? (
                          <audio controls preload="none" src={`/private-media/${r.id}`} className="h-9 w-full max-w-xs" />
                        ) : (
                          <a href={`/private-media/${r.id}`} target="_blank" rel="noreferrer" className="block truncate text-sm font-medium hover:underline">
                            {r.body || 'Documento'}
                          </a>
                        )}
                        <p className="truncate text-[9px] text-muted">
                          {who(r)} · {formatDateTime(r.sent_at, timeZone)}
                          {r.media_size ? ` · ${size(r.media_size)}` : ''}
                        </p>
                      </div>
                      <a href={`/private-media/${r.id}?download=1`} className="rounded-lg p-1.5 text-muted hover:bg-surface-2 hover:text-ink" aria-label="Baixar" title="Baixar">
                        <Download className="h-4 w-4" />
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-3 flex justify-center">
                {loading ? (
                  <Loader2 className="h-5 w-5 animate-spin text-muted" />
                ) : (
                  more && (
                    <button type="button" onClick={() => void load(false)} className="rounded-full bg-surface-2 px-3 py-1.5 text-xs text-ink-2 hover:text-ink">
                      Carregar mais
                    </button>
                  )
                )}
              </div>
            </>
          )}
        </div>
      )}
      {zoom && <Lightbox src={`/private-media/${zoom.id}`} alt={zoom.body ?? 'Imagem'} onClose={() => setZoom(null)} />}
    </div>
  );
}
