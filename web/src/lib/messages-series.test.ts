import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bucketFor, buildSeries, changePct, summarize, type PeriodRow } from './messages-series.ts';

const TZ = 'America/Sao_Paulo'; // UTC-3
const iso = (s: string) => new Date(s).toISOString();

test('período de um dia vai por hora; mais que isso, por dia', () => {
  assert.equal(bucketFor(iso('2026-11-03T03:00:00Z'), iso('2026-11-03T15:00:00Z')), 'hour'); // hoje até as 12h
  assert.equal(bucketFor(iso('2026-11-03T03:00:00Z'), iso('2026-11-04T03:00:00Z')), 'hour'); // dia inteiro
  assert.equal(bucketFor(iso('2026-10-28T03:00:00Z'), iso('2026-11-04T15:00:00Z')), 'day');
});

test('série por hora: horas do dia com zero onde não houve mensagem; hoje vai só até a hora atual', () => {
  const rows: PeriodRow[] = [
    { at: '2026-11-03T09:00', received: 5, sent: 3 },
    { at: '2026-11-03T11:00', received: 2, sent: 0 },
  ];
  // 03/11 00:00 até 12:30 (Brasília)
  const s = buildSeries(rows, iso('2026-11-03T03:00:00Z'), iso('2026-11-03T15:30:00Z'), 'hour', TZ);
  assert.equal(s.length, 13); // 0h ... 12h
  assert.equal(s[0].key, '2026-11-03T00:00');
  assert.deepEqual([s[9].received, s[9].sent, s[9].total], [5, 3, 8]);
  assert.equal(s[10].total, 0);
  assert.equal(s[12].label, '12h');
  // dia inteiro (fim exclusivo à meia-noite): 24 horas
  assert.equal(buildSeries([], iso('2026-11-02T03:00:00Z'), iso('2026-11-03T03:00:00Z'), 'hour', TZ).length, 24);
});

test('série por dia: um ponto por dia do período, no fuso da empresa', () => {
  const rows: PeriodRow[] = [
    { at: '2026-11-01T00:00', received: 10, sent: 4 },
    { at: '2026-11-03T00:00', received: 1, sent: 1 },
  ];
  // 01/11 00:00 até 03/11 15:00 (Brasília)
  const s = buildSeries(rows, iso('2026-11-01T03:00:00Z'), iso('2026-11-03T18:00:00Z'), 'day', TZ);
  assert.deepEqual(s.map((p) => p.key), ['2026-11-01T00:00', '2026-11-02T00:00', '2026-11-03T00:00']);
  assert.deepEqual(s.map((p) => p.total), [14, 0, 2]);
  assert.match(s[0].label, /01\/11/);
});

test('período muito longo fica limitado aos dias mais recentes', () => {
  const s = buildSeries([], iso('2025-01-01T03:00:00Z'), iso('2026-11-03T18:00:00Z'), 'day', TZ);
  assert.equal(s.length, 120);
  assert.equal(s[s.length - 1].key, '2026-11-03T00:00');
});

test('totais, média e pico', () => {
  const s = buildSeries(
    [
      { at: '2026-11-01T00:00', received: 10, sent: 4 },
      { at: '2026-11-03T00:00', received: 1, sent: 1 },
    ],
    iso('2026-11-01T03:00:00Z'),
    iso('2026-11-03T18:00:00Z'),
    'day',
    TZ,
  );
  const sum = summarize(s);
  assert.deepEqual([sum.received, sum.sent, sum.total, sum.points], [11, 5, 16, 3]);
  assert.equal(Math.round(sum.average * 10) / 10, 5.3);
  assert.equal(sum.peak?.key, '2026-11-01T00:00');
  assert.equal(summarize(buildSeries([], iso('2026-11-01T03:00:00Z'), iso('2026-11-02T18:00:00Z'), 'day', TZ)).peak, null);
});

test('variação sobre o período anterior', () => {
  assert.equal(changePct(150, 100), 50);
  assert.equal(changePct(50, 100), -50);
  assert.equal(changePct(10, 0), null);
  assert.equal(changePct(0, 10), -100);
});
