import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ALERT_UNREADABLE, DOCUMENT_KIND_LABEL, LEGAL_KINDS } from './document-ai-core.js';

/** Os rótulos do painel (web/src/lib/document-ai.ts) são uma cópia dos do worker: os dois pacotes são implantados à parte. */
test('rótulos dos tipos de documento iguais no worker e no painel', () => {
  const web = readFileSync(new URL('../../web/src/lib/document-ai.ts', import.meta.url), 'utf8');
  for (const [kind, label] of Object.entries(DOCUMENT_KIND_LABEL)) {
    assert.ok(web.includes(`${kind}: '${label}'`), `falta no painel: ${kind}: '${label}'`);
  }
  const webKinds = [...web.slice(0, web.indexOf('};')).matchAll(/^\s{2}(\w+): '/gm)].map((m) => m[1]);
  assert.deepEqual(webKinds.sort(), Object.keys(DOCUMENT_KIND_LABEL).sort());
  assert.ok(web.includes(`ALERT_UNREADABLE = '${ALERT_UNREADABLE}'`));
  assert.ok(web.includes(`LEGAL_KINDS = [${LEGAL_KINDS.map((k) => `'${k}'`).join(', ')}]`), 'LEGAL_KINDS diferente no painel');
});
