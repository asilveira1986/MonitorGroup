import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countDeadline, easter, inRecess, isBusinessDay, legalDeadline, nationalHolidays, validIsoDate, type LegalInfo } from './legal-deadline.js';

const none: LegalInfo = { data_ciencia: '', prazo_dias: 0, prazo_tipo: 'nenhum', data_limite: '', audiencia: '' };

test('easter e feriados móveis', () => {
  assert.equal(easter(2026), '2026-04-05');
  assert.equal(easter(2027), '2027-03-28');
  const h = nationalHolidays(2026);
  for (const d of ['2026-02-16', '2026-02-17', '2026-04-03', '2026-06-04', '2026-11-20', '2026-11-02']) assert.ok(h.has(d), d);
});

test('dias úteis e recesso', () => {
  assert.equal(isBusinessDay('2026-12-05'), false); // sábado
  assert.equal(isBusinessDay('2026-11-20'), false); // Consciência Negra
  assert.equal(isBusinessDay('2026-11-23'), true);
  assert.equal(inRecess('2026-12-20'), true);
  assert.equal(inRecess('2027-01-20'), true);
  assert.equal(inRecess('2027-01-21'), false);
});

test('prazo em dias úteis: exclui o dia do começo, fins de semana e feriados', () => {
  // ciência terça 03/11/2026; 02/11 já passou; 15/11 domingo; 20/11 sexta (feriado)
  assert.equal(countDeadline('2026-11-03', 15, 'uteis'), '2026-11-25');
  assert.equal(countDeadline('2026-11-06', 1, 'uteis'), '2026-11-09'); // sexta → segunda
});

test('prazo em dias úteis atravessando o recesso forense', () => {
  // ciência 15/12/2026: 16,17,18 contam; 21/12 a 20/01 suspenso; depois 21/01/2027 em diante
  assert.equal(countDeadline('2026-12-15', 5, 'uteis'), '2027-01-22');
});

test('prazo em dias corridos termina no próximo dia útil', () => {
  assert.equal(countDeadline('2026-12-01', 5, 'corridos'), '2026-12-07'); // 06/12 domingo → 07/12
  assert.equal(countDeadline('2026-12-01', 10, 'corridos'), '2026-12-11');
});

test('legalDeadline: data escrita no documento vence o cálculo', () => {
  const d = legalDeadline({ ...none, data_limite: '2026-12-18', prazo_dias: 15, prazo_tipo: 'uteis' }, '2026-12-07');
  assert.deepEqual(d && [d.date, d.basis], ['2026-12-18', 'documento']);
});

test('legalDeadline: sem data de ciência conta do recebimento e avisa', () => {
  const d = legalDeadline({ ...none, prazo_dias: 5, prazo_tipo: 'uteis' }, '2026-12-07');
  assert.equal(d?.date, '2026-12-14');
  assert.match(d!.text, /data do recebimento/);
});

test('legalDeadline: ciência no futuro (erro de leitura) é ignorada', () => {
  const d = legalDeadline({ ...none, data_ciencia: '2027-05-01', prazo_dias: 5, prazo_tipo: 'uteis' }, '2026-12-07');
  assert.equal(d?.date, '2026-12-14');
});

test('legalDeadline: só audiência; nada; data inválida', () => {
  const d = legalDeadline({ ...none, audiencia: '2027-02-10T14:30' }, '2026-12-07');
  assert.deepEqual(d && [d.date, d.basis, d.text], ['2027-02-10', 'audiencia', 'Audiência: 10/02/2027 às 14:30']);
  assert.equal(legalDeadline(none, '2026-12-07'), null);
  assert.equal(legalDeadline({ ...none, data_limite: '2026-02-30' }, '2026-12-07'), null);
  assert.equal(validIsoDate('2026-02-30'), false);
});
