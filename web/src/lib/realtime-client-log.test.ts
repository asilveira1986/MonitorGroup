// 0204: registro das quedas do tempo real.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(new URL('../../../supabase/migrations/0204_realtime_client_log.sql', import.meta.url), 'utf8');
const CO = '00000000-0000-0000-0000-0000000000c1';
const U1 = '00000000-0000-0000-0000-0000000000e1';

async function setup(admin = true) {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon;
    create function public.current_company_id() returns uuid language sql as $$ select '${CO}'::uuid $$;
    create function public.is_admin() returns boolean language sql as $$ select ${admin} $$;
    create schema if not exists auth;
    create function auth.uid() returns uuid language sql as $$ select '${U1}'::uuid $$;
  `);
  await db.exec(MIGRATION);
  return db;
}

test('grava as quedas, ignora evento inválido e o administrador vê o resumo por canal', async () => {
  const db = await setup();
  await db.query("select public.log_realtime_event('private-chat-00000000-0000-0000-0000-0000000000a1', 'closed')");
  await db.query("select public.log_realtime_event('private-chats', 'recovered', null, 4000)");
  await db.query("select public.log_realtime_event('private-chats', 'recovered', null, 2000)");
  await db.query("select public.log_realtime_event('private-chats', 'qualquer-coisa')"); // fora da lista: ignorado
  const total = await db.query<{ n: number }>('select count(*)::int as n from public.realtime_client_log');
  assert.equal(total.rows[0].n, 3);
  const stats = await db.query<{ event: string; channel: string; n: number; avg_down_ms: number; max_down_ms: number }>('select * from public.realtime_client_log_stats(24)');
  const rec = stats.rows.find((r) => r.event === 'recovered');
  assert.deepEqual([rec?.channel, rec?.n, rec?.avg_down_ms, rec?.max_down_ms], ['private-chats', 2, 3000, 4000]);
});

test('só administrador vê o resumo', async () => {
  const db = await setup(false);
  await assert.rejects(db.query('select * from public.realtime_client_log_stats(24)'), /Só administradores/);
});
