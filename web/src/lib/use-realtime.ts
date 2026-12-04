'use client';

import type { RealtimeChannel } from '@supabase/supabase-js';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createClient } from '@/lib/supabase/client';
import { ConnectionTracker, DOWN_NOTICE_MS, dropContext, retryDelayMs } from '@/lib/realtime-health';

// ---- estado de conexão de todos os canais da tela (para o aviso "Reconectando…") ----
const tracker = new ConnectionTracker();
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const subscribeStatus = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** true quando algum canal em tempo real está fora do ar há mais de 2,5 s. */
export function useRealtimeReconnecting(): boolean {
  return useSyncExternalStore(
    subscribeStatus,
    () => tracker.reconnecting(Date.now()),
    () => false,
  );
}

// ---- registro das quedas (0204): ajuda a ver, em Configurações, o que mais derruba a conexão ----
let logged = 0;
let logBroken = false;
function logEvent(channel: string, event: string, detail?: string, downMs?: number) {
  if (logBroken || logged >= 20) return;
  logged += 1;
  void createClient()
    .rpc('log_realtime_event', { p_channel: channel, p_event: event, p_detail: detail?.slice(0, 200) ?? null, p_down_ms: downMs ?? null })
    .then(({ error }) => {
      if (error) logBroken = true; // sem o script 0204 a função não existe: para de tentar
    });
}

type Options = {
  /** Chamado quando o canal volta, a aba volta a ser vista ou a internet volta: busque de novo o que pode ter sido perdido. */
  onResync?: () => void;
  /** false: não assina (ex.: ainda não se sabe a empresa). */
  enabled?: boolean;
  /**
   * Canal que é só um acelerador (como o Broadcast): se não conectar (permissão, script do banco ainda não aplicado), não
   * mostra o aviso "Reconectando…" e tenta bem mais devagar; a tela continua se recuperando pelos outros caminhos.
   */
  optional?: boolean;
  /** Canal privado (Broadcast com permissão): o nome do canal é o tópico, como `private:<empresa>`. */
  private?: boolean;
  /** Confere de tempos em tempos (só com a aba visível) chamando onResync: rede de segurança se um aviso se perder. */
  pollMs?: number;
};

/**
 * Assina um canal de tempo real do Supabase já autenticado com a sessão do usuário (sem isso o canal entra como anônimo e o
 * RLS bloqueia os eventos). O canal não é a fonte da verdade, só o aviso rápido: por isso aqui ele
 *  - recria o canal sozinho quando cai (com espera crescente) ou fica mudo;
 *  - renova o login do canal quando o token é renovado (vence em cerca de 1 hora);
 *  - chama onResync ao voltar, ao ver a aba de novo e quando a internet volta, para a tela buscar o que perdeu.
 */
export function useRealtime(name: string, configure: (channel: RealtimeChannel) => RealtimeChannel, options: Options = {}) {
  const configureRef = useRef(configure);
  const optionsRef = useRef(options);
  useEffect(() => {
    configureRef.current = configure;
    optionsRef.current = options;
  });
  const pollMs = options.pollMs;
  const enabled = options.enabled !== false;
  const optional = Boolean(options.optional);

  useEffect(() => {
    if (!enabled) return;
    const supabase = createClient();
    let channel: RealtimeChannel | null = null;
    let cancelled = false;
    let down = false;
    let attempt = 0;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let everUp = false;
    // quando o login atual vence (para o registro de quedas dizer se foi por token vencido)
    let tokenExpiresAtMs: number | null = null;
    let hiddenAt: number | null = null;
    const topic = name.replace(/-[0-9a-f-]{36}$/i, '');

    const resync = () => {
      try {
        optionsRef.current.onResync?.();
      } catch {
        // a tela decide o que fazer com o próprio erro
      }
    };

    const scheduleReconnect = () => {
      if (retry || cancelled) return;
      retry = setTimeout(() => {
        retry = null;
        // voltou sozinho enquanto esperava: não precisa recriar
        if (!cancelled && down) void connect();
      }, optional ? Math.min(retryDelayMs(attempt++) * 4, 60_000) : retryDelayMs(attempt++));
    };

    const drop = (event: string, detail?: string) => {
      if (cancelled) return;
      const alreadyDown = down;
      down = true;
      if (!optional) tracker.down(name, Date.now());
      if (!alreadyDown) {
        if (!optional) setTimeout(notify, DOWN_NOTICE_MS + 100);
        logEvent(
          topic,
          event,
          dropContext({ message: detail, hidden: document.visibilityState === 'hidden', online: navigator.onLine, tokenExpiresAtMs, now: Date.now() }),
        );
      }
      scheduleReconnect();
    };

    const connect = async () => {
      if (cancelled) return;
      if (channel) {
        const old = channel;
        channel = null;
        await supabase.removeChannel(old).catch(() => undefined);
      }
      const { data } = await supabase.auth.getSession();
      if (cancelled) return;
      tokenExpiresAtMs = data.session?.expires_at ? data.session.expires_at * 1000 : null;
      if (data.session) await supabase.realtime.setAuth(data.session.access_token);
      if (cancelled) return;
      const ch = configureRef.current(supabase.channel(name, optionsRef.current.private ? { config: { private: true } } : undefined));
      channel = ch;
      ch.subscribe((status, err) => {
        if (cancelled || channel !== ch) return;
        if (status === 'SUBSCRIBED') {
          attempt = 0;
          const downMs = optional ? null : tracker.up(name, Date.now());
          const wasDown = down;
          down = false;
          notify();
          if (downMs !== null) logEvent(topic, 'recovered', undefined, downMs);
          if (everUp || wasDown) resync();
          everUp = true;
        } else if (status === 'CHANNEL_ERROR') drop('error', err?.message);
        else if (status === 'TIMED_OUT') drop('timeout');
        else if (status === 'CLOSED') drop('closed');
      });
    };

    const reconnectNow = () => {
      if (retry) clearTimeout(retry);
      retry = null;
      attempt = 0;
      void connect();
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      const away = hiddenAt ? Date.now() - hiddenAt : 0;
      hiddenAt = null;
      if (channel && channel.state !== 'joined') reconnectNow();
      if (away > 3000) {
        logEvent(topic, 'resync_visible', undefined, away);
        resync();
      }
    };
    const onOnline = () => {
      logEvent(topic, 'resync_online');
      if (channel && channel.state !== 'joined') reconnectNow();
      resync();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', onOnline);

    // token renovado: o canal precisa do novo, senão o servidor o derruba (era a causa provável do "só volta com F5")
    const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
      if (session && (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN')) {
        tokenExpiresAtMs = session.expires_at ? session.expires_at * 1000 : null;
        void supabase.realtime.setAuth(session.access_token);
      }
    });

    // canal que ficou mudo sem avisar: confere a cada 20 s
    const watchdog = setInterval(() => {
      if (cancelled || !channel || retry) return;
      if (channel.state !== 'joined' && !down) drop('stale', channel.state);
    }, 20_000);

    const poll = pollMs ? setInterval(() => document.visibilityState === 'visible' && resync(), pollMs) : null;

    void connect();

    return () => {
      cancelled = true;
      if (retry) clearTimeout(retry);
      clearInterval(watchdog);
      if (poll) clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      authSub.subscription.unsubscribe();
      tracker.up(name, Date.now());
      if (channel) void supabase.removeChannel(channel);
    };
  }, [name, pollMs, enabled, optional]);
}
