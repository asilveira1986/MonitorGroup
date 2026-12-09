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
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-black/20 bg-white px-3 py-2 text-xs font-semibold text-neutral-900 shadow-sm hover:bg-black/5 active:bg-black/10"
        >
          <Copy className="h-3.5 w-3.5 text-neutral-700" />
          {c.label}
        </button>
      ))}
    </div>
  );
}
