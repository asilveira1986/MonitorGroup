'use client';

import { WifiOff } from 'lucide-react';
import { useRealtimeReconnecting } from '@/lib/use-realtime';

/** Aviso no canto da tela quando o tempo real caiu: some sozinho quando a conexão volta e a tela busca o que perdeu. */
export function RealtimeStatus() {
  const down = useRealtimeReconnecting();
  if (!down) return null;
  return (
    <div
      role="status"
      className="fixed bottom-3 left-3 z-50 flex max-w-[calc(100vw-1.5rem)] items-center gap-2 rounded-full border border-warning/40 bg-surface px-3 py-1.5 text-xs font-medium text-ink shadow-lg"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0 text-warning-ink" aria-hidden />
      Reconectando… as mensagens aparecem assim que voltar.
    </div>
  );
}
