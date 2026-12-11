import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS, previewMenu, validateChatbot } from './chatbot.ts';

const SECTOR = '11111111-1111-4111-8111-111111111111';
const base = () => ({
  enabled: true,
  ...DEFAULTS,
  options: [
    { id: null, label: 'Financeiro', kind: 'sector', sectorId: SECTOR, reply: '', enabled: true },
    { id: null, label: 'Horário', kind: 'message', sectorId: null, reply: 'Das 8h às 18h.', enabled: true },
    { id: null, label: 'Atendente', kind: 'human', sectorId: SECTOR, reply: '', enabled: true },
  ],
});

test('configuração válida; setor só vale no tipo "setor"', () => {
  const r = validateChatbot(base());
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.value.options[2]!.sectorId, null);
    assert.equal(r.value.resetHours, 12);
  }
});

test('rejeita o que está errado', () => {
  const bad = (patch: Record<string, unknown>) => validateChatbot({ ...base(), ...patch });
  assert.equal(bad({ enabled: 'sim' }).ok, false);
  assert.equal(bad({ welcomeMessage: '   ' }).ok, false);
  assert.equal(bad({ resetHours: 0 }).ok, false);
  assert.equal(bad({ maxInvalid: 9 }).ok, false);
  assert.equal(bad({ options: [] }).ok, false); // ligado sem opção
  assert.equal(bad({ options: [{ label: 'X', kind: 'sector', sectorId: null }] }).ok, false);
  assert.equal(bad({ options: [{ label: 'X', kind: 'message', reply: '' }] }).ok, false);
  assert.equal(bad({ options: [{ label: 'A', kind: 'human' }, { label: 'a', kind: 'human' }] }).ok, false);
  assert.equal(bad({ options: Array.from({ length: 10 }, (_, i) => ({ label: `O${i}`, kind: 'human' })) }).ok, false);
});

test('estilo do menu: numerada por padrão, enquete aceita, outro valor recusado', () => {
  const r = validateChatbot(base());
  assert.ok(r.ok && r.value.menuStyle === 'numbered');
  const p = validateChatbot({ ...base(), menuStyle: 'poll' });
  assert.ok(p.ok && p.value.menuStyle === 'poll');
  assert.equal(validateChatbot({ ...base(), menuStyle: 'botoes' }).ok, false);
});

test('desligado pode ficar sem opções (rascunho)', () => {
  assert.ok(validateChatbot({ ...base(), enabled: false, options: [] }).ok);
});

test('prévia numera só as opções ligadas', () => {
  const v = validateChatbot({ ...base(), options: [...base().options, { label: 'Oculta', kind: 'human', enabled: false }] });
  assert.ok(v.ok);
  if (v.ok) assert.match(previewMenu(v.value), /Olá, Maria![\s\S]*\n\nCom qual setor[^\n]*\n\n1 - Financeiro\n2 - Horário\n3 - Atendente$/);
});
