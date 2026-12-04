/**
 * Envio pelo painel sem espera: peças puras do envio imediato (testadas em outbox-fast.test.ts).
 *
 * Antes o worker só olhava as filas de envio a cada ciclo de 1 s, e cada ciclo fazia várias consultas em sequência: a mensagem
 * escrita no painel esperava até 1 s mais o tempo do ciclo. Agora o banco avisa o worker na hora em que a mensagem entra na fila
 * (Realtime), e o worker atende na mesma hora; o ciclo de 1 s e uma vigia de mensagens paradas ficam como rede de segurança.
 */

/** Filas de envio de um número (cada uma é uma tabela do painel). */
export type OutboxStage = 'groups' | 'actions' | 'private' | 'privateActions';
export const ALL_STAGES: OutboxStage[] = ['groups', 'actions', 'private', 'privateActions'];

/** Tabela da fila -> etapa que a atende. */
export const STAGE_OF_TABLE: Record<string, OutboxStage> = {
  outgoing_messages: 'groups',
  message_actions: 'actions',
  private_outgoing: 'private',
  private_actions: 'privateActions',
};

/**
 * Uma execução por vez para cada chave (um número de WhatsApp), na ordem. Pedidos que chegam enquanto uma execução está em
 * andamento esperam UMA execução seguinte (não uma para cada pedido): ela já enxerga tudo o que entrou nesse meio tempo. Assim o
 * ciclo de 1 s e o aviso imediato nunca atendem o mesmo número ao mesmo tempo, e duas mensagens seguidas saem na ordem.
 */
export class SerialRunner<T> {
  private running = new Map<string, Promise<T>>();
  private queued = new Map<string, Promise<T>>();

  run(key: string, fn: () => Promise<T>): Promise<T> {
    const waiting = this.queued.get(key);
    if (waiting) return waiting; // já na fila para a próxima execução: ela atende este pedido também
    const current = this.running.get(key);
    if (!current) return this.start(key, fn);
    const next = current
      .catch(() => undefined)
      .then(() => {
        this.queued.delete(key);
        return this.start(key, fn);
      });
    this.queued.set(key, next);
    return next;
  }

  private start(key: string, fn: () => Promise<T>): Promise<T> {
    const p = fn();
    this.running.set(key, p);
    const clean = () => {
      if (this.running.get(key) === p) this.running.delete(key);
    };
    p.then(clean, clean);
    return p;
  }
}

/** Etapas pedidas para o próximo atendimento de cada número: os avisos acumulam, o atendimento leva tudo o que foi pedido. */
export class WantedStages {
  private wanted = new Map<string, Set<OutboxStage>>();

  add(key: string, stages: Iterable<OutboxStage>) {
    const set = this.wanted.get(key) ?? new Set<OutboxStage>();
    for (const s of stages) set.add(s);
    this.wanted.set(key, set);
  }

  /** Leva (e zera) o que foi pedido; sem pedido, nada (o atendimento seguinte já levou). */
  take(key: string): OutboxStage[] {
    const set = this.wanted.get(key);
    this.wanted.delete(key);
    return set ? ALL_STAGES.filter((s) => set.has(s)) : [];
  }
}

/** Quanto tempo as mensagens do painel esperaram na fila até o worker pegar (para o log e a vigia). */
export class DelayStats {
  private waits: number[] = [];

  record(ms: number) {
    this.waits.push(Math.max(0, Math.round(ms)));
    if (this.waits.length > 2000) this.waits.shift();
  }

  /** Resumo e zera. null = nenhuma mensagem no período. */
  flush(): { messages: number; avgMs: number; p95Ms: number; maxMs: number } | null {
    if (!this.waits.length) return null;
    const sorted = [...this.waits].sort((a, b) => a - b);
    const sum = sorted.reduce((a, b) => a + b, 0);
    const out = {
      messages: sorted.length,
      avgMs: Math.round(sum / sorted.length),
      p95Ms: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))],
      maxMs: sorted[sorted.length - 1],
    };
    this.waits = [];
    return out;
  }
}

/**
 * Aviso do banco por Broadcast (gatilho `private_broadcast`, 0205): a fila de envio das conversas privadas chega no canal
 * `private:<empresa>` como `{ table, op, row }`, bem mais rápido que o postgres_changes. Devolve o que acordar (só INSERT novo e
 * pendente na fila de envio privada) ou null para qualquer outro aviso (mensagens, conversas, reações, avisos antecipados).
 */
export function wakeFromBroadcast(payload: unknown): { table: string; instanceId: string; id: string } | null {
  const p = payload as { table?: unknown; op?: unknown; row?: { id?: unknown; instance_id?: unknown; status?: unknown } } | null | undefined;
  if (!p || p.table !== 'private_outgoing' || p.op !== 'INSERT') return null;
  const { id, instance_id: instanceId, status } = p.row ?? {};
  if (typeof id !== 'string' || typeof instanceId !== 'string') return null;
  if (status !== undefined && status !== null && status !== 'pending') return null;
  return { table: 'private_outgoing', instanceId, id };
}

/** Mensagem na fila há mais tempo que isto: o aviso imediato falhou (ou o Realtime caiu) e a vigia força o atendimento. */
export const STALE_PENDING_MS = 3_000;

/** Espera antes de reabrir o canal do Realtime depois de uma falha (cresce, com teto). */
export function realtimeRetryMs(attempt: number): number {
  return Math.min(30_000, 2_000 * 2 ** Math.max(0, attempt - 1));
}
