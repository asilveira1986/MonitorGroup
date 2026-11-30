// messages_by_period (0198): mensagens recebidas e enviadas por dia ou por hora, no fuso da empresa.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(new URL('../../../supabase/migrations/0198_messages_by_period.sql', import.meta.url), 'utf8');
const CO = '00000000-0000-0000-0000-0000000000c1';
const G1 = '00000000-0000-0000-0000-0000000000a1';
const G2 = '00000000-0000-0000-0000-0000000000a2';
const G3 = '00000000-0000-0000-0000-0000000000a3'; // não monitorado
const C1 = '00000000-0000-0000-0000-0000000000b1';
const C2 = '00000000-0000-0000-0000-0000000000b2';
const U1 = '00000000-0000-0000-0000-0000000000e1';

type Row = { at: string; received: number; sent: number };

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon;
    create function public.current_company_id() returns uuid language sql as $$ select '${CO}'::uuid $$;
    create function public.is_technical_message_type(t text) returns boolean language sql immutable as $$ select t in ('reaction', 'protocol') $$;
    create table public.app_settings (company_id uuid, timezone text);
    insert into public.app_settings values ('${CO}', 'America/Sao_Paulo');
    create table public.groups (id uuid primary key, monitored boolean, removed_at timestamptz);
    insert into public.groups values ('${G1}', true, null), ('${G2}', true, null), ('${G3}', false, null);
    create table public.messages (id uuid primary key default gen_random_uuid(), group_id uuid, from_team boolean, message_type text default 'text', sent_at timestamptz, deleted_at timestamptz, hidden_at timestamptz);
    create table public.private_chats (id uuid primary key, assigned_to uuid);
    insert into public.private_chats values ('${C1}', '${U1}'), ('${C2}', null);
    create table public.private_messages (id uuid primary key default gen_random_uuid(), chat_id uuid, from_me boolean, message_type text default 'text', sent_at timestamptz, deleted_at timestamptz, hidden_at timestamptz);
    -- grupos (horário de Brasília = UTC-3): 03/11 às 09h (cliente x2, equipe x1) e 12h (cliente), 04/11 às 08h (equipe)
    insert into public.messages (group_id, from_team, sent_at) values
      ('${G1}', false, '2026-11-03T12:05:00Z'), ('${G1}', false, '2026-11-03T12:30:00Z'), ('${G1}', true, '2026-11-03T12:40:00Z'),
      ('${G2}', false, '2026-11-03T15:10:00Z'), ('${G2}', true, '2026-11-04T11:00:00Z');
    -- fora da conta: grupo não monitorado, reação, apagada, oculta, e uma antes do período
    insert into public.messages (group_id, from_team, sent_at, message_type, deleted_at, hidden_at) values
      ('${G3}', false, '2026-11-03T12:10:00Z', 'text', null, null),
      ('${G1}', false, '2026-11-03T12:10:00Z', 'reaction', null, null),
      ('${G1}', false, '2026-11-03T12:10:00Z', 'text', '2026-11-03T13:00:00Z', null),
      ('${G1}', false, '2026-11-03T12:10:00Z', 'text', null, '2026-11-03T13:00:00Z'),
      ('${G1}', false, '2026-10-01T12:10:00Z', 'text', null, null);
    insert into public.private_messages (chat_id, from_me, sent_at) values
      ('${C1}', false, '2026-11-03T12:05:00Z'), ('${C1}', true, '2026-11-03T12:06:00Z'), ('${C2}', false, '2026-11-03T12:07:00Z'),
      ('${C2}', false, '2026-11-04T02:30:00Z'); -- 03/11 23h30 em Brasília
  `);
  await db.exec(MIGRATION);
  return db;
}

const call = async (db: PGlite, args: { group?: string | null; origin?: string; bucket?: string; user?: string | null }) =>
  (
    await db.query<{ r: { bucket: string; timezone: string; rows: Row[] } }>(
      `select public.messages_by_period('2026-11-03T03:00:00Z', '2026-11-05T03:00:00Z', $1, $2, $3, $4) as r`,
      [args.group ?? null, args.origin ?? 'grupos', args.bucket ?? 'day', args.user ?? null],
    )
  ).rows[0].r;

test('grupos por dia: recebidas (cliente) e enviadas (equipe) no fuso da empresa, sem o que não conta', async () => {
  const db = await setup();
  const r = await call(db, {});
  assert.equal(r.bucket, 'day');
  assert.equal(r.timezone, 'America/Sao_Paulo');
  assert.deepEqual(r.rows, [
    { at: '2026-11-03T00:00', received: 3, sent: 1 },
    { at: '2026-11-04T00:00', received: 0, sent: 1 },
  ]);
});

test('grupos por hora e filtro de grupo', async () => {
  const db = await setup();
  const byHour = await call(db, { bucket: 'hour' });
  assert.deepEqual(byHour.rows, [
    { at: '2026-11-03T09:00', received: 2, sent: 1 },
    { at: '2026-11-03T12:00', received: 1, sent: 0 },
    { at: '2026-11-04T08:00', received: 0, sent: 1 },
  ]);
  const g2 = await call(db, { group: G2 });
  assert.deepEqual(g2.rows, [
    { at: '2026-11-03T00:00', received: 1, sent: 0 },
    { at: '2026-11-04T00:00', received: 0, sent: 1 },
  ]);
});

test('privadas: recebidas e enviadas por dia (a meia-noite é a do fuso) e filtro por usuário responsável', async () => {
  const db = await setup();
  const all = await call(db, { origin: 'privado' });
  assert.deepEqual(all.rows, [{ at: '2026-11-03T00:00', received: 3, sent: 1 }]);
  const mine = await call(db, { origin: 'privado', user: U1 });
  assert.deepEqual(mine.rows, [{ at: '2026-11-03T00:00', received: 1, sent: 1 }]);
});

test('período sem mensagens: lista vazia', async () => {
  const db = await setup();
  const r = (await db.query<{ r: { rows: Row[] } }>(`select public.messages_by_period('2025-01-01T03:00:00Z', '2025-01-02T03:00:00Z') as r`)).rows[0].r;
  assert.deepEqual(r.rows, []);
});
