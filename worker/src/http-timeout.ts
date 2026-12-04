/**
 * Prazo para as chamadas ao Supabase. Sem prazo, uma conexão que a rede deixou pendurada (a resposta nunca chega) segura quem espera por
 * minutos: a fila de mensagens de um número anda uma de cada vez, então uma consulta pendurada atrasa todas as mensagens dele até o prazo
 * padrão do Node (5 minutos). Com prazo, a chamada falha rápido, o erro é registrado e a fila segue.
 */
export const REST_TIMEOUT_MS = 60_000;
/** envio e download de arquivos podem ser grandes (até 50 MB): mais tempo */
export const STORAGE_TIMEOUT_MS = 180_000;

/** Prazo certo para o endereço da chamada: arquivos (Storage) têm mais tempo que consultas e funções. */
export function pickTimeoutMs(url: string): number {
  return url.includes('/storage/v1/') ? STORAGE_TIMEOUT_MS : REST_TIMEOUT_MS;
}

type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** `fetch` com prazo (e respeitando um cancelamento que quem chamou já tenha passado). */
export function withTimeout(base: FetchLike = fetch as FetchLike): FetchLike {
  return (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const timeout = AbortSignal.timeout(pickTimeoutMs(url));
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return base(input, { ...init, signal });
  };
}
