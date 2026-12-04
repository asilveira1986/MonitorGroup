import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Gate } from './gate.js';
import { pickTimeoutMs, REST_TIMEOUT_MS, STORAGE_TIMEOUT_MS, withTimeout } from './http-timeout.js';

test('prazo por tipo de chamada: arquivos têm mais tempo que consultas', () => {
  assert.equal(pickTimeoutMs('https://x.supabase.co/rest/v1/messages?select=*'), REST_TIMEOUT_MS);
  assert.equal(pickTimeoutMs('https://x.supabase.co/rest/v1/rpc/ingest_message'), REST_TIMEOUT_MS);
  assert.equal(pickTimeoutMs('https://x.supabase.co/storage/v1/object/media/a.jpg'), STORAGE_TIMEOUT_MS);
});

test('withTimeout: passa um cancelamento por prazo e respeita o cancelamento de quem chamou', async () => {
  let seen: AbortSignal | undefined;
  const f = withTimeout(async (_input, init) => {
    seen = init?.signal ?? undefined;
    return new Response('ok');
  });
  await f('https://x.supabase.co/rest/v1/a');
  assert.ok(seen && !seen.aborted);
  const own = new AbortController();
  await f('https://x.supabase.co/rest/v1/a', { signal: own.signal });
  assert.ok(seen && !seen.aborted);
  own.abort();
  assert.equal(seen?.aborted, true); // o cancelamento de quem chamou vale
});

test('Gate: no máximo N ao mesmo tempo, as demais esperam e todas terminam', async () => {
  const gate = new Gate(2);
  let running = 0;
  let peak = 0;
  const task = async () => {
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 10));
    running -= 1;
    return 1;
  };
  const results = await Promise.all(Array.from({ length: 7 }, () => gate.run(task)));
  assert.equal(results.length, 7);
  assert.equal(peak, 2);
  // uma tarefa que falha libera a vez
  await assert.rejects(gate.run(async () => { throw new Error('falhou'); }), /falhou/);
  assert.equal(await gate.run(async () => 'ok'), 'ok');
});
