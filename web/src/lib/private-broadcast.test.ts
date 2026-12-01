// 0205: aviso das conversas privadas por Broadcast (gatilho que chama realtime.send).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(new URL('../../../supabase/migrations/0205_private_broadcast.sql', import.meta.url), 'utf8');
const CO = '00000000-0000-0000-0000-0000000000c1';
const CHAT = '00000000-0000-0000-0000-0000000000b1';

async function setup(withRealtime = true, failing = false) {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon;
    create function public.can_use_private_chats() returns boolean language sql as $$ select true $$;
    create function public.current_company_id() returns uuid language sql as $$ select '${CO}'::uuid $$;
    create table public.private_chats (id uuid primary key, company_id uuid, name text);
    create table public.private_messages (id uuid primary key default gen_random_uuid(), chat_id uuid, company_id uuid, body text, wa_status int, sent_at timestamptz);
    create table public.private_outgoing (id uuid primary key default gen_random_uuid(), chat_id uuid, company_id uuid, status text);
    create table public.private_reactions (id uuid primary key default gen_random_uuid(), chat_id uuid, company_id uuid, emoji text);
  `);
  if (withRealtime) {
    await db.exec(`
      create schema realtime;
      create table realtime.messages (extension text);
      create table realtime.sent (payload jsonb, event text, topic text, private boolean);
      create function realtime.topic() returns text language sql as $$ select 'x' $$;
      create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void language plpgsql as $$
      begin
        ${failing ? "raise exception 'realtime fora do ar';" : 'insert into realtime.sent values (payload, event, topic, private);'}
      end $$;
    `);
  }
  await db.exec(MIGRATION);
  return db;
}

const sent = async (db: PGlite) => (await db.query<{ payload: { table: string; op: string; row: Record<string, unknown> }; topic: string; event: string; private: boolean }>('select * from realtime.sent order by 1::text')).rows;

test('mensagem nova avisa a empresa pelo canal privado, com a linha inteira', async () => {
  const db = await setup();
  await db.query("insert into public.private_chats values ($1, $2, 'Cliente')", [CHAT, CO]);
  await db.query("insert into public.private_messages (chat_id, company_id, body, sent_at) values ($1, $2, 'oi', now())", [CHAT, CO]);
  await db.query("update public.private_messages set wa_status = 3 where body = 'oi'");
  const rows = await sent(db);
  const msg = rows.filter((r) => r.payload.table === 'private_messages');
  assert.deepEqual(msg.map((r) => r.payload.op).sort(), ['INSERT', 'UPDATE']);
  assert.equal(msg[0].topic, `private:${CO}`);
  assert.equal(msg[0].event, 'chg');
  assert.equal(msg[0].private, true);
  assert.equal(msg.find((r) => r.payload.op === 'UPDATE')?.payload.row.wa_status, 3);
  assert.ok(rows.some((r) => r.payload.table === 'private_chats' && r.payload.op === 'INSERT'));
});

test('mensagem antiga (importação de histórico) não gera aviso; atualização de mensagem de ontem gera', async () => {
  const db = await setup();
  await db.query("insert into public.private_messages (chat_id, company_id, body, sent_at) values ($1, $2, 'velha', now() - interval '2 hours')", [CHAT, CO]);
  assert.equal((await sent(db)).length, 0);
  await db.query("insert into public.private_messages (chat_id, company_id, body, sent_at) values ($1, $2, 'ontem', now() - interval '20 hours')", [CHAT, CO]);
  assert.equal((await sent(db)).length, 0);
  await db.query("update public.private_messages set wa_status = 4 where body = 'ontem'");
  assert.equal((await sent(db)).length, 1);
  await db.query("update public.private_messages set wa_status = 4 where body = 'velha'"); // atualização de mensagem de 2 h: ainda é do último dia
  assert.equal((await sent(db)).length, 2);
});

test('falha do realtime não impede a gravação; sem realtime.send a migração só avisa', async () => {
  const failing = await setup(true, true);
  await failing.query("insert into public.private_messages (chat_id, company_id, body, sent_at) values ($1, $2, 'ok', now())", [CHAT, CO]);
  const n = await failing.query<{ n: number }>('select count(*)::int as n from public.private_messages');
  assert.equal(n.rows[0].n, 1);
  const without = await setup(false);
  await without.query("insert into public.private_messages (chat_id, company_id, body, sent_at) values ($1, $2, 'ok', now())", [CHAT, CO]);
});
