// 0215: aviso das telas por Broadcast (gatilho que chama realtime.send com só a tabela e a operação).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(new URL('../../../supabase/migrations/0215_app_broadcast.sql', import.meta.url), 'utf8');
const CO = '00000000-0000-0000-0000-0000000000c1';
const OTHER = '00000000-0000-0000-0000-0000000000c2';

async function setup(withRealtime = true, failing = false) {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon;
    create function public.is_active_user() returns boolean language sql as $$ select true $$;
    create function public.current_company_id() returns uuid language sql as $$ select '${CO}'::uuid $$;
    create table public.alerts (id serial primary key, company_id uuid, title text);
    create table public.groups (id serial primary key, company_id uuid, name text, pending int default 0);
    create table public.app_settings (company_id uuid primary key, timezone text);
    create table public.company_indicators (company_id uuid, key text, enabled boolean);
    create table public.company_indicator_blocks (company_id uuid, key text, enabled boolean);
    create table public.holidays (company_id uuid, day date);
    create table public.demands (id serial primary key, company_id uuid, title text);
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

const sent = async (db: PGlite) =>
  (await db.query<{ payload: Record<string, unknown>; topic: string; event: string; private: boolean }>('select * from realtime.sent order by payload::text')).rows;

test('cada mudança avisa a empresa no canal privado app:<empresa>, só com a tabela e a operação', async () => {
  const db = await setup();
  await db.query("insert into public.alerts (company_id, title) values ($1, 'a')", [CO]);
  await db.query("insert into public.groups (company_id, name) values ($1, 'g')", [CO]); // groups só avisa em UPDATE
  await db.query("update public.groups set pending = 1");
  await db.query("insert into public.demands (company_id, title) values ($1, 'd')", [CO]);
  await db.query("insert into public.holidays values ($1, '2026-12-25')", [CO]);
  await db.query("insert into public.company_indicators values ($1, 'k', true)", [CO]);
  await db.query("insert into public.company_indicator_blocks values ($1, 'b', true)", [CO]);
  const rows = await sent(db);
  assert.deepEqual(
    rows.map((r) => `${r.payload.table}:${r.payload.op}`).sort(),
    ['alerts:INSERT', 'company_indicator_blocks:INSERT', 'company_indicators:INSERT', 'demands:INSERT', 'groups:UPDATE', 'holidays:INSERT'],
  );
  for (const r of rows) {
    assert.equal(r.topic, `app:${CO}`);
    assert.equal(r.event, 'chg');
    assert.equal(r.private, true);
    assert.deepEqual(Object.keys(r.payload).sort(), ['op', 'table']); // nenhum dado da linha vai no aviso
  }
});

test('a empresa certa recebe: cada linha avisa o próprio canal', async () => {
  const db = await setup();
  await db.query("insert into public.alerts (company_id, title) values ($1, 'a'), ($2, 'b')", [CO, OTHER]);
  assert.deepEqual((await sent(db)).map((r) => r.topic).sort(), [`app:${CO}`, `app:${OTHER}`].sort());
});

test('atualização que não muda nada não avisa (o worker regrava a mesma linha)', async () => {
  const db = await setup();
  await db.query("insert into public.groups (company_id, name) values ($1, 'g')", [CO]);
  await db.query("update public.groups set name = 'g', pending = 0");
  assert.equal((await sent(db)).length, 0);
  await db.query("update public.groups set pending = 2");
  assert.equal((await sent(db)).length, 1);
});

test('exclusão avisa; app_settings avisa só em UPDATE', async () => {
  const db = await setup();
  await db.query("insert into public.demands (company_id, title) values ($1, 'd')", [CO]);
  await db.query("delete from public.demands");
  await db.query("insert into public.app_settings values ($1, 'UTC')", [CO]);
  await db.query("update public.app_settings set timezone = 'America/Sao_Paulo'");
  const ops = (await sent(db)).map((r) => `${r.payload.table}:${r.payload.op}`).sort();
  assert.deepEqual(ops, ['app_settings:UPDATE', 'demands:DELETE', 'demands:INSERT']);
});

test('falha do realtime nunca atrapalha a gravação', async () => {
  const db = await setup(true, true);
  await db.query("insert into public.alerts (company_id, title) values ($1, 'a')", [CO]);
  assert.equal(((await db.query<{ n: number }>('select count(*)::int as n from public.alerts')).rows[0]).n, 1);
});

test('sem realtime.send no projeto a migração não quebra nem cria gatilhos', async () => {
  const db = await setup(false);
  await db.query("insert into public.alerts (company_id, title) values ($1, 'a')", [CO]);
  const n = (await db.query<{ n: number }>("select count(*)::int as n from pg_trigger where tgname like '%app_broadcast'")).rows[0].n;
  assert.equal(n, 0);
});

test('a migração pode rodar de novo', async () => {
  const db = await setup();
  await db.exec(MIGRATION);
  await db.query("insert into public.alerts (company_id, title) values ($1, 'a')", [CO]);
  assert.equal((await sent(db)).length, 1);
});
