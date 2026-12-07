// 0228: um usuário da empresa A não lê nem altera nada da empresa B pelas funções que ignoram a RLS.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(new URL('../../../supabase/migrations/0228_company_isolation_fixes.sql', import.meta.url), 'utf8');
const A = '00000000-0000-0000-0000-0000000000a1';
const B = '00000000-0000-0000-0000-0000000000b1';
const UA = '00000000-0000-0000-0000-00000000aaa1';
const UB = '00000000-0000-0000-0000-00000000bbb1';
const GA = '00000000-0000-0000-0000-0000000a0001';
const GB = '00000000-0000-0000-0000-0000000b0001';
const DA = '00000000-0000-0000-0000-000000da0001';
const DB = '00000000-0000-0000-0000-000000db0001';
const MA = '00000000-0000-0000-0000-00000ea00001';
const MB = '00000000-0000-0000-0000-00000eb00001';
const OA = '00000000-0000-0000-0000-0000000a0e01';
const OB = '00000000-0000-0000-0000-0000000b0e01';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.role() returns text language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'authenticated') $$;
    create table public.profiles (id uuid primary key, company_id uuid, active boolean default true);
    create table public.groups (id uuid primary key, company_id uuid);
    create table public.messages (id uuid primary key, group_id uuid, demand_id uuid);
    create table public.demands (
      id uuid primary key, company_id uuid, group_id uuid, status text default 'aberta', assignee_id uuid, promised_at timestamptz,
      description text default 'd', type text, delivered_at timestamptz, confirmed_at timestamptz, confirmation_message_id uuid,
      reopened_count int default 0, followups_count int default 0, updated_at timestamptz);
    create table public.outgoing_messages (id uuid primary key, company_id uuid, status text, error text, created_at timestamptz default now());
    create table public.team_members (id uuid primary key, name text);
    create table public.worker_status (id text primary key, last_seen_at timestamptz default now(), whatsapp_version text, version text, info jsonb default '{}');
    create policy worker_status_read on public.worker_status for select using (true);
    grant select on public.worker_status to authenticated;
    create function public.current_company_id() returns uuid language sql stable as $$
      select company_id from public.profiles where id = auth.uid() $$;
    create function public.is_active_user() returns boolean language sql stable as $$
      select exists (select 1 from public.profiles where id = auth.uid() and active) $$;
    create function public.can_manage_demands() returns boolean language sql stable as $$
      select public.is_active_user() or auth.role() = 'service_role' $$;
    create function public.can_reply() returns boolean language sql stable as $$ select public.is_active_user() $$;
    create function public.demand_event(d uuid, t text, a text, b text, m uuid, actor text) returns void language sql as $$ select 1 $$;
  `);
  await db.exec(MIGRATION);
  await db.query(`insert into public.profiles values ($1, $3), ($2, $4)`, [UA, UB, A, B]);
  await db.query(`insert into public.groups values ($1, $3), ($2, $4)`, [GA, GB, A, B]);
  await db.query(`insert into public.demands (id, company_id, group_id) values ($1, $3, $5), ($2, $4, $6)`, [DA, DB, A, B, GA, GB]);
  await db.query(`insert into public.messages values ($1, $3), ($2, $4)`, [MA, MB, GA, GB]);
  await db.query(`insert into public.outgoing_messages (id, company_id, status) values ($1, $3, 'failed'), ($2, $4, 'failed')`, [OA, OB, A, B]);
  await db.query(
    `insert into public.worker_status (id, version, info) values ('main', '1', $1::jsonb), ('standby', '1', '{"host":"h2"}'), ('outro', '1', '{}')`,
    [JSON.stringify({ host: 'h1', followup: { rules: 3 }, push: { status: 'ok' }, sessions: [{ instanceId: 'x', user: '5511999990000:1@s.whatsapp.net' }] })],
  );
  return db;
}

async function as<T>(db: PGlite, user: string | null, fn: () => Promise<T>, role = 'authenticated'): Promise<T> {
  await db.exec(`set role ${role}; select set_config('request.jwt.claim.sub', '${user ?? ''}', false); select set_config('request.jwt.claim.role', '${role}', false)`);
  try {
    return await fn();
  } finally {
    await db.exec('reset role');
  }
}

test('worker_status: o painel lê pela função, sem a lista de sessões; a tabela direta fica fechada', async () => {
  const db = await setup();
  await as(db, UA, async () => {
    const r = await db.query<{ id: string; info: Record<string, unknown> }>('select * from public.worker_status_view() order by id');
    assert.deepEqual(r.rows.map((x) => x.id), ['main', 'standby']);
    assert.equal(r.rows[0].info.host, 'h1');
    assert.deepEqual(r.rows[0].info.followup, { rules: 3 });
    assert.equal('sessions' in r.rows[0].info, false);
    await assert.rejects(db.query('select * from public.worker_status'), /permission denied/);
  });
  // quem não é usuário ativo não recebe nada
  await as(db, '00000000-0000-0000-0000-0000000000ff', async () => {
    assert.equal((await db.query('select * from public.worker_status_view()')).rows.length, 0);
  });
});

test('update_demand: a empresa A altera a própria demanda e não alcança a da B', async () => {
  const db = await setup();
  await as(db, UA, async () => {
    const ok = await db.query<{ status: string }>(`select * from public.update_demand($1, '{"status":"em_andamento"}'::jsonb)`, [DA]);
    assert.equal(ok.rows[0].status, 'em_andamento');
    await assert.rejects(db.query(`select * from public.update_demand($1, '{"status":"entregue"}'::jsonb)`, [DB]), /Demanda não encontrada/);
    // a mensagem de outra empresa também não é ligada à demanda
    await db.query(`select * from public.update_demand($1, '{"status":"em_andamento"}'::jsonb, $2)`, [DA, MB]);
  });
  const st = await db.query<{ id: string; status: string }>('select id, status from public.demands order by id');
  assert.equal(st.rows.find((r) => r.id === DB)?.status, 'aberta');
  const msgs = await db.query<{ id: string; demand_id: string | null }>('select id, demand_id from public.messages');
  assert.equal(msgs.rows.find((r) => r.id === MB)?.demand_id, null);
});

test('register_demand_followup: só a demanda da própria empresa', async () => {
  const db = await setup();
  await as(db, UB, async () => {
    const ok = await db.query<{ followups_count: number }>('select * from public.register_demand_followup($1)', [DB]);
    assert.equal(ok.rows[0].followups_count, 1);
    await assert.rejects(db.query('select * from public.register_demand_followup($1)', [DA]), /Demanda não encontrada/);
  });
  assert.equal((await db.query<{ followups_count: number }>('select followups_count from public.demands where id = $1', [DA])).rows[0].followups_count, 0);
});

test('retry_group_message: reenvia só a mensagem da própria empresa', async () => {
  const db = await setup();
  await as(db, UA, async () => {
    await db.query('select public.retry_group_message($1)', [OA]);
    await db.query('select public.retry_group_message($1)', [OB]);
  });
  const st = await db.query<{ id: string; status: string }>('select id, status from public.outgoing_messages');
  assert.equal(st.rows.find((r) => r.id === OA)?.status, 'pending');
  assert.equal(st.rows.find((r) => r.id === OB)?.status, 'failed');
});

test('o worker (service_role) continua alcançando qualquer empresa', async () => {
  const db = await setup();
  await as(
    db,
    null,
    async () => {
      const a = await db.query<{ status: string }>(`select * from public.update_demand($1, '{"status":"entregue"}'::jsonb)`, [DA]);
      const b = await db.query<{ status: string }>(`select * from public.update_demand($1, '{"status":"entregue"}'::jsonb)`, [DB]);
      assert.equal(a.rows[0].status, 'entregue');
      assert.equal(b.rows[0].status, 'entregue');
      assert.equal((await db.query<{ followups_count: number }>('select * from public.register_demand_followup($1)', [DB])).rows[0].followups_count, 1);
    },
    'service_role',
  );
});
