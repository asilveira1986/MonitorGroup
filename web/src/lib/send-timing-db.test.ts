// 0203: medição do atraso no envio (report_private_send_timing e private_send_timing_stats).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(new URL('../../../supabase/migrations/0203_send_timing.sql', import.meta.url), 'utf8');
const CO = '00000000-0000-0000-0000-0000000000c1';
const ME = '00000000-0000-0000-0000-0000000000e1';
const OTHER = '00000000-0000-0000-0000-0000000000e2';

async function setup(admin = true) {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon;
    create function public.current_company_id() returns uuid language sql as $$ select '${CO}'::uuid $$;
    create function public.is_admin() returns boolean language sql as $$ select ${admin} $$;
    create schema if not exists auth;
    create function auth.uid() returns uuid language sql as $$ select '${ME}'::uuid $$;
    create table public.private_outgoing (id uuid primary key default gen_random_uuid(), company_id uuid, created_by uuid,
      message_type text default 'text', created_at timestamptz default now(), sent_at timestamptz);
  `);
  await db.exec(MIGRATION);
  return db;
}

test('o navegador informa os tempos só do próprio envio e a estatística junta as etapas', async () => {
  const db = await setup();
  const mine = await db.query<{ id: string }>(
    `insert into public.private_outgoing (company_id, created_by, created_at, sent_at, picked_at) values ('${CO}', '${ME}', now() - interval '10 seconds', now() - interval '8 seconds', now() - interval '9 seconds') returning id`,
  );
  const theirs = await db.query<{ id: string }>(`insert into public.private_outgoing (company_id, created_by) values ('${CO}', '${OTHER}') returning id`);
  await db.query('select public.report_private_send_timing($1, 300, 2500)', [mine.rows[0].id]);
  await db.query('select public.report_private_send_timing($1, 300, 2500)', [theirs.rows[0].id]);
  const stats = await db.query<{ stage: string; n: number; avg_ms: number }>('select stage, n, avg_ms from public.private_send_timing_stats(24)');
  const by = new Map(stats.rows.map((r) => [r.stage, r]));
  assert.deepEqual([...by.keys()], ['servidor', 'fila', 'whatsapp', 'total']);
  assert.equal(by.get('servidor')?.avg_ms, 300);
  assert.equal(by.get('total')?.n, 1); // o envio de outra pessoa não foi alterado
  assert.equal(by.get('fila')?.avg_ms, 1000);
  assert.equal(by.get('whatsapp')?.avg_ms, 1000);
});

test('só administrador vê a estatística', async () => {
  const db = await setup(false);
  await assert.rejects(db.query('select * from public.private_send_timing_stats(24)'), /Só administradores/);
});
