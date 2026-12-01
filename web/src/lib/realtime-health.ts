/** Saúde da conexão em tempo real: espera entre tentativas de reconexão e quais canais estão fora do ar (puro, testado). */

/** Espera antes de recriar um canal que caiu: 1 s, 2 s, 4 s, 8 s e no máximo 15 s. */
export function retryDelayMs(attempt: number): number {
  return Math.min(1000 * 2 ** Math.max(0, attempt), 15_000);
}

/** Tempo fora do ar a partir do qual a tela avisa "Reconectando…" (quedas curtas se resolvem sozinhas). */
export const DOWN_NOTICE_MS = 2500;

/** Quais canais estão fora do ar e desde quando. */
export class ConnectionTracker {
  private downSince = new Map<string, number>();

  down(name: string, now: number) {
    if (!this.downSince.has(name)) this.downSince.set(name, now);
  }

  /** Volta ao ar: devolve por quanto tempo ficou fora (null se não estava). */
  up(name: string, now: number): number | null {
    const since = this.downSince.get(name);
    this.downSince.delete(name);
    return since === undefined ? null : now - since;
  }

  isDown(name: string): boolean {
    return this.downSince.has(name);
  }

  /** Há algum canal fora do ar por mais que o tempo de tolerância? */
  reconnecting(now: number, graceMs = DOWN_NOTICE_MS): boolean {
    for (const since of this.downSince.values()) if (now - since >= graceMs) return true;
    return false;
  }
}
