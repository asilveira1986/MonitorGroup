import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FOLLOWUP_RULES } from './followup-rules.js';

const hashOfRules = () => {
  const files = ['acknowledgement.ts', 'followup.ts', 'followup-phrases.ts'];
  const text = files.map((f) => readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')).join('');
  return createHash('sha1').update(text).digest('hex').slice(0, 16);
};

test('as regras de pendência mudaram? então a versão sobe e o hash é atualizado', () => {
  assert.equal(
    FOLLOWUP_RULES.hash,
    hashOfRules(),
    `As regras (acknowledgement.ts, followup.ts, followup-phrases.ts) mudaram. Suba FOLLOWUP_RULES.version em followup-rules.ts e troque o hash por ${hashOfRules()}: assim o worker recalcula as conversas já calculadas com as regras antigas.`,
  );
  assert.ok(Number.isInteger(FOLLOWUP_RULES.version) && FOLLOWUP_RULES.version >= 1);
});
