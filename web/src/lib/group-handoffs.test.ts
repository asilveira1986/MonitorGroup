// 0236: encaminhar a conversa para outro setor: o destino vê e responde enquanto o encaminhamento está aberto.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(new URL('../../../supabase/migrations/0236_group_handoffs.sql', import.meta.url), 'utf8');
const MIGRATION_EVENT = readFileSync(new URL('../../../supabase/migrations/0237_handoff_in_conversation.sql', import.meta.url), 'utf8');
const C = '00000000-0000-0000-0000-0000000000c1';
const CIVEL = '00000000-0000-0000-0000-00000000c001';
const TRAB = '00000000-0000-0000-0000-00000000f001';
const UC = '00000000-0000-0000-0000-00000000aaa1'; // do Cível
const UT = '00000000-0000-0000-0000-00000000bbb1'; // do Trabalhista
const G = '00000000-0000-0000-0000-0000000a0001';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create table public.companies (id uuid primary key);
    create table public.profiles (id uuid primary key, company_id uuid, active boolean default true, role text default 'agent', platform_admin boolean default false, full_name text, email text);
    create table public.sectors (id uuid primary key, company_id uuid, name text, can_reply boolean default true, can_manage_demands boolean default true, can_handle_alerts boolean default true);
    create table public.sector_members (sector_id uuid, user_id uuid);
    create table public.groups (id uuid primary key, company_id uuid, name text, sector_id uuid);
    create table public.messages (id uuid primary key, group_id uuid);
    create table public.group_events (id uuid primary key default gen_random_uuid(), company_id uuid, group_id uuid, type text not null check (type in ('added', 'joined', 'removed', 'left')), people jsonb not null default '[]', actor jsonb, created_at timestamptz not null default now());
    create table public.outgoing_messages (id uuid primary key, group_id uuid, created_by uuid);
    create function public.current_company_id() returns uuid language sql stable as $$ select company_id from public.profiles where id = auth.uid() $$;
    create function public.is_active_user() returns boolean language sql stable as $$ select true $$;
    create function public.can_write() returns boolean language sql stable as $$ select true $$;
    create function public.is_admin() returns boolean language sql stable as $$ select false $$;
    create function public.is_platform_admin() returns boolean language sql stable as $$ select false $$;
    create function public.in_general_sector() returns boolean language sql stable as $$ select false $$;
    create function public.general_sector_id(c uuid) returns uuid language sql stable as $$ select null::uuid $$;
    create function public.my_responsible_group_ids() returns uuid[] language sql stable as $$ select '{}'::uuid[] $$;
    create function public.visible_group_ids() returns uuid[] language sql stable as $$ select '{}'::uuid[] $$;
    create function public.has_group_permission(p_group_id uuid, p_permission text) returns boolean language sql stable as $$ select false $$;
    create function public.my_permissions() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
    create function public.queue_push(a uuid, b text, c text, d text, e text, f text, g uuid, h uuid[], i text, j text) returns void language sql as $$ select 1 $$;
    insert into public.companies values ('${C}');
    insert into public.profiles (id, company_id, full_name) values ('${UC}', '${C}', 'Ana Cível'), ('${UT}', '${C}', 'Bia Trab');
    insert into public.sectors values ('${CIVEL}', '${C}', 'Cível'), ('${TRAB}', '${C}', 'Trabalhista');
    insert into public.sector_members values ('${CIVEL}', '${UC}'), ('${TRAB}', '${UT}');
    insert into public.groups values ('${G}', '${C}', 'Cliente X', '${CIVEL}');
  `);
  await db.exec(MIGRATION);
  await db.exec(MIGRATION_EVENT);
  return db;
}
const as = async (db: PGlite, user: string, sql: string) => {
  await db.exec(`set request.jwt.claim.sub = '${user}'`);
  return db.query(sql);
};

test('antes de encaminhar, o Trabalhista não vê nem responde o grupo do Cível', async () => {
  const db = await setup();
  const v = await as(db, UT, 'select public.visible_group_ids() as ids, public.has_group_permission(\'' + G + '\', \'reply\') as reply');
  assert.deepEqual((v.rows[0] as { ids: string[] }).ids, []);
  assert.equal((v.rows[0] as { reply: boolean }).reply, false);
});

test('encaminhado: o Trabalhista vê, responde e tem o grupo em reply_groups; o Cível continua vendo', async () => {
  const db = await setup();
  await as(db, UC, `select public.create_group_handoff('${G}', '${TRAB}', 'Tem verba trabalhista')`);
  const t = await as(db, UT, `select public.visible_group_ids() as ids, public.has_group_permission('${G}', 'reply') as reply, public.has_group_permission('${G}', 'demands') as demands, public.my_permissions() as p`);
  const r = t.rows[0] as { ids: string[]; reply: boolean; demands: boolean; p: { reply_groups: string[] } };
  assert.deepEqual(r.ids, [G]);
  assert.equal(r.reply, true);
  assert.equal(r.demands, false);
  assert.deepEqual(r.p.reply_groups, [G]);
  const c = await as(db, UC, 'select public.visible_group_ids() as ids');
  assert.deepEqual((c.rows[0] as { ids: string[] }).ids, [G]);
});

test('concluir tira o acesso do setor de destino', async () => {
  const db = await setup();
  const id = (await as(db, UC, `select public.create_group_handoff('${G}', '${TRAB}', 'Recado') as id`)).rows[0] as { id: string };
  await as(db, UT, `select public.resolve_group_handoff('${id.id}')`);
  const t = await as(db, UT, 'select public.visible_group_ids() as ids');
  assert.deepEqual((t.rows[0] as { ids: string[] }).ids, []);
});

test('responder o cliente pelo grupo, do setor de destino, conclui o encaminhamento', async () => {
  const db = await setup();
  await as(db, UC, `select public.create_group_handoff('${G}', '${TRAB}', 'Recado')`);
  await db.exec(`insert into public.outgoing_messages values (gen_random_uuid(), '${G}', '${UT}')`);
  const t = await as(db, UT, 'select public.visible_group_ids() as ids');
  assert.deepEqual((t.rows[0] as { ids: string[] }).ids, []);
});

test('não encaminha para o próprio setor, sem recado, nem duas vezes', async () => {
  const db = await setup();
  await assert.rejects(as(db, UC, `select public.create_group_handoff('${G}', '${CIVEL}', 'x')`), /já é do setor/);
  await assert.rejects(as(db, UC, `select public.create_group_handoff('${G}', '${TRAB}', '  ')`), /Escreva o recado/);
  await as(db, UC, `select public.create_group_handoff('${G}', '${TRAB}', 'ok')`);
  await assert.rejects(as(db, UC, `select public.create_group_handoff('${G}', '${TRAB}', 'de novo')`), /já está encaminhada/);
});

test('o recado entra na conversa do grupo como uma linha de evento', async () => {
  const db = await setup();
  await as(db, UC, `select public.create_group_handoff('${G}', '${TRAB}', 'Tem verba trabalhista')`);
  const r = await db.query<{ type: string; actor: { name: string }; detail: { to_sector: string; note: string } }>('select type, actor, detail from public.group_events');
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].type, 'handoff');
  assert.equal(r.rows[0].actor.name, 'Ana Cível');
  assert.deepEqual(r.rows[0].detail, { to_sector: 'Trabalhista', note: 'Tem verba trabalhista' });
});
