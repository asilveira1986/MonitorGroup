// send_private_message (0202): trava contra a mesma mensagem de texto enviada duas vezes em 8 segundos.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(new URL('../../../supabase/migrations/0202_private_send_duplicate_guard.sql', import.meta.url), 'utf8');
const CO = '00000000-0000-0000-0000-0000000000c1';
const CHAT = '00000000-0000-0000-0000-0000000000b1';
const CHAT2 = '00000000-0000-0000-0000-0000000000b2';
const INST = '00000000-0000-0000-0000-0000000000d1';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon;
    create function public.can_use_private_chats() returns boolean language sql as $$ select true $$;
    create function public.current_company_id() returns uuid language sql as $$ select '${CO}'::uuid $$;
    create schema if not exists auth;
    create function auth.uid() returns uuid language sql as $$ select '00000000-0000-0000-0000-0000000000e1'::uuid $$;
    create table public.private_chats (id uuid primary key, company_id uuid, instance_id uuid);
    insert into public.private_chats values ('${CHAT}', '${CO}', '${INST}'), ('${CHAT2}', '${CO}', '${INST}');
    create table public.private_messages (id uuid primary key default gen_random_uuid(), chat_id uuid);
    create table public.private_outgoing (
      id uuid primary key default gen_random_uuid(), chat_id uuid, company_id uuid, instance_id uuid, body text,
      status text not null default 'pending', error text, wa_message_id text, created_by uuid, created_at timestamptz default now(),
      sent_at timestamptz, message_type text default 'text', media_path text, media_mime text, media_name text, media_size bigint,
      quoted_message_id uuid, voice boolean default false, text_to_send text, forwarded boolean default false);
    -- a função antiga (0074), que a migração substitui
    create function public.send_private_message(p_chat_id uuid, p_body text default null, p_quoted_message_id uuid default null, p_media jsonb default null)
      returns public.private_outgoing language sql as $$ select null::public.private_outgoing $$;
  `);
  await db.exec(MIGRATION);
  return db;
}

const send = (db: PGlite, chat: string, body: string, allow = false) =>
  db.query('select (public.send_private_message($1, $2, null, null, $3)).id', [chat, body, allow]);

test('a mesma mensagem em 8 segundos é barrada; outra conversa, outro texto e o "enviar mesmo assim" passam', async () => {
  const db = await setup();
  await send(db, CHAT, 'Bom dia');
  await assert.rejects(send(db, CHAT, 'Bom dia'), /acabou de enviar esta mesma mensagem/);
  await send(db, CHAT2, 'Bom dia');
  await send(db, CHAT, 'Outro texto');
  await send(db, CHAT, 'Bom dia', true);
  const n = await db.query<{ n: number }>("select count(*)::int as n from public.private_outgoing where chat_id = $1 and body = 'Bom dia'", [CHAT]);
  assert.equal(n.rows[0].n, 2);
});

test('depois de 8 segundos a mesma mensagem passa', async () => {
  const db = await setup();
  await send(db, CHAT, 'Obrigado');
  await db.exec("update public.private_outgoing set created_at = now() - interval '9 seconds'");
  await send(db, CHAT, 'Obrigado');
});

test('só existe uma versão da função (a antiga de 4 parâmetros sai)', async () => {
  const db = await setup();
  const r = await db.query<{ n: number }>("select count(*)::int as n from pg_proc where proname = 'send_private_message'");
  assert.equal(r.rows[0].n, 1);
});
