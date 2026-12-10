import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followupBadge } from './followup-view.ts';
import { handoffByGroup, handoffFollowup, type OpenHandoffRow } from './handoff-view.ts';

const row = (g: string, at: string, note = 'Tem verba trabalhista'): OpenHandoffRow => ({ group_id: g, to_sector_id: 's1', requested_by_name: 'Ana', note, created_at: at });

test('o encaminhamento aberto vira "Pendente empresa" com o recado', () => {
  const f = handoffFollowup(row('g', '2026-12-10T10:00:00Z'), 'Comercial');
  const b = followupBadge(f, Date.now());
  assert.equal(b?.side, 'company');
  assert.equal(b?.label, 'Pendente empresa');
  assert.match(b?.title ?? '', /Encaminhado para Comercial/);
  assert.match(b?.title ?? '', /Tem verba trabalhista/);
  assert.equal(b?.overdue, false);
});

test('recado longo é cortado', () => {
  const f = handoffFollowup(row('g', '2026-12-10T10:00:00Z', 'x'.repeat(300)), 'Comercial');
  assert.equal(f.followup_excerpt?.length, 201);
});

test('com dois encaminhamentos abertos no grupo vale o mais antigo', () => {
  const m = handoffByGroup([row('g', '2026-12-10T11:00:00Z', 'segundo'), row('g', '2026-12-10T10:00:00Z', 'primeiro'), row('h', '2026-12-10T09:00:00Z')]);
  assert.equal(m.get('g')?.note, 'primeiro');
  assert.equal(m.size, 2);
});
