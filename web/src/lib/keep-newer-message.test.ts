import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepNewerMessage } from './keep-newer-message.ts';

type M = { id: string; wa_status?: number | null; edited_at?: string | null; deleted_at?: string | null; hidden_at?: string | null; body?: string; media_path?: string | null; media_status?: string | null };
const base: M = { id: 'm1', body: 'oi', wa_status: null, media_path: null };

test('imagem enviada: o aviso atrasado da linha sem arquivo não apaga o arquivo já guardado', () => {
  const withFile: M = { ...base, media_path: 'empresa/private/chat/foto.jpg', media_status: 'stored', wa_status: 2 };
  const lateInsert: M = { ...base }; // linha como foi gravada, antes de o arquivo ser guardado
  const r = keepNewerMessage(withFile, lateInsert);
  assert.equal(r.media_path, 'empresa/private/chat/foto.jpg');
  assert.equal(r.media_status, 'stored');
  assert.equal(r.wa_status, 2);
});

test('o arquivo que chega depois entra, e o tique não volta atrás', () => {
  const first: M = { ...base, wa_status: 3 };
  const update: M = { ...base, media_path: 'a/b.jpg', media_status: 'stored', wa_status: 2 };
  const r = keepNewerMessage(first, update);
  assert.equal(r.media_path, 'a/b.jpg');
  assert.equal(r.wa_status, 3);
});

test('apagada e escondida valem; texto editado não volta ao original; primeira vez entra inteira', () => {
  const old: M = { ...base, body: 'novo texto', edited_at: '2026-12-01T10:00:00Z', deleted_at: '2026-12-01T11:00:00Z' };
  const stale: M = { ...base, body: 'oi' };
  const r = keepNewerMessage(old, stale);
  assert.equal(r.body, 'novo texto');
  assert.equal(r.deleted_at, '2026-12-01T11:00:00Z');
  assert.equal(keepNewerMessage(undefined, stale), stale);
});
