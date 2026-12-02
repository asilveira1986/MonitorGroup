import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canResend, RESEND_DAYS } from './can-resend.ts';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

test('Reenviar só para mensagens dos últimos 7 dias', () => {
  assert.equal(RESEND_DAYS, 7);
  assert.equal(canResend(ago(0), NOW), true);
  assert.equal(canResend(ago(6.9), NOW), true);
  assert.equal(canResend(ago(7), NOW), true); // no limite
  assert.equal(canResend(ago(7.1), NOW), false);
  assert.equal(canResend(ago(30), NOW), false);
  assert.equal(canResend(null, NOW), false);
  assert.equal(canResend('data inválida', NOW), false);
});
