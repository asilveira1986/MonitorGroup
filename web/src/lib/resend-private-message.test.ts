// resend_private_message (0200): reenvio manual de mensagem privada não entregue.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(new URL('../../../supabase/migrations/0201_resend_as_responsible.sql', import.meta.url), 'utf8');
const CO = '00000000-0000-0000-0000-0000000000c1';
const CHAT = '00000000-0000-0000-0000-0000000000b1';
const INST = '00000000-0000-0000-0000-0000000000d1';
const FAILED = '00000000-0000-0000-0000-0000000000f1';
const M_BAD = '00000000-0000-0000-0000-0000000000a1';
const M_OK = '00000000-0000-0000-0000-0000000000a2';
const RESP = '00000000-0000-0000-0000-0000000000e2';
const M_NULL = '00000000-0000-0000-0000-0000000000a4';
const M_PHONE = '00000000-0000-0000-0000-0000000000a3';

async function setup(allowed = true) {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon;
    create function public.can_use_private_chats() returns boolean language sql as $$ select ${allowed} $$;
    create function public.current_company_id() returns uuid language sql as $$ select '${CO}'::uuid $$;
    create schema if not exists auth;
    create function auth.uid() returns uuid language sql as $$ select '00000000-0000-0000-0000-0000000000e1'::uuid $$;
    create table public.private_chats (id uuid primary key, assigned_to uuid);
    insert into public.private_chats values ('${CHAT}', '${RESP}');
    create function public.private_sign_text(c uuid, u uuid, b text) returns text language sql as $$ select '*' || u::text || ':*' || E'\\n' || b $$;
    create table public.private_outgoing (
      id uuid primary key default gen_random_uuid(), chat_id uuid, company_id uuid, instance_id uuid, body text,
      status text not null default 'pending', error text, wa_message_id text, created_by uuid, created_at timestamptz default now(),
      sent_at timestamptz, message_type text default 'text', media_path text, media_mime text, media_name text, media_size bigint,
      quoted_message_id uuid, voice boolean default false, text_to_send text, forwarded boolean default false, quoted_group_message_id uuid);
    create table public.private_messages (
      id uuid primary key, chat_id uuid, company_id uuid, from_me boolean, wa_message_id text, wa_status int, hidden_at timestamptz, deleted_at timestamptz);
    insert into public.private_outgoing (id, chat_id, company_id, instance_id, body, status, error, wa_message_id) values
      ('${FAILED}', '${CHAT}', '${CO}', '${INST}', 'falhou', 'failed', 'sem rede', 'WA0'),
      (gen_random_uuid(), '${CHAT}', '${CO}', '${INST}', 'recusada', 'sent', null, 'WA1'),
      (gen_random_uuid(), '${CHAT}', '${CO}', '${INST}', 'sem tique', 'sent', null, 'WA5');
    insert into public.private_messages values
      ('${M_BAD}', '${CHAT}', '${CO}', true, 'WA1', 0, null),
      ('${M_OK}', '${CHAT}', '${CO}', true, 'WA2', 3, null),
      ('${M_PHONE}', '${CHAT}', '${CO}', true, 'WA9', 0, null),
      ('${M_NULL}', '${CHAT}', '${CO}', true, 'WA5', null, null);
  `);
  await db.exec(MIGRATION);
  return db;
}

test('reenvia a mensagem da fila que falhou: volta para pendente', async () => {
  const db = await setup();
  await db.query('select public.resend_private_message($1, null)', [FAILED]);
  const r = await db.query<{ status: string; error: string | null; wa_message_id: string | null }>('select status, error, wa_message_id from public.private_outgoing where id = $1', [FAILED]);
  assert.deepEqual(r.rows[0], { status: 'pending', error: null, wa_message_id: null });
  const who = await db.query<{ created_by: string }>('select created_by from public.private_outgoing where id = $1', [FAILED]);
  assert.equal(who.rows[0].created_by, RESP);
  await assert.rejects(db.query('select public.resend_private_message($1, null)', [FAILED]), /não está mais com falha/);
});

test('reenvia a mensagem recusada: cria novo envio igual e esconde a antiga', async () => {
  const db = await setup();
  await db.query('select public.resend_private_message(null, $1)', [M_BAD]);
  const o = await db.query<{ body: string; status: string; created_by: string }>("select body, status, created_by from public.private_outgoing where body = 'recusada' and status = 'pending'");
  assert.equal(o.rows.length, 1);
  assert.equal(o.rows[0].created_by, RESP);
  const m = await db.query<{ hidden_at: string | null }>('select hidden_at from public.private_messages where id = $1', [M_BAD]);
  assert.ok(m.rows[0].hidden_at);
  await assert.rejects(db.query('select public.resend_private_message(null, $1)', [M_BAD]), /sem confirmação/);
});

test('reenvia a mensagem sem nenhum tique (status vazio)', async () => {
  const db = await setup();
  await db.query('select public.resend_private_message(null, $1)', [M_NULL]);
  const o = await db.query("select 1 from public.private_outgoing where body = 'sem tique' and status = 'pending'");
  assert.equal(o.rows.length, 1);
});

test('recusa mensagem entregue, mensagem sem envio do painel e usuário sem permissão', async () => {
  const db = await setup();
  await assert.rejects(db.query('select public.resend_private_message(null, $1)', [M_OK]), /sem confirmação/);
  await assert.rejects(db.query('select public.resend_private_message(null, $1)', [M_PHONE]), /celular/);
  const blocked = await setup(false);
  await assert.rejects(blocked.query('select public.resend_private_message(null, $1)', [M_BAD]), /não estão liberadas/);
});
