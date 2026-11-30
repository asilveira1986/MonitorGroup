import assert from 'node:assert/strict';
import { test } from 'node:test';
import { slowestStage, timingVerdict, type SendTimingRow } from './send-timing.ts';

const row = (stage: string, n: number, p95: number): SendTimingRow => ({ stage, n, avg_ms: p95 / 2, p50_ms: p95 / 2, p95_ms: p95, max_ms: p95 * 2 });

test('aponta a etapa mais lenta sem contar o total', () => {
  const rows = [row('servidor', 20, 400), row('fila', 20, 2200), row('whatsapp', 20, 900), row('total', 20, 3800)];
  assert.equal(slowestStage(rows)?.stage, 'fila');
  assert.match(timingVerdict(rows), /espera na fila do worker/);
});

test('poucas mensagens: pede para medir mais; total baixo: diz que está bom', () => {
  assert.match(timingVerdict([row('total', 2, 900)]), /poucas mensagens/);
  assert.match(timingVerdict([row('servidor', 20, 300), row('total', 20, 1200)]), /Está bom/);
  assert.equal(slowestStage([]), null);
});
