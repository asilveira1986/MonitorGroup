import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesSearch, uniqueGroups } from './group-options.ts';

const g = (id: string, name: string, jid: string | null, instance_id: string | null) => ({ id, name, jid, instance_id });

test('uniqueGroups mostra cada grupo uma vez, na ordem da primeira aparição', () => {
  const list = [g('1', 'Alfa', 'a@g.us', 'I1'), g('2', 'Beta', 'b@g.us', 'I1'), g('3', 'Alfa', 'a@g.us', 'I2'), g('4', 'Sem jid', null, 'I1'), g('5', 'Sem jid', null, 'I1')];
  assert.deepEqual(uniqueGroups(list).map((x) => x.id), ['1', '2', '4', '5']); // sem jid, cada um é um grupo
});

test('uniqueGroups prefere a cópia escolhida e depois a de número conectado', () => {
  const list = [g('1', 'Alfa', 'a@g.us', 'I1'), g('3', 'Alfa', 'a@g.us', 'I2')];
  assert.equal(uniqueGroups(list, ['3'], new Set(['I1']))[0].id, '3'); // a escolhida vence
  assert.equal(uniqueGroups(list, [], new Set(['I2']))[0].id, '3'); // a do número conectado
  assert.equal(uniqueGroups(list, [], new Set())[0].id, '1'); // sem nada: a primeira
});

test('matchesSearch ignora maiúsculas e acentos', () => {
  assert.ok(matchesSearch('Trabalhista - Gestão', 'gestao'));
  assert.ok(matchesSearch('Cível', 'CIVEL'));
  assert.ok(matchesSearch('Qualquer', '  '));
  assert.ok(!matchesSearch('Cível', 'trabalhista'));
});
