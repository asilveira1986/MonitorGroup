// 0230: relatório de conversas privadas em aberto sem interação.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { filterIdle, idleCsv, idleDays, lastSpeakerLabel, parseIdleDays, parseSpeaker, type IdleChat } from './private-idle.ts';

const MIGRATION = readFileSync(new URL('../../../supabase/migrations/0230_private_idle_report.sql', import.meta.url), 'utf8');
const CO = '00000000-0000-0000-0000-0000000000c1';
const I1 = '00000000-0000-0000-0000-0000000000d1';
const ME = '00000000-0000-0000-0000-0000000000a1';
const [C1, C2, C3, C4, C5] = [1, 2, 3, 4, 5].map((n) => `00000000-0000-0000-0000-00000000000${n}`);

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon;
    create table public.private_chats (
      id uuid primary key, company_id uuid, instance_id uuid, jid text, phone text, name text, last_message_at timestamptz,
      last_message_preview text, tags uuid[] default '{}', created_at timestamptz default now(), closed_at timestamptz, assigned_to uuid);
    create table public.private_messages (id serial primary key, chat_id uuid, from_me boolean, sent_at timestamptz);
    create function public.can_use_private_chats() returns boolean language sql stable as $$ select true $$;
  `);
  await db.exec(MIGRATION);
  const ago = (d: number) => `now() - interval '${d} days'`;
  await db.exec(`
    insert into public.private_chats (id, company_id, instance_id, jid, name, last_message_at, created_at, closed_at, assigned_to) values
      ('${C1}', '${CO}', '${I1}', 'a@s.whatsapp.net', 'Parado 10 dias, cliente', ${ago(10)}, ${ago(40)}, null, null),
      ('${C2}', '${CO}', '${I1}', 'b@s.whatsapp.net', 'Parado 5 dias, equipe', ${ago(5)}, ${ago(40)}, null, '${ME}'),
      ('${C3}', '${CO}', '${I1}', 'c@s.whatsapp.net', 'Finalizada', ${ago(30)}, ${ago(40)}, now(), null),
      ('${C4}', '${CO}', '${I1}', 'd@s.whatsapp.net', 'Recente', ${ago(1)}, ${ago(40)}, null, null),
      ('${C5}', '${CO}', '${I1}', 'e@s.whatsapp.net', 'Nova sem mensagem', null, ${ago(20)}, null, null);
    insert into public.private_messages (chat_id, from_me, sent_at) values
      ('${C1}', true, ${ago(12)}), ('${C1}', false, ${ago(10)}),
      ('${C2}', false, ${ago(8)}), ('${C2}', true, ${ago(5)}),
      ('${C3}', false, ${ago(30)}), ('${C4}', false, ${ago(1)});
  `);
  return db;
}

test('lista só as abertas paradas há X dias, a mais parada primeiro, com quem falou por último', async () => {
  const db = await setup();
  const r7 = (await db.query<{ id: string; last_from_me: boolean | null }>('select id, last_from_me from public.private_idle_report(7)')).rows;
  assert.deepEqual(r7.map((r) => r.id), [C5, C1]);
  assert.equal(r7.find((r) => r.id === C1)!.last_from_me, false);
  assert.equal(r7.find((r) => r.id === C5)!.last_from_me, null);
  const r3 = (await db.query<{ id: string; last_from_me: boolean | null }>('select id, last_from_me from public.private_idle_report(3)')).rows;
  assert.deepEqual(r3.map((r) => r.id), [C5, C1, C2]);
  assert.equal(r3.find((r) => r.id === C2)!.last_from_me, true);
  // a finalizada e a recente nunca entram
  assert.ok(!r3.some((r) => r.id === C3 || r.id === C4));
});

test('o limite de linhas vale', async () => {
  const db = await setup();
  assert.equal((await db.query('select * from public.private_idle_report(1, 2)')).rows.length, 2);
});

const chat = (p: Partial<IdleChat>): IdleChat => ({
  id: 'x', name: null, phone: null, jid: 'x@s.whatsapp.net', instance_id: 'i', assigned_to: null, last_at: '2026-01-01T00:00:00Z',
  last_from_me: false, last_preview: null, tags: [], created_at: '2026-01-01T00:00:00Z', ...p,
});

test('dias da URL, quem falou por último e dias parados', () => {
  assert.equal(parseIdleDays('15'), 15);
  assert.equal(parseIdleDays('0'), 7);
  assert.equal(parseIdleDays('999'), 7);
  assert.equal(parseIdleDays('abc'), 7);
  assert.equal(parseIdleDays(undefined), 7);
  assert.equal(parseSpeaker('client'), 'client');
  assert.equal(parseSpeaker('x'), 'all');
  assert.equal(idleDays('2026-01-01T00:00:00Z', new Date('2026-01-11T12:00:00Z')), 10);
  assert.equal(idleDays('2026-02-01T00:00:00Z', new Date('2026-01-01T00:00:00Z')), 0);
  assert.equal(lastSpeakerLabel({ last_from_me: true }), 'Equipe');
  assert.equal(lastSpeakerLabel({ last_from_me: false }), 'Cliente');
  assert.equal(lastSpeakerLabel({ last_from_me: null }), 'Sem mensagens');
});

test('filtros por quem falou por último e por responsável', () => {
  const rows = [chat({ id: 'a', last_from_me: false }), chat({ id: 'b', last_from_me: true, assigned_to: 'u1' }), chat({ id: 'c', last_from_me: null })];
  assert.deepEqual(filterIdle(rows, { speaker: 'all', assignee: 'all' }).map((r) => r.id), ['a', 'b', 'c']);
  assert.deepEqual(filterIdle(rows, { speaker: 'client', assignee: 'all' }).map((r) => r.id), ['a']);
  assert.deepEqual(filterIdle(rows, { speaker: 'team', assignee: 'all' }).map((r) => r.id), ['b']);
  assert.deepEqual(filterIdle(rows, { speaker: 'all', assignee: 'none' }).map((r) => r.id), ['a', 'c']);
  assert.deepEqual(filterIdle(rows, { speaker: 'all', assignee: 'u1' }).map((r) => r.id), ['b']);
});

test('CSV com aspas escapadas e separador ponto e vírgula', () => {
  const csv = idleCsv([{ cliente: 'Ana "Silva"', telefone: '(11) 9', responsavel: 'Sem responsável', numero: 'Principal', ultima: '01/01/2026', dias: 10, falou: 'Cliente', previa: 'oi; tudo bem?' }]);
  const lines = csv.replace('﻿', '').split('\r\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[1].startsWith('"Ana ""Silva""";"(11) 9"'));
  assert.ok(lines[1].includes('"oi; tudo bem?"'));
});
