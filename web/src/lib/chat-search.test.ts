import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesChat, normalizeText, phoneMatches } from './chat-search.ts';

const jose = { name: 'José da Silva Santos', phone: '5551999991234' };
const maria = { name: 'Maria Conceição', phone: '555188887777' };
const semNome = { name: null, phone: '5511977776666' };

test('nome: sem acento, sem maiúscula e as palavras em qualquer ordem', () => {
  assert.equal(normalizeText('  JOSÉ,  da   Conceição! '), 'jose da conceicao');
  assert.equal(matchesChat(jose, 'jose'), true);
  assert.equal(matchesChat(jose, 'SANTOS silva'), true);
  assert.equal(matchesChat(maria, 'conceicao'), true);
  assert.equal(matchesChat(maria, 'maria santos'), false); // todas as palavras precisam aparecer
  assert.equal(matchesChat(jose, ''), true);
});

test('telefone: com ou sem o 9, com máscara e parcial; menos de 3 dígitos não pesquisa por número', () => {
  assert.equal(matchesChat(jose, '(51) 99999-1234'), true);
  assert.equal(matchesChat(jose, '5199991234'), true); // sem o 9
  assert.equal(matchesChat(jose, '+55 51 9999 1234'), true);
  assert.equal(matchesChat(jose, '1234'), true);
  assert.equal(matchesChat(maria, '51 98888-7777'), true); // guardado sem o 9, digitado com
  assert.equal(matchesChat(semNome, '11 97777-6666'), true);
  assert.equal(matchesChat(jose, '12'), false);
  assert.equal(matchesChat({ name: 'Ana', phone: null }, '5199991234'), false);
  assert.equal(phoneMatches(null, '123'), false);
});
