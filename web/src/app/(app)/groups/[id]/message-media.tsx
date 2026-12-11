'use client';

import { AlertTriangle, ChevronLeft, ChevronRight, Download, ExternalLink, FileText, Sparkles, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { DocumentDemandDialog } from './document-demand-dialog';
import { AudioPlayer } from '@/components/audio-player';
import { formatSize } from '@/lib/format';
import { getGallery } from '@/lib/image-gallery';
import { DOCUMENT_KIND_LABEL } from '@/lib/document-ai';
import type { DocumentAiResult, Message } from '@/lib/types';

const UNAVAILABLE: Record<string, (m: Message) => string> = {
  too_large: (m) => `Arquivo grande demais para guardar${m.media_size ? ` (${formatSize(m.media_size)})` : ''}. Veja no celular.`,
  failed: () => 'Não foi possível baixar o arquivo do WhatsApp. Veja no celular.',
  expired: () => 'Arquivo apagado pelo prazo de guarda.',
};

/**
 * Imagem ampliada, por cima da tela. Com mais de uma imagem na conversa, as setas do teclado (ou os botões)
 * passam para a anterior e a próxima.
 */
export function Lightbox({ src: first, alt: firstAlt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const [items] = useState(() => {
    const all = getGallery();
    return all.some((i) => i.src === first) ? all : [];
  });
  const [src, setSrc] = useState(first);
  const index = items.findIndex((i) => i.src === src);
  const alt = index >= 0 ? items[index].alt : firstAlt;
  const many = items.length > 1 && index >= 0;
  const go = useCallback(
    (step: number) => {
      if (items.length < 2 || index < 0) return;
      setSrc(items[(index + step + items.length) % items.length].src);
    },
    [items, index],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        go(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        go(1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, go]);
  const arrow = 'absolute top-1/2 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25';
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={alt}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/85 p-4"
      onClick={onClose}
    >
      {many && (
        <>
          <button type="button" aria-label="Imagem anterior" title="Anterior (←)" onClick={(e) => (e.stopPropagation(), go(-1))} className={`${arrow} left-3`}>
            <ChevronLeft className="h-6 w-6" />
          </button>
          <button type="button" aria-label="Próxima imagem" title="Próxima (→)" onClick={(e) => (e.stopPropagation(), go(1))} className={`${arrow} right-3`}>
            <ChevronRight className="h-6 w-6" />
          </button>
        </>
      )}
      {/* eslint-disable-next-line @next/next/no-img-element -- arquivo privado por link temporário */}
      <img key={src} src={src} alt={alt} className="max-h-[82vh] max-w-full rounded-lg object-contain shadow-2xl" onClick={(e) => e.stopPropagation()} />
      <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
        {many && <span className="tabular rounded-full bg-white/15 px-3 py-1.5 text-sm text-white">{index + 1} / {items.length}</span>}
        <a
          href={`${src}?download=1`}
          className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5 text-sm text-white hover:bg-white/25"
        >
          <Download className="h-4 w-4" /> Baixar
        </a>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5 text-sm text-white hover:bg-white/25"
        >
          <X className="h-4 w-4" /> Fechar
        </button>
      </div>
    </div>
  );
}

/**
 * Imagem, figurinha, áudio, vídeo ou documento guardado da mensagem.
 * Abrir/tocar conta como visto (dá baixa no arquivo do cliente).
 */
export function MessageMedia({ message: m, onViewed }: { message: Message; onViewed: () => void }) {
  const [zoom, setZoom] = useState(false);
  const [broken, setBroken] = useState(false);

  if (!m.media_path) {
    const note = m.media_status ? UNAVAILABLE[m.media_status]?.(m) : null;
    return note ? <p className="mb-1 text-xs italic text-muted">{note}</p> : null;
  }
  if (broken) return <p className="mb-1 text-xs italic text-muted">Não foi possível abrir o arquivo.</p>;

  const src = `/media/${m.id}`;
  const label = m.body || 'Imagem';

  if (m.message_type === 'image' || m.message_type === 'sticker') {
    const sticker = m.message_type === 'sticker';
    return (
      <>
        <button
          type="button"
          onClick={() => {
            setZoom(true);
            onViewed();
          }}
          className="mb-1 block overflow-hidden rounded-xl"
          title="Ampliar"
        >
          {/* eslint-disable-next-line @next/next/no-img-element -- arquivo privado por link temporário */}
          <img
            src={src}
            alt={sticker ? 'Figurinha' : label}
            loading="lazy"
            onError={() => setBroken(true)}
            className={sticker ? 'h-28 w-28 object-contain' : 'max-h-72 w-auto max-w-full object-cover'}
          />
        </button>
        {zoom && <Lightbox src={src} alt={sticker ? 'Figurinha' : label} onClose={() => setZoom(false)} />}
        {m.doc_ai && <DocumentAiNote result={m.doc_ai} messageId={m.id} />}
      </>
    );
  }

  if (m.message_type === 'audio') {
    return (
      <AudioPlayer src={src} downloadHref={`${src}?download=1`} seconds={m.media_seconds} onPlay={onViewed} onError={() => setBroken(true)} />
    );
  }

  if (m.message_type === 'video') {
    return (
      <video
        controls
        preload="metadata"
        src={src}
        onPlay={onViewed}
        onError={() => setBroken(true)}
        className="mb-1 max-h-72 max-w-full rounded-xl bg-black"
      />
    );
  }

  return (
    <>
    <div className="mb-1 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface-2/60 px-3 py-2">
      <FileText className="h-5 w-5 shrink-0 text-muted" aria-hidden />
      <span className="min-w-0 flex-1 truncate text-sm">
        {m.body || 'Documento'} <span className="text-xs text-muted">{formatSize(m.media_size)}</span>
      </span>
      <a
        href={src}
        target="_blank"
        rel="noreferrer"
        onClick={onViewed}
        className="inline-flex items-center gap-1 text-xs font-medium text-brand-text hover:underline"
      >
        <ExternalLink className="h-3.5 w-3.5" /> Abrir
      </a>
      <a
        href={`${src}?download=1`}
        onClick={onViewed}
        className="inline-flex items-center gap-1 text-xs font-medium text-brand-text hover:underline"
      >
        <Download className="h-3.5 w-3.5" /> Baixar
      </a>
    </div>
    {m.doc_ai && <DocumentAiNote result={m.doc_ai} messageId={m.id} />}
    </>
  );
}

const brDate = (iso: string) => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : iso);

/** O que a IA leu no arquivo (0226): tipo, resumo, ação pedida e, ao abrir, os dados principais. */
function DocumentAiNote({ result: a, messageId }: { result: DocumentAiResult; messageId: string }) {
  const kind = DOCUMENT_KIND_LABEL[a.tipo] ?? 'Documento';
  const proposal = a.demand_proposal;
  const pendingDemand = proposal?.status === 'pending';
  const [asking, setAsking] = useState(false);
  // Documento recém-analisado com demanda proposta: abre a pergunta sozinha (uma vez por mensagem neste navegador).
  // Análises antigas só mostram o botão, para não abrir uma pilha de perguntas ao entrar na conversa.
  useEffect(() => {
    if (!pendingDemand) return;
    const fresh = a.analyzed_at ? Date.now() - new Date(a.analyzed_at).getTime() < 10 * 60_000 : false;
    const key = `doc-demand-asked:${messageId}`;
    if (!fresh || localStorage.getItem(key)) return;
    // Fora do corpo síncrono do efeito (regra react-hooks/set-state-in-effect). A chave só é gravada quando a pergunta abre,
    // para o cleanup (desmontagem ou efeito repetido) não consumir a única abertura.
    const t = setTimeout(() => {
      localStorage.setItem(key, '1');
      setAsking(true);
    }, 0);
    return () => clearTimeout(t);
  }, [pendingDemand, a.analyzed_at, messageId]);
  return (
    <div className="mb-1 rounded-xl border border-line bg-surface px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="inline-flex items-center gap-1 font-semibold text-brand-text">
          <Sparkles className="h-3.5 w-3.5" aria-hidden /> {kind}
        </span>
        {a.titulo && <span className="text-ink-2">{a.titulo}</span>}
        {a.model === 'regras' ? (
          <span className="text-muted">(lido por regras)</span>
        ) : (
          a.confianca !== 'alta' && <span className="text-muted">(IA {a.confianca === 'media' ? 'com alguma dúvida' : 'em dúvida'})</span>
        )}
      </div>
      {a.resumo && <p className="mt-1 text-ink-2">{a.resumo}</p>}
      {!a.legivel && (
        <p className="mt-1 inline-flex items-center gap-1 text-warning-ink">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden /> Arquivo ilegível ou incompleto
        </p>
      )}
      {a.juridico && (a.juridico.processo || a.juridico.data_limite || a.juridico.prazo_dias > 0 || a.juridico.audiencia) && (
        <p className="mt-1 text-ink-2">
          {[
            a.juridico.processo && `Proc. ${a.juridico.processo}`,
            a.juridico.orgao,
            a.juridico.data_limite
              ? `prazo até ${brDate(a.juridico.data_limite)}`
              : a.juridico.prazo_dias > 0 && `prazo de ${a.juridico.prazo_dias} dias ${a.juridico.prazo_tipo === 'corridos' ? 'corridos' : 'úteis'}`,
            a.juridico.audiencia && `audiência ${brDate(a.juridico.audiencia)}${a.juridico.audiencia.slice(11, 16) ? ` às ${a.juridico.audiencia.slice(11, 16)}` : ''}`,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
      {a.pede_acao && a.acao && (
        <p className="mt-1">
          <b>Ação:</b> {a.acao}
        </p>
      )}
      {pendingDemand && (
        <button
          type="button"
          onClick={() => setAsking(true)}
          className="mt-1.5 inline-flex items-center gap-1 rounded-lg border border-line bg-surface-2 px-2 py-1 font-medium text-brand-text hover:underline"
        >
          Criar demanda deste documento?
        </button>
      )}
      {proposal?.status === 'confirmed' && <p className="mt-1 text-muted">Demanda criada a partir deste documento.</p>}
      {proposal?.status === 'dismissed' && <p className="mt-1 text-muted">Demanda dispensada.</p>}
      {asking && <DocumentDemandDialog messageId={messageId} result={a} onClose={() => setAsking(false)} />}
      {a.campos.length > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer text-muted hover:text-ink">Dados do documento ({a.campos.length})</summary>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            {a.campos.map((c, i) => (
              <div key={i} className="contents">
                <dt className="text-muted">{c.nome}</dt>
                <dd className="break-words">{c.valor}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}
