'use client';

import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { copyableValues } from '@/lib/copyable';

/** Botões "Copiar chave Pix" / "Copiar código" sob a mensagem interativa, como no WhatsApp. */
export function CopyButtons({ body }: { body: string | null | undefined }) {
  const items = copyableValues(body);
  if (!items.length) return null;
  return (
    <div className="mt-1.5 flex flex-col gap-1">
      {items.map((c) => (
        <button
          key={c.value}
          type="button"
          onClick={() => {
            void navigator.clipboard?.writeText(c.value).then(
              () => toast.success('Copiado'),
              () => toast.error('Não foi possível copiar'),
            );
          }}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-medium text-brand hover:bg-surface-2"
        >
          <Copy className="h-3.5 w-3.5" />
          {c.label}
        </button>
      ))}
    </div>
  );
}
