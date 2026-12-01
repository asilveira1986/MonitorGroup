import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isEarlyId, mergeRows } from './early-message.ts';

type M = { id: string; wa_message_id?: string | null; sent_at: string; body?: string };
const keep = (_old: M | undefined, incoming: M) => incoming;
const early = (wa: string, at = '2026-12-01T12:00:00Z'): M => ({ id: `early-${wa}`, wa_message_id: wa, sent_at: at, body: 'oi' });
const real = (id: string, wa: string, at = '2026-12-01T12:00:00Z'): M => ({ id, wa_message_id: wa, sent_at: at, body: 'oi' });

test('a provisória entra e a linha real a substitui (sem ficar as duas)', () => {
  const a = mergeRows<M>([], [early('WA1')], keep);
  assert.deepEqual(a.map((m) => m.id), ['early-WA1']);
  const b = mergeRows<M>(a, [real('uuid-1', 'WA1')], keep);
  assert.deepEqual(b.map((m) => m.id), ['uuid-1']);
});

test('provisória que chega depois da real é ignorada; mensagens diferentes ficam na ordem da hora', () => {
  const withReal = mergeRows<M>([], [real('uuid-1', 'WA1', '2026-12-01T12:00:00Z')], keep);
  assert.deepEqual(mergeRows<M>(withReal, [early('WA1')], keep).map((m) => m.id), ['uuid-1']);
  const two = mergeRows<M>(withReal, [early('WA2', '2026-12-01T12:00:05Z'), real('uuid-0', 'WA0', '2026-12-01T11:59:00Z')], keep);
  assert.deepEqual(two.map((m) => m.id), ['uuid-0', 'uuid-1', 'early-WA2']);
});

test('uma linha real de outra mensagem não mexe na provisória', () => {
  const a = mergeRows<M>([], [early('WA1')], keep);
  const b = mergeRows<M>(a, [real('uuid-9', 'WA9', '2026-12-01T12:00:01Z')], keep);
  assert.deepEqual(b.map((m) => m.id), ['early-WA1', 'uuid-9']);
  assert.equal(isEarlyId('early-WA1'), true);
  assert.equal(isEarlyId('uuid-1'), false);
});
