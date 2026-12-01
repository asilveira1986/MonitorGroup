// 0211: envio no grupo: trava de repetição, "Reenviar" e aviso rápido por Broadcast.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(new URL('../../../supabase/migrations/0211_group_send_phase2.sql', import.meta.url), 'utf8');
const CO = '00000000-0000-0000-0000-0000000000c1';
const U1 = '00000000-0000-0000-0000-0000000000e1';
const G1 = '00000000-0000-0000-0000-00000000f001';
const G2 = '00000000-0000-0000-0000-00000000f002';
const INST = '00000000-0000-0000-0000-0000000000d1';

async function setup(withRealtime = true) {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon; create schema auth;
    create function auth.uid() returns uuid language sql as $$ select '${U1}'::uuid $$;
    create function public.is_active_user() returns boolean language sql as $$ select true $$;
    create function public.is_admin() returns boolean language sql as $$ select true $$;
    create function public.visible_group_ids() returns uuid[] language sql as $$ select array['${G1}'::uuid] $$;
    create function public.has_group_permission(g uuid, p text) returns boolean language sql as $$ select g = '${G1}'::uuid $$;
    create table public.profiles (id uuid primary key, full_name text, email text);
    insert into public.profiles values ('${U1}', 'Ana', 'ana@x.com');
    create table public.app_settings (company_id uuid primary key, reply_enabled boolean, reply_allowed text, reply_sign_name boolean);
    insert into public.app_settings values ('${CO}', true, 'all', true);
    create table public.groups (id uuid primary key, company_id uuid, instance_id uuid, removed_at timestamptz, monitored boolean);
    insert into public.groups values ('${G1}', '${CO}', '${INST}', null, true), ('${G2}', '${CO}', '${INST}', null, true);
    create table public.messages (id uuid primary key default gen_random_uuid(), group_id uuid, from_me boolean default false, wa_message_id text,
      wa_status int, hidden_at timestamptz, deleted_at timestamptz, body text, sent_at timestamptz default now());
    create table public.outgoing_messages (id uuid primary key default gen_random_uuid(), group_id uuid, instance_id uuid, body text not null, text_to_send text not null,
      quoted_message_id uuid, status text not null default 'pending', error text, wa_message_id text, sender_name text not null, created_by uuid,
      created_at timestamptz not null default now(), sent_at timestamptz, closes_conversation boolean not null default false, message_type text not null default 'text',
      media_path text, media_mime text, media_size bigint, media_name text, voice boolean not null default false, mentions text[] not null default '{}',
      forwarded boolean not null default false, quoted_private_message_id uuid);
    -- a versão antiga (6 parâmetros), que a migração substitui
    create function public.send_group_message(p_group_id uuid, p_body text, p_quoted_message_id uuid default null, p_closes boolean default false, p_media jsonb default null, p_mentions text[] default null)
      returns public.outgoing_messages language sql as $$ select null::public.outgoing_messages $$;
  `);
  if (withRealtime) {
    await db.exec(`
      create schema realtime;
      create table realtime.messages (extension text);
      create table realtime.sent (payload jsonb, event text, topic text, private boolean);
      create function realtime.topic() returns text language sql as $$ select 'x' $$;
      create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void language plpgsql as $$
      begin insert into realtime.sent values (payload, event, topic, private); end $$;
    `);
  }
  await db.exec(MIGRATION);
  return db;
}

const send = (db: PGlite, body: string, allow = false, group = G1) =>
  db.query('select (public.send_group_message($1, $2, null, false, null, null, $3)).id', [group, body, allow]);

test('trava de repetição: a mesma mensagem em 8 s é barrada; outro grupo, outro texto, "enviar mesmo assim" e depois de 8 s passam', async () => {
  const db = await setup();
  await send(db, 'Bom dia');
  await assert.rejects(send(db, 'Bom dia'), /acabou de enviar esta mesma mensagem/);
  await send(db, 'Bom dia', false, G2);
  await send(db, 'Outro texto');
  await send(db, 'Bom dia', true);
  await db.exec("update public.outgoing_messages set created_at = now() - interval '9 seconds'");
  await send(db, 'Bom dia');
  const sig = await db.query<{ n: number }>("select count(*)::int as n from pg_proc where proname = 'send_group_message'");
  assert.equal(sig.rows[0].n, 1); // a versão antiga saiu
  const row = (await db.query<{ text_to_send: string }>("select text_to_send from public.outgoing_messages where body = 'Outro texto'")).rows[0];
  assert.equal(row.text_to_send, '*Ana:*\nOutro texto'); // assinatura mantida
});

test('Reenviar: cria um novo envio igual e esconde a mensagem antiga; recusa mensagem entregue, do celular ou de grupo sem permissão', async () => {
  const db = await setup();
  const out = (await db.query<{ id: string }>(`insert into public.outgoing_messages (group_id, instance_id, body, text_to_send, sender_name, status, wa_message_id, created_by)
    values ('${G1}', '${INST}', 'sem tique', '*Bia:*\nsem tique', 'Bia', 'sent', 'WA1', '${U1}') returning id`)).rows[0].id;
  void out;
  const mk = async (wa: string, status: number | null, group = G1) =>
    (await db.query<{ id: string }>('insert into public.messages (group_id, from_me, wa_message_id, wa_status, body) values ($1, true, $2, $3, $4) returning id', [group, wa, status, wa])).rows[0].id;
  const noTick = await mk('WA1', null);
  const delivered = await mk('WA2', 3);
  const phone = await mk('WA9', 0); // enviada pelo celular: sem linha na fila
  const other = await mk('WA3', 0, G2);
  const r = await db.query<{ resend_group_message: string }>('select public.resend_group_message($1)', [noTick]);
  assert.ok(r.rows[0].resend_group_message);
  const copy = (await db.query<{ text_to_send: string; sender_name: string; status: string }>("select text_to_send, sender_name, status from public.outgoing_messages where status = 'pending'")).rows;
  assert.deepEqual(copy, [{ text_to_send: '*Bia:*\nsem tique', sender_name: 'Bia', status: 'pending' }]);
  assert.ok((await db.query<{ hidden_at: string | null }>('select hidden_at from public.messages where id = $1', [noTick])).rows[0].hidden_at);
  await assert.rejects(db.query('select public.resend_group_message($1)', [noTick]), /não está sem confirmação/); // já escondida
  await assert.rejects(db.query('select public.resend_group_message($1)', [delivered]), /não está sem confirmação/);
  await assert.rejects(db.query('select public.resend_group_message($1)', [phone]), /celular/);
  await assert.rejects(db.query('select public.resend_group_message($1)', [other]), /não pode responder/);
});

test('Reenviar um envio que nunca voltou do WhatsApp (mais de 5 min): novo envio igual e o antigo sai da fila', async () => {
  const db = await setup();
  const mkOut = async (wa: string, minutesAgo: number, status = 'sent') =>
    (await db.query<{ id: string }>(
      `insert into public.outgoing_messages (group_id, instance_id, body, text_to_send, sender_name, status, wa_message_id, sent_at)
       values ('${G1}', '${INST}', $1, $1, 'Ana', $3, $2, now() - ($4 || ' minutes')::interval) returning id`,
      [`texto ${wa}`, wa, status, String(minutesAgo)],
    )).rows[0].id;
  const stuck = await mkOut('W1', 10);
  const recent = await mkOut('W2', 1);
  const arrived = await mkOut('W3', 10);
  await db.query("insert into public.messages (group_id, wa_message_id, body) values ($1, 'W3', 'chegou')", [G1]);
  await db.query('select public.resend_group_message(null, $1)', [stuck]);
  const rows = (await db.query<{ body: string; status: string }>("select body, status from public.outgoing_messages where body = 'texto W1' order by created_at")).rows;
  assert.deepEqual(rows, [{ body: 'texto W1', status: 'pending' }]); // só o novo
  await assert.rejects(db.query('select public.resend_group_message(null, $1)', [recent]), /não está sem confirmação/);
  await assert.rejects(db.query('select public.resend_group_message(null, $1)', [arrived]), /não está sem confirmação/);
});

test('aviso rápido: mensagem e fila avisam o canal do grupo; mensagem antiga não; falha do aviso não impede a gravação', async () => {
  const db = await setup();
  await db.query("insert into public.messages (group_id, wa_message_id, body, sent_at) values ($1, 'N1', 'nova', now())", [G1]);
  await db.query("insert into public.messages (group_id, wa_message_id, body, sent_at) values ($1, 'V1', 'velha', now() - interval '2 hours')", [G1]);
  await db.query(`insert into public.outgoing_messages (group_id, instance_id, body, text_to_send, sender_name) values ('${G1}', '${INST}', 'x', 'x', 'Ana')`);
  const sent = (await db.query<{ payload: { table: string; op: string }; topic: string; private: boolean }>('select * from realtime.sent')).rows;
  assert.deepEqual(sent.map((s) => [s.payload.table, s.payload.op]).sort(), [['messages', 'INSERT'], ['outgoing_messages', 'INSERT']]);
  assert.ok(sent.every((s) => s.topic === `group:${G1}` && s.private));
  // sem realtime.send: a migração só avisa e o resto funciona
  const without = await setup(false);
  await send(without, 'ok');
  // com o aviso quebrado: grava do mesmo jeito
  await db.exec("create or replace function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void language plpgsql as $$ begin raise exception 'fora do ar'; end $$");
  await db.query("insert into public.messages (group_id, wa_message_id, body) values ($1, 'N2', 'ok')", [G1]);
});
