'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { saveActionAccess } from '@/app/(app)/settings/actions/users';
import { Button } from '@/components/ui';
import { ACTIONS } from '@/lib/action-access';

/**
 * Ações que tiram a conversa da fila de pendências ("Marcar como respondida", "Não está pendente"): por padrão só administradores.
 * O administrador libera para esta pessoa marcando a caixa. Administradores sempre têm (aparece só o aviso).
 */
export function ActionAccessForm({ userId, name, isAdminTarget, granted }: { userId: string; name: string; isAdminTarget: boolean; granted: Record<string, boolean> | null }) {
  const router = useRouter();
  const initial = Object.fromEntries(ACTIONS.map((a) => [a.key, isAdminTarget || granted?.[a.key] === true]));
  const [checked, setChecked] = useState<Record<string, boolean>>(initial);
  const [saved, setSaved] = useState<Record<string, boolean>>(initial);
  const [pending, start] = useTransition();
  const dirty = ACTIONS.some((a) => checked[a.key] !== saved[a.key]);

  const save = () =>
    start(async () => {
      const res = await saveActionAccess(userId, checked);
      if (!res.ok) return void toast.error(res.error);
      setSaved(checked);
      toast.success('Permissões salvas');
      router.refresh();
    });

  return (
    <section aria-label="Permissões de ação" className="space-y-2">
      <div>
        <h3 className="text-sm font-semibold">Permissões nos grupos</h3>
        <p className="text-xs text-ink-2">
          {isAdminTarget
            ? 'Administradores sempre podem tirar uma conversa da fila de pendências.'
            : `Por padrão só administradores fazem estas ações. Marque o que ${name.split(' ')[0]} também pode fazer.`}
        </p>
      </div>
      <ul className="divide-y divide-line rounded-xl border border-line">
        {ACTIONS.map((a) => (
          <li key={a.key}>
            <label className={`flex items-start gap-3 px-3 py-2 ${isAdminTarget ? 'opacity-70' : 'cursor-pointer hover:bg-surface-2'}`}>
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--brand)]"
                checked={checked[a.key] ?? false}
                disabled={pending || isAdminTarget}
                onChange={(e) => setChecked((prev) => ({ ...prev, [a.key]: e.target.checked }))}
              />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{a.label}</span>
                <span className="block text-xs text-muted">{a.description}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {!isAdminTarget && (
        <Button type="button" disabled={pending || !dirty} onClick={save}>
          {pending ? 'Salvando…' : 'Salvar permissões'}
        </Button>
      )}
    </section>
  );
}
