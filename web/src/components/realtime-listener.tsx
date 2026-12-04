'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { useRealtime } from '@/lib/use-realtime';

/**
 * Escuta novos alertas e mudanças nos grupos em tempo real e atualiza a tela
 * (os avisos em tela ficam no MessageNotifier).
 */
const MIN_INTERVAL_MS = 4_000;
// telas de indicadores (cálculo pesado no banco): no máximo uma vez por minuto
const HEAVY_PAGES = ['/dashboard', '/reports'];
const HEAVY_INTERVAL_MS = 60_000;
// telas que mostram dados dos grupos: as outras (configurações, contatos, privado, log...) só precisam
// dos contadores do menu, uma vez por minuto basta (cada atualização refaz as consultas da página no banco)
// conferência de segurança (aba visível): cobre aviso perdido e banco ainda sem o script 0215
const POLL_MS = 120_000;
const GROUP_PAGES = ['/panel', '/pending', '/groups', '/alerts', '/demands', '/agenda'];

export function RealtimeListener({ companyId }: { companyId: string | null }) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // cada mensagem que chega atualiza o grupo: sem limite, a tela inteira era recarregada a cada
  // 1,5 s em empresas movimentadas, disputando com os cliques no menu. Agora: no máximo uma vez a
  // cada 4 s nas telas dos grupos, e só com a aba visível (ao voltar para a aba, atualiza).
  const last = useRef(0);
  const missed = useRef(false);
  const refresh = () => {
    if (document.visibilityState !== 'visible') {
      missed.current = true;
      return;
    }
    if (timer.current) return;
    const path = window.location.pathname;
    // a conversa de um grupo (/groups/[id]) já se atualiza sozinha pelo tempo real
    const slow = HEAVY_PAGES.some((p) => path.startsWith(p)) || !GROUP_PAGES.some((p) => path === p || (p !== '/groups' && path.startsWith(p)));
    const wait = Math.max(1500, (slow ? HEAVY_INTERVAL_MS : MIN_INTERVAL_MS) - (Date.now() - last.current));
    timer.current = setTimeout(() => {
      timer.current = null;
      last.current = Date.now();
      router.refresh();
    }, wait);
  };

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && missed.current) {
        missed.current = false;
        refresh();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  });

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  // Aviso por Broadcast (0215): o banco manda "algo mudou" (tabela e operação, sem dados) no canal privado `app:<empresa>` quando
  // muda um alerta novo, um grupo, a configuração de indicadores, as configurações, os feriados ou as demandas. Antes eram sete
  // assinaturas de postgres_changes, que conferem a permissão de cada pessoa a cada mudança (lento e pesado com muita gente).
  // É só o acelerador: sem o script 0215 o canal não abre (sem aviso de "Reconectando…") e a tela se atualiza a cada 2 minutos
  // (`pollMs`, a cada 2 minutos), a mesma rede de segurança de quando uma queda perde um aviso.
  useRealtime(
    `app:${companyId}`,
    (channel) =>
      // alertas novos abrem no canto da tela (MessageNotifier); aqui só atualizam os contadores
      channel.on('broadcast', { event: 'chg' }, refresh),
    { onResync: refresh, private: true, optional: true, enabled: Boolean(companyId), pollMs: POLL_MS },
  );

  return null;
}
