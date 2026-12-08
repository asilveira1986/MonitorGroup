// 0231: mensagem do cliente apagada não deixa o grupo aguardando resposta.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(new URL('../../../supabase/migrations/0231_deleted_client_message_not_pending.sql', import.meta.url), 'utf8');
const G = '00000000-0000-0000-0000-0000000000a1';
const ids = Array.from({ length: 5 }, (_, i) => `00000000-0000-0000-0000-00000000000${i + 1}`);

async function setup(rows: { from_team: boolean; opens: boolean; at: string; deleted?: boolean }[]) {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.groups (
      id uuid primary key, pending_since timestamptz, pending_message_id uuid, pending_count int default 0, last_message_at timestamptz,
      last_client_message_at timestamptz, last_team_message_at timestamptz, closed_at timestamptz, conversation_started_at timestamptz,
      last_message_preview text);
    create table public.messages (
      id uuid primary key, group_id uuid, from_team boolean, opens_pending boolean default true, sent_at timestamptz,
      created_at timestamptz default now(), response_time_seconds int, answered_message_id uuid, closes_conversation boolean default false,
      ignored_as_last boolean default false, deleted_at timestamptz, sender_name text, body text, message_type text default 'conversation');
    insert into public.groups (id) values ('${G}');
  `);
  for (const [i, r] of rows.entries()) {
    await db.query(
      `insert into public.messages (id, group_id, from_team, opens_pending, sent_at, deleted_at, body) values ($1, $2, $3, $4, $5, $6, 'x')`,
      [ids[i], G, r.from_team, r.opens, r.at, r.deleted ? '2026-01-01T20:00:00Z' : null],
    );
  }
  await db.exec(MIGRATION);
  return db;
}
const group = async (db: PGlite) =>
  (await db.query<{ pending_since: string | null; pending_count: number }>('select pending_since, pending_count from public.groups where id = $1', [G])).rows[0];

test('o cliente escreve depois da equipe e apaga: o grupo volta a não ter pendência', async () => {
  // a migration já refaz os grupos pendentes por mensagem apagada; aqui o grupo começa pendente de propósito
  const db = await setup([
    { from_team: false, opens: true, at: '2026-01-01T09:55:00Z' },
    { from_team: true, opens: true, at: '2026-01-01T09:56:00Z' },
    { from_team: false, opens: true, at: '2026-01-01T18:19:00Z' },
  ]);
  await db.query('select public.rebuild_group_state($1, $2)', [G, '1970-01-01T00:00:00Z']);
  assert.equal((await group(db)).pending_count, 1); // antes de apagar: pendente
  await db.query('update public.messages set deleted_at = now() where id = $1', [ids[2]]); // o gatilho refaz o estado
  const g = await group(db);
  assert.equal(g.pending_since, null);
  assert.equal(g.pending_count, 0);
});

test('apagar uma mensagem do cliente não tira a pendência de outra que continua sem resposta', async () => {
  const db = await setup([
    { from_team: false, opens: true, at: '2026-01-01T09:55:00Z' },
    { from_team: false, opens: true, at: '2026-01-01T18:19:00Z' },
  ]);
  await db.query('select public.rebuild_group_state($1, $2)', [G, '1970-01-01T00:00:00Z']);
  assert.equal((await group(db)).pending_count, 2);
  await db.query('update public.messages set deleted_at = now() where id = $1', [ids[1]]);
  const g = await group(db);
  assert.equal(g.pending_count, 1);
  assert.equal(new Date(g.pending_since!).toISOString(), '2026-01-01T09:55:00.000Z');
});

test('mensagem apagada da equipe não dispara a refação', async () => {
  const db = await setup([
    { from_team: false, opens: true, at: '2026-01-01T09:55:00Z' },
    { from_team: true, opens: true, at: '2026-01-01T09:56:00Z' },
  ]);
  await db.query('select public.rebuild_group_state($1, $2)', [G, '1970-01-01T00:00:00Z']);
  await db.query('update public.groups set pending_count = 7');
  await db.query('update public.messages set deleted_at = now() where id = $1', [ids[1]]);
  assert.equal((await group(db)).pending_count, 7); // o gatilho só vale para mensagem do cliente
});

test('a migration conserta o grupo que já estava pendente por causa de uma mensagem apagada', async () => {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table public.groups (
      id uuid primary key, pending_since timestamptz, pending_message_id uuid, pending_count int default 0, last_message_at timestamptz,
      last_client_message_at timestamptz, last_team_message_at timestamptz, closed_at timestamptz, conversation_started_at timestamptz,
      last_message_preview text);
    create table public.messages (
      id uuid primary key, group_id uuid, from_team boolean, opens_pending boolean default true, sent_at timestamptz,
      created_at timestamptz default now(), response_time_seconds int, answered_message_id uuid, closes_conversation boolean default false,
      ignored_as_last boolean default false, deleted_at timestamptz, sender_name text, body text, message_type text default 'conversation');
    insert into public.groups (id, pending_since, pending_count) values ('${G}', '2026-01-01T18:19:00Z', 1);
    insert into public.messages (id, group_id, from_team, sent_at) values ('${ids[0]}', '${G}', true, '2026-01-01T09:56:00Z');
    insert into public.messages (id, group_id, from_team, sent_at, deleted_at) values ('${ids[1]}', '${G}', false, '2026-01-01T18:19:00Z', now());
  `);
  await db.exec(MIGRATION);
  assert.equal((await group(db)).pending_since, null);
});
