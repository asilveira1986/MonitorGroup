import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeQueue } from './group-queue.ts';

type O = { id: string; wa_message_id: string | null; created_at: string; status?: string };
const o = (id: string, at: string, wa: string | null = null, status = 'pending'): O => ({ id, wa_message_id: wa, created_at: at, status });

test('a linha acompanhada pela tela vale sobre a da página, e a fila segue a ordem de criação', () => {
  const page = [o('a', '2026-12-01T10:00:00Z', null, 'pending'), o('b', '2026-12-01T10:00:05Z')];
  const local = new Map([['a', o('a', '2026-12-01T10:00:00Z', null, 'failed')], ['local-1', o('local-1', '2026-12-01T10:00:09Z')]]);
  const q = mergeQueue(page, local, new Set(), new Set());
  assert.deepEqual(q.map((x) => [x.id, x.status]), [['a', 'failed'], ['b', 'pending'], ['local-1', 'pending']]);
});

test('o que já foi confirmado ou já chegou como mensagem sai da fila (a linha velha da página não volta)', () => {
  const page = [o('a', '2026-12-01T10:00:00Z'), o('b', '2026-12-01T10:00:05Z', 'WA2', 'sent'), o('c', '2026-12-01T10:00:07Z')];
  const q = mergeQueue(page, new Map(), new Set(['a']), new Set(['WA2']));
  assert.deepEqual(q.map((x) => x.id), ['c']);
});
