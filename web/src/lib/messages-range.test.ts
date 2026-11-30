import assert from 'node:assert/strict';
import { test } from 'node:test';
import { daysInRange, MAX_RANGE_DAYS, parseRange, rangePresets } from './messages-range.ts';

const TODAY = '2026-11-30';

test('sem datas: últimos 7 dias; datas válidas passam como estão', () => {
  assert.deepEqual(parseRange({}, TODAY), { from: '2026-11-24', to: TODAY, adjusted: false });
  assert.deepEqual(parseRange({ from: '2026-11-01', to: '2026-11-15' }, TODAY), { from: '2026-11-01', to: '2026-11-15', adjusted: false });
  assert.equal(daysInRange({ from: '2026-11-01', to: '2026-11-15' }), 15);
  assert.equal(daysInRange({ from: TODAY, to: TODAY }), 1);
});

test('correções: data inválida, futura, invertida ou intervalo longo demais', () => {
  // Até no futuro vira hoje
  assert.deepEqual(parseRange({ from: '2026-11-20', to: '2027-01-01' }, TODAY), { from: '2026-11-20', to: TODAY, adjusted: true });
  // data que não existe
  const bad = parseRange({ from: '2026-02-30', to: 'abc' }, TODAY);
  assert.deepEqual([bad.from, bad.to, bad.adjusted], ['2026-11-24', TODAY, true]);
  // invertida: troca as pontas
  assert.deepEqual(parseRange({ from: '2026-11-20', to: '2026-11-10' }, TODAY), { from: '2026-11-10', to: '2026-11-20', adjusted: true });
  // maior que um ano: o ano mais recente
  const long = parseRange({ from: '2020-01-01', to: '2026-11-10' }, TODAY);
  assert.equal(daysInRange(long), MAX_RANGE_DAYS);
  assert.equal(long.to, '2026-11-10');
  assert.equal(long.adjusted, true);
  // só De: até hoje
  assert.deepEqual(parseRange({ from: '2026-11-25' }, TODAY), { from: '2026-11-25', to: TODAY, adjusted: false });
});

test('atalhos de período', () => {
  const p = Object.fromEntries(rangePresets(TODAY).map((r) => [r.key, r]));
  assert.deepEqual([p.today.from, p.today.to], [TODAY, TODAY]);
  assert.deepEqual([p.yesterday.from, p.yesterday.to], ['2026-11-29', '2026-11-29']);
  assert.deepEqual([p['7d'].from, p['7d'].to], ['2026-11-24', TODAY]);
  assert.deepEqual([p['30d'].from, p['30d'].to], ['2026-11-01', TODAY]);
  assert.deepEqual([p.month.from, p.month.to], ['2026-11-01', TODAY]);
  assert.deepEqual([p.lastmonth.from, p.lastmonth.to], ['2026-10-01', '2026-10-31']);
  // virada de ano: o mês passado de janeiro é dezembro
  const jan = Object.fromEntries(rangePresets('2027-01-15').map((r) => [r.key, r]));
  assert.deepEqual([jan.lastmonth.from, jan.lastmonth.to], ['2026-12-01', '2026-12-31']);
});
