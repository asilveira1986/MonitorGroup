'use client';

import { ChevronDown, ChevronsDownUp, ChevronsUpDown } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { cn } from '@/lib/format';

/**
 * Cartões que expandem e retraem. Dentro de um <CollapseScope> (as telas de Configurações), todo <Card> abre RECOLHIDO (só o título) e
 * ganha uma seta para expandir; a barra <CollapseToolbar> expande ou recolhe todos de uma vez. Fora dele, o cartão é o de sempre. O que
 * a pessoa deixou aberto (pelo título do cartão) fica guardado neste navegador.
 */
type Registry = Set<(open: boolean) => void>;
const ScopeContext = createContext<{ registry: Registry } | null>(null);

/** Liga o recolher/expandir nos cartões de dentro. */
export function CollapseScope({ children }: { children: ReactNode }) {
  const value = useMemo(() => ({ registry: new Set<(open: boolean) => void>() }), []);
  return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>;
}

/** "Recolher tudo / Expandir tudo": vale para os cartões da tela. */
export function CollapseToolbar() {
  const scope = useContext(ScopeContext);
  if (!scope) return null;
  const all = (open: boolean) => scope.registry.forEach((apply) => apply(open));
  const btn = 'inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink-2 hover:text-ink';
  return (
    <div className="mb-3 flex justify-end gap-2">
      <button type="button" onClick={() => all(false)} className={btn} title="Recolher o conteúdo de todos os cartões desta tela">
        <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden /> Recolher tudo
      </button>
      <button type="button" onClick={() => all(true)} className={btn} title="Expandir o conteúdo de todos os cartões desta tela">
        <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden /> Expandir tudo
      </button>
    </div>
  );
}

// ---- o que cada cartão deixou ABERTO, guardado neste navegador (chave = título); sem registro, fica recolhido ----
const storageKey = (title: string) => `card-open:${title}`;
const listeners = new Set<() => void>();
const readOpen = (key: string | null) => {
  if (!key) return false;
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
};
const writeOpen = (key: string | null, open: boolean) => {
  if (!key) return;
  try {
    if (open) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
  } catch {
    /* sem armazenamento: vale só nesta visita */
  }
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  window.addEventListener('storage', l);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', l);
  };
};

type CardState = {
  collapsible: boolean;
  collapsed: boolean;
  toggle: () => void;
  setKey: (key: string | null) => void;
  /** o cartão tem cabeçalho filho direto? (só então dá para recolher); null = ainda não conferido */
  directHeader: boolean | null;
  rootRef: React.RefObject<HTMLDivElement | null>;
};
const CardContext = createContext<CardState | null>(null);

export function Card({ className, children, dropZone }: { className?: string; children: ReactNode; /** área onde dá para soltar arquivos (use-file-drop.ts) */ dropZone?: boolean }) {
  const scope = useContext(ScopeContext);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [key, setKey] = useState<string | null>(null);
  // null até conferir o DOM: enquanto isso o cartão já sai recolhido (sem piscar aberto); sem cabeçalho direto, nada é escondido
  const [directHeader, setDirectHeader] = useState<boolean | null>(null);
  const open = useSyncExternalStore(
    subscribe,
    () => readOpen(key),
    () => false,
  );
  const collapsible = Boolean(scope);
  // sem título em texto (sem chave para guardar), vale só até recarregar
  const [localOpen, setLocalOpen] = useState(false);
  const isOpen = key ? open : localOpen;
  const collapsed = collapsible && directHeader !== false && !isOpen;
  const toggle = useCallback(() => (key ? writeOpen(key, !readOpen(key)) : setLocalOpen((v) => !v)), [key]);
  useEffect(() => {
    setDirectHeader(Boolean(rootRef.current?.querySelector(':scope > [data-card-header]')));
  }, [children]);
  // "Recolher tudo / Expandir tudo"
  useEffect(() => {
    if (!scope) return;
    const apply = (value: boolean) => {
      if (key) writeOpen(key, value);
      else setLocalOpen(value);
    };
    scope.registry.add(apply);
    return () => void scope.registry.delete(apply);
  }, [scope, key]);
  const state = useMemo<CardState>(
    () => ({ collapsible, collapsed, toggle, setKey, directHeader, rootRef }),
    [collapsible, collapsed, toggle, directHeader],
  );
  return (
    <CardContext.Provider value={state}>
      <div
        ref={rootRef}
        className={cn('card-elev rounded-2xl border border-line/80 bg-surface', className)}
        data-drop-zone={dropZone ? '' : undefined}
        data-collapsible={collapsible ? '' : undefined}
        data-collapsed={collapsed ? '' : undefined}
      >
        {children}
      </div>
    </CardContext.Provider>
  );
}

export function CardHeader({
  title,
  description,
  summary,
  action,
}: {
  title: ReactNode;
  description?: ReactNode;
  /** uma linha mostrada só com o cartão recolhido (ex.: o que está salvo) */
  summary?: ReactNode;
  action?: ReactNode;
}) {
  const card = useContext(CardContext);
  const titleKey = typeof title === 'string' ? storageKey(title) : null;
  const setKey = card?.setKey;
  useEffect(() => {
    setKey?.(titleKey);
  }, [setKey, titleKey]);
  const canCollapse = Boolean(card?.collapsible && card.directHeader);
  const collapsed = Boolean(card?.collapsed && canCollapse);
  const titleBlock = (
    <>
      <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
        <span className="h-3.5 w-1 shrink-0 rounded-full bg-brand" aria-hidden />
        {title}
      </h3>
      {description && !collapsed && <p className="mt-0.5 pl-3 text-xs text-muted">{description}</p>}
      {summary && collapsed && <p className="mt-0.5 truncate pl-3 text-xs text-muted">{summary}</p>}
    </>
  );
  return (
    <div data-card-header="" className={cn('flex flex-wrap justify-between gap-3 px-4 pt-4 sm:px-5 sm:pt-5', description || summary ? 'items-start' : 'items-center', collapsed && 'pb-4 sm:pb-5')}>
      {canCollapse ? (
        <button type="button" onClick={card?.toggle} aria-expanded={!collapsed} className="min-w-0 flex-1 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-line" title={collapsed ? 'Expandir' : 'Recolher'}>
          {titleBlock}
        </button>
      ) : (
        <div className="min-w-0">{titleBlock}</div>
      )}
      <div className={cn('ml-auto flex gap-2', description || summary ? 'items-start' : 'items-center')}>
        {action}
        {canCollapse && (
          <button
            type="button"
            onClick={card?.toggle}
            aria-label={collapsed ? 'Expandir' : 'Recolher'}
            title={collapsed ? 'Expandir' : 'Recolher'}
            className="rounded-md p-1 text-muted hover:bg-surface-2 hover:text-ink"
          >
            <ChevronDown className={cn('h-4 w-4 transition-transform', collapsed && '-rotate-90')} aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}
