import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConnectionTracker, dropContext, retryDelayMs } from './realtime-health.ts';

test('a espera entre tentativas dobra e para em 15 s', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(retryDelayMs), [1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  assert.equal(retryDelayMs(-3), 1000);
});

test('só avisa quando algum canal fica fora do ar além da tolerância e some quando volta', () => {
  const t = new ConnectionTracker();
  t.down('a', 1000);
  t.down('a', 2000); // segunda queda do mesmo canal não zera a contagem
  assert.equal(t.isDown('a'), true);
  assert.equal(t.reconnecting(2000), false);
  assert.equal(t.reconnecting(3600), true);
  assert.equal(t.up('a', 5000), 4000);
  assert.equal(t.up('a', 6000), null);
  assert.equal(t.reconnecting(9000), false);
});

test('dropContext junta a mensagem do erro e o contexto do navegador', () => {
  const base = { hidden: false, online: true, tokenExpiresAtMs: 10_000, now: 5000 };
  assert.equal(dropContext({ ...base, message: 'Erro X' }), 'Erro X · aba visível');
  assert.equal(dropContext({ ...base, message: null, hidden: true }), 'aba oculta');
  assert.equal(dropContext({ ...base, online: false }), 'aba visível · sem internet');
  assert.equal(dropContext({ ...base, message: '  ', tokenExpiresAtMs: 4000 }), 'aba visível · token vencido');
  assert.equal(dropContext({ ...base, tokenExpiresAtMs: null }), 'aba visível');
  assert.equal(dropContext({ ...base, message: 'x'.repeat(300) }).length, 200);
});
