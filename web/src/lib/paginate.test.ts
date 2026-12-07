import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchAllPages } from './paginate.ts';

const source = (n: number) => (from: number, to: number) =>
  Promise.resolve({ data: Array.from({ length: Math.max(0, Math.min(to + 1, n) - from) }, (_, i) => from + i), error: null });

test('fetchAllPages junta as páginas até vir uma incompleta', async () => {
  assert.equal((await fetchAllPages(source(2500), 1000)).data.length, 2500);
  assert.equal((await fetchAllPages(source(2000), 1000)).data.length, 2000); // termina na página vazia
  assert.equal((await fetchAllPages(source(0), 1000)).data.length, 0);
  assert.deepEqual((await fetchAllPages(source(3), 1000)).data, [0, 1, 2]);
});

test('fetchAllPages para no erro e devolve o que já veio', async () => {
  let calls = 0;
  const r = await fetchAllPages<number>((from) => {
    calls++;
    return Promise.resolve(calls === 1 ? { data: [1, 2], error: null } : { data: null, error: { message: 'tempo esgotado' } });
  }, 2);
  assert.deepEqual(r, { data: [1, 2], error: 'tempo esgotado' });
});

test('fetchAllPages respeita o limite de páginas', async () => {
  assert.equal((await fetchAllPages(source(100), 10, 3)).data.length, 30);
});
