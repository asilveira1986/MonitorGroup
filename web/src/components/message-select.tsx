'use client';

import { Check, Forward, X } from 'lucide-react';
import { cn } from '@/lib/format';
import { Button } from '@/components/ui';

/** Caixa de marcação ao lado da mensagem, no modo "Selecionar". */
export function SelectBox({ checked, onToggle, label }: { checked: boolean; onToggle: () => void; label: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      onClick={onToggle}
      className={cn(
        'mr-2 mt-2 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition',
        checked ? 'border-brand bg-brand text-white' : 'border-line bg-surface text-transparent hover:border-brand-line',
      )}
    >
      <Check className="h-3.5 w-3.5" />
    </button>
  );
}

/** Barra do modo "Selecionar": quantas estão marcadas, encaminhar e cancelar. */
export function SelectBar({ count, onForward, onCancel }: { count: number; onForward: () => void; onCancel: () => void }) {
  return (
    <div className="flex items-center gap-2 border-t border-line bg-surface px-3 py-2 text-sm">
      <button type="button" onClick={onCancel} className="rounded-lg p-1 text-ink-2 hover:bg-surface-2" aria-label="Cancelar seleção">
        <X className="h-5 w-5" />
      </button>
      <span className="flex-1 text-ink-2">{count === 1 ? '1 mensagem selecionada' : `${count} mensagens selecionadas`}</span>
      <Button type="button" size="sm" onClick={onForward} disabled={count === 0}>
        <Forward className="h-4 w-4" /> Encaminhar
      </Button>
    </div>
  );
}
