import assert from 'node:assert/strict';
import { test } from 'node:test';
import { opensPendingPrivate } from './private-pending.js';

const on = { ignore_acknowledgements: true, ignore_phrases: [] as string[] };

test('conversa privada: o que não pede resposta da equipe', () => {
  assert.equal(opensPendingPrivate('text', 'bom dia', on), false);
  assert.equal(opensPendingPrivate('text', 'vou verificar', on), false);
  assert.equal(opensPendingPrivate('text', 'Obrigado!', on), false);
  assert.equal(opensPendingPrivate('sticker', null, on), false);
  assert.equal(opensPendingPrivate('text', '👍', on), false);
});

test('conversa privada: pergunta e pedido continuam pedindo resposta; a opção desligada vale para tudo', () => {
  assert.equal(opensPendingPrivate('text', 'Bom dia, tem novidades do processo?', on), true);
  assert.equal(opensPendingPrivate('text', 'Preciso do contrato', on), true);
  assert.equal(opensPendingPrivate('text', 'vou verificar, mas preciso do contrato', on), true);
  assert.equal(opensPendingPrivate('text', 'bom dia', { ignore_acknowledgements: false }), true);
});

test('conversa privada: concordar/confirmar e informar, sem pedir nada, não pede resposta', () => {
  assert.equal(opensPendingPrivate('text', 'Agendado, pessoal, as maiores dúvidas serão sobre nosso banco de horas e a nova lei', on), false);
  assert.equal(opensPendingPrivate('text', 'Confirmado, estaremos presentes', on), false);
  assert.equal(opensPendingPrivate('text', 'Ciente', on), false);
  // com pedido, pergunta, problema ou entrega continua valendo
  assert.equal(opensPendingPrivate('text', 'Agendado, mas preciso do contrato antes', on), true);
  assert.equal(opensPendingPrivate('text', 'Combinado, e o valor?', on), true);
  assert.equal(opensPendingPrivate('text', 'Ok, segue o contrato assinado', on), true);
  assert.equal(opensPendingPrivate('text', 'Agendado, mas não recebi o convite', on), true);
  assert.equal(opensPendingPrivate('text', 'Agendado', { ignore_acknowledgements: false }), true);
});
