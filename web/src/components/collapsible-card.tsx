'use client';

import { ChevronDown, ChevronsDownUp, ChevronsUpDown } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { cn } from '@/lib/format';

/**
 * Cartões que expandem e retraem. Dentro de um <CollapseScope> (as telas de Configurações), todo <Card> ganha uma seta no título para
 * recolher o conteúdo, e a barra <CollapseToolbar> recolhe ou expande todos de uma vez. Fora dele, o cartão é o de sempre. A escolha de
 * cada cartão (pelo título) fica guardada neste navegador.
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

// ---- o que cada cartão escolheu, guardado neste navegador (chave = título) ----
const storageKey = (title: string) => `card-collapsed:${title}`;
const listeners = new Set<() => void>();
const readSaved = (key: string | null) => {
  if (!key) return false;
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
};
const writeSaved = (key: string | null, collapsed: boolean) => {
  if (!key) return;
  try {
    if (collapsed) localStorage.setItem(key, '1');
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
  /** o cabeçalho avisa se é filho direto do cartão (só então dá para recolher) */
  setDirectHeader: (direct: boolean) => void;
  rootRef: React.RefObject<HTMLDivElement | null>;
};
const CardContext = createContext<CardState | null>(null);

export function Card({ className, children, dropZone }: { className?: string; children: ReactNode; /** área onde dá para soltar arquivos (use-file-drop.ts) */ dropZone?: boolean }) {
  const scope = useContext(ScopeContext);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [directHeader, setDirectHeader] = useState(false);
  const saved = useSyncExternalStore(
    subscribe,
    () => readSaved(key),
    () => false,
  );
  const collapsible = Boolean(scope);
  // sem cabeçalho direto no cartão, nada some (não haveria como expandir)
  const collapsed = collapsible && directHeader && saved;
  const toggle = useCallback(() => writeSaved(key, !readSaved(key)), [key]);
  // a mesma escolha vale para "Recolher tudo / Expandir tudo"; sem chave (título que não é texto) vale só até recarregar
  const [local, setLocal] = useState<boolean | null>(null);
  useEffect(() => {
    if (!scope) return;
    const apply = (open: boolean) => {
      if (key) writeSaved(key, !open);
      else setLocal(!open);
    };
    scope.registry.add(apply);
    return () => void scope.registry.delete(apply);
  }, [scope, key]);
  const isCollapsed = key ? collapsed : collapsible && directHeader && local === true;
  const toggleNoKey = useCallback(() => setLocal((v) => !v), []);
  const state = useMemo<CardState>(
    () => ({ collapsible, collapsed: isCollapsed, toggle: key ? toggle : toggleNoKey, setKey, setDirectHeader, rootRef }),
    [collapsible, isCollapsed, key, toggle, toggleNoKey],
  );
  return (
    <CardContext.Provider value={state}>
      <div
        ref={rootRef}
        className={cn('card-elev rounded-2xl border border-line/80 bg-surface', className)}
        data-drop-zone={dropZone ? '' : undefined}
        data-collapsible={collapsible ? '' : undefined}
        data-collapsed={isCollapsed ? '' : undefined}
      >
        {children}
      </div>
    </CardContext.Provider>
  );
}

export function CardHeader({
  title,
  description,
  action,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) {
  const card = useContext(CardContext);
  const headerRef = useRef<HTMLDivElement | null>(null);
  // só dá para recolher se este cabeçalho é filho direto do cartão (o resto do conteúdo são os irmãos dele)
  const [direct, setDirect] = useState(false);
  const titleKey = typeof title === 'string' ? storageKey(title) : null;
  const setKey = card?.setKey;
  useEffect(() => {
    setKey?.(titleKey);
  }, [setKey, titleKey]);
  useEffect(() => {
    // medido depois de montar (o DOM já existe); recolher só vale com o cabeçalho direto no cartão
    const ok = Boolean(card?.collapsible && headerRef.current && headerRef.current.parentElement === card.rootRef.current);
    setDirect(ok);
    card?.setDirectHeader(ok);
  }, [card]);
  const canCollapse = Boolean(card?.collapsible && direct);
  const collapsed = Boolean(card?.collapsed && canCollapse);
  const titleBlock = (
    <>
      <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
        <span className="h-3.5 w-1 shrink-0 rounded-full bg-brand" aria-hidden />
        {title}
      </h3>
      {description && !collapsed && <p className="mt-0.5 pl-3 text-xs text-muted">{description}</p>}
    </>
  );
  return (
    <div ref={headerRef} data-card-header="" className={cn('flex flex-wrap items-start justify-between gap-3 px-4 pt-4 sm:px-5 sm:pt-5', collapsed && 'pb-4 sm:pb-5')}>
      {canCollapse ? (
        <button type="button" onClick={card?.toggle} aria-expanded={!collapsed} className="min-w-0 flex-1 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-line" title={collapsed ? 'Expandir' : 'Recolher'}>
          {titleBlock}
        </button>
      ) : (
        <div className="min-w-0">{titleBlock}</div>
      )}
      <div className="flex items-start gap-2">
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
