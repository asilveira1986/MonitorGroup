import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionAccessOverrides, canDoAction } from './action-access.ts';

test('administradores sempre podem; os demais só com a liberação', () => {
  assert.equal(canDoAction({ role: 'admin' }, 'mark_answered'), true);
  assert.equal(canDoAction({ role: 'agent', platform_admin: true }, 'not_pending'), true);
  assert.equal(canDoAction({ role: 'agent' }, 'mark_answered'), false);
  assert.equal(canDoAction({ role: 'agent', action_access: { mark_answered: true } }, 'mark_answered'), true);
  assert.equal(canDoAction({ role: 'agent', action_access: { mark_answered: true } }, 'not_pending'), false);
  assert.equal(canDoAction(null, 'mark_answered'), false);
});

test('só o que foi liberado é guardado', () => {
  assert.deepEqual(actionAccessOverrides({ mark_answered: true, not_pending: false, outra: true }), { mark_answered: true });
  assert.equal(actionAccessOverrides({}), null);
});
