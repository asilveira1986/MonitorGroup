// 0234: importar lista de contatos: o que já existe só é completado, o que não existe entra inteiro.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const read = (n: string) => readFileSync(new URL(`../../../supabase/migrations/${n}`, import.meta.url), 'utf8');
const CO = '00000000-0000-0000-0000-0000000000c1';
const ANA = '00000000-0000-0000-0000-0000000000a1';
const INST = '00000000-0000-0000-0000-0000000000e1';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon; create role service_role; create schema auth;
    create function auth.uid() returns uuid language sql as $$ select '${ANA}'::uuid $$;
    create table public.companies (id uuid primary key);
    create table public.profiles (id uuid primary key);
    create table public.whatsapp_instances (id uuid primary key, company_id uuid, name text);
    create table public.customer_tags (id uuid primary key default gen_random_uuid(), company_id uuid not null, name text not null, color text default 'blue', created_by uuid, unique (company_id, name));
    create table public.contacts (id uuid primary key default gen_random_uuid(), company_id uuid not null, name text not null, phone text, email text, organization text, notes text,
      tags uuid[] not null default '{}', created_by uuid, created_at timestamptz default now(), updated_at timestamptz default now());
    create table public.private_chats (id uuid primary key default gen_random_uuid(), company_id uuid, phone text, name text, tags uuid[] default '{}');
    create function public.phone_key(p text) returns text language sql immutable as $$ select right(regexp_replace(coalesce(p, ''), '\\D', '', 'g'), 8) $$;
    create function public.br_phone(p text) returns text language sql immutable as $$
      select case when length(d) between 10 and 11 then '55' || d else nullif(d, '') end from (select regexp_replace(coalesce(p, ''), '\\D', '', 'g') as d) x $$;
    create function public.current_company_id() returns uuid language sql stable as $$ select '${CO}'::uuid $$;
    create function public.can_use_private_chats() returns boolean language sql stable as $$ select true $$;
    insert into public.companies values ('${CO}');
    insert into public.profiles values ('${ANA}');
    insert into public.whatsapp_instances values ('${INST}', '${CO}', 'Comercial');
  `);
  await db.exec(read('0234_contact_import.sql'));
  await db.exec(read('0235_contact_import_speed.sql'));
  return db;
}

const rows = (r: object[]) => JSON.stringify(r);

test('contato novo entra completo; o que já existe só recebe o que faltava', async () => {
  const db = await setup();
  await db.exec(`insert into public.contacts (company_id, name, phone, email) values ('${CO}', 'Ana Silva', '5582999990001', 'ana@x.com')`);
  const id = (await db.query<{ id: string }>(`select public.start_contact_import('lista.csv', '${INST}', 3) as id`)).rows[0].id;
  const res = (
    await db.query<{ r: Record<string, number> }>(`select public.import_contacts_chunk($1, $2::jsonb) as r`, [
      id,
      rows([
        // mesmo número (sem o 9): completa empresa e etiqueta, não troca nome nem e-mail
        { line: 2, name: 'Ana S.', phone: '(82) 9999-90001', email: 'outro@x.com', organization: 'Loja X', tags: ['VIP'] },
        { line: 3, name: 'Bruno', phone: '82 98888-0002', email: 'bruno@x.com', organization: 'Mercado', notes: 'cliente novo', tags: ['VIP', 'Novo'] },
        { line: 4, name: 'Sem número' },
      ]),
    ])
  ).rows[0].r;
  assert.deepEqual(res, { processed: 3, created: 1, updated: 1, unchanged: 0, skipped: 1 });

  const ana = (await db.query<Record<string, unknown>>(`select * from public.contacts where name = 'Ana Silva'`)).rows[0];
  assert.equal(ana.email, 'ana@x.com');
  assert.equal(ana.organization, 'Loja X');
  assert.equal(ana.instance_id, INST);
  assert.equal((ana.tags as string[]).length, 1);
  const bruno = (await db.query<Record<string, unknown>>(`select * from public.contacts where name = 'Bruno'`)).rows[0];
  assert.equal(bruno.phone, '5582988880002');
  assert.equal(bruno.notes, 'cliente novo');
  assert.equal((bruno.tags as string[]).length, 2);
  assert.equal(Number((await db.query<{ n: number }>(`select count(*)::int as n from public.contacts`)).rows[0].n), 2);
});

test('repetir a mesma planilha não muda nada e o andamento fica registrado', async () => {
  const db = await setup();
  const line = [{ line: 2, name: 'Carla', phone: '82977770003', email: 'carla@x.com', tags: ['VIP'] }];
  for (const expected of [{ created: 1, unchanged: 0 }, { created: 0, unchanged: 1 }]) {
    const id = (await db.query<{ id: string }>(`select public.start_contact_import('a.csv', null, 1) as id`)).rows[0].id;
    const r = (await db.query<{ r: Record<string, number> }>(`select public.import_contacts_chunk($1, $2::jsonb) as r`, [id, rows(line)])).rows[0].r;
    assert.equal(r.created, expected.created);
    assert.equal(r.unchanged, expected.unchanged);
    await db.query(`select public.finish_contact_import($1)`, [id]);
    const imp = (await db.query<{ status: string; processed: number; total: number }>(`select status, processed, total from public.contact_imports where id = $1`, [id])).rows[0];
    assert.deepEqual(imp, { status: 'done', processed: 1, total: 1 });
  }
  assert.equal(Number((await db.query<{ n: number }>(`select count(*)::int as n from public.contacts`)).rows[0].n), 1);
});

test('linhas com erro entram no relatório da importação', async () => {
  const db = await setup();
  const id = (await db.query<{ id: string }>(`select public.start_contact_import('b.csv', null, 2) as id`)).rows[0].id;
  await db.query(`select public.import_contacts_chunk($1, $2::jsonb)`, [id, rows([{ line: 2, name: 'X', phone: '123' }, { line: 3, name: 'Y' }])]);
  const imp = (await db.query<{ skipped: number; errors: { line: number; reason: string }[] }>(`select skipped, errors from public.contact_imports where id = $1`, [id])).rows[0];
  assert.equal(imp.skipped, 2);
  assert.deepEqual(imp.errors.map((e) => e.line), [2, 3]);
});

test('o nome e as etiquetas das conversas do mesmo número são acertados no lote', async () => {
  const db = await setup();
  await db.exec(`insert into public.private_chats (company_id, phone, name) values ('${CO}', '5582966660004', 'sem nome'), ('${CO}', '5582955550005', 'outro')`);
  const id = (await db.query<{ id: string }>(`select public.start_contact_import('c.csv', null, 1) as id`)).rows[0].id;
  await db.query(`select public.import_contacts_chunk($1, $2::jsonb)`, [id, rows([{ line: 2, name: 'Diego', phone: '82 96666-0004', tags: ['VIP'] }])]);
  const chats = (await db.query<{ phone: string; name: string; n: number }>(`select phone, name, cardinality(tags) as n from public.private_chats order by phone`)).rows;
  assert.deepEqual(chats, [{ phone: '5582955550005', name: 'outro', n: 0 }, { phone: '5582966660004', name: 'Diego', n: 1 }]);
});
