import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bucketEvents, describeGroupEvent, type GroupEvent } from './group-events.ts';

const ev = (p: Partial<GroupEvent>): GroupEvent => ({ id: 'x', type: 'added', people: [], actor: null, created_at: '2026-01-01T10:00:00Z', ...p });

test('texto das linhas', () => {
  const maria = { jid: null, phone: '5521988887777', name: 'Maria' };
  assert.equal(describeGroupEvent(ev({ people: [maria], actor: { jid: null, phone: null, name: 'João' } })), 'João adicionou Maria');
  assert.equal(describeGroupEvent(ev({ people: [maria], actor: { jid: null, phone: null, name: null, is_me: true } })), 'Você adicionou Maria');
  assert.equal(describeGroupEvent(ev({ type: 'joined', people: [{ ...maria, name: null }] })), '+55 21 98888-7777 entrou no grupo');
  assert.equal(describeGroupEvent(ev({ type: 'left', people: [maria] })), 'Maria saiu do grupo');
  assert.equal(describeGroupEvent(ev({ type: 'removed', people: [maria, { ...maria, name: 'Ana' }] })), 'Maria e Ana foram removidos do grupo');
});

test('eventos entram entre as mensagens pelo horário', () => {
  const sent = ['2026-01-01T09:00:00Z', '2026-01-01T11:00:00Z'];
  const b = bucketEvents([ev({ id: 'a', created_at: '2026-01-01T10:00:00Z' }), ev({ id: 'b', created_at: '2026-01-01T12:00:00Z' }), ev({ id: 'c', created_at: '2026-01-01T08:00:00Z' })], sent, false);
  assert.deepEqual([...b.keys()], [1, 2]);
  assert.equal(bucketEvents([ev({ created_at: '2026-01-01T08:00:00Z' })], sent, true).get(0)?.length, 1);
});

test('encaminhamento para outro setor: "Ana encaminhou a conversa para Comercial: “recado”"', () => {
  const e = ev({ type: 'handoff', people: [], actor: { jid: null, phone: null, name: 'Ana' }, detail: { to_sector: 'Comercial', note: 'Cliente quer proposta' } });
  assert.equal(describeGroupEvent(e), 'Ana encaminhou a conversa para Comercial: “Cliente quer proposta”');
  assert.equal(describeGroupEvent(ev({ type: 'handoff', people: [], actor: null })), 'Alguém encaminhou a conversa para outro setor');
});
