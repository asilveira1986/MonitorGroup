// 0207: "Marcar como respondida" alimenta a revisão e o aprendizado do "sem resposta".
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const read = (n: string) => readFileSync(new URL(`../../../supabase/migrations/${n}`, import.meta.url), 'utf8');
const CO = '00000000-0000-0000-0000-0000000000c1';
const ANA = '00000000-0000-0000-0000-0000000000a1';
const BIA = '00000000-0000-0000-0000-0000000000b1';
const CAIO = '00000000-0000-0000-0000-0000000000b2';
const G1 = '00000000-0000-0000-0000-00000000f001';
const G2 = '00000000-0000-0000-0000-00000000f002';

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon; create schema auth;
    create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create table public.companies (id uuid primary key);
    create table public.profiles (id uuid primary key, company_id uuid, email text, full_name text, role text);
    create function public.current_company_id() returns uuid language sql stable as $$ select company_id from public.profiles where id = auth.uid() $$;
    create function public.is_admin() returns boolean language sql stable as $$ select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin') $$;
    create function public.is_active_user() returns boolean language sql stable as $$ select auth.uid() is not null $$;
    create function public.can_write() returns boolean language sql stable as $$ select true $$;
    create function public.visible_group_ids() returns uuid[] language sql stable as $$ select array['${G1}'::uuid, '${G2}'::uuid] $$;
    create table public.app_settings (company_id uuid primary key, ignore_phrases text[] not null default '{}');
    create table public.groups (id uuid primary key, company_id uuid, name text, pending_since timestamptz, pending_message_id uuid, pending_count int default 0);
    create table public.messages (id uuid primary key default gen_random_uuid(), company_id uuid, group_id uuid, from_team boolean default false, body text, opens_pending boolean default true, sent_at timestamptz default now());
    create table public.alerts (id uuid primary key default gen_random_uuid(), group_id uuid, type text, status text, resolved_at timestamptz);
    create table public.activity_log (id bigserial primary key, company_id uuid, user_id uuid, user_email text, user_name text,
      category text, action text, entity text, entity_id text, summary text, details jsonb);
  `);
  await db.exec(read('0167_conversation_followup.sql'));
  await db.exec(read('0206_followup_transparency.sql'));
  await db.exec(read('0207_pending_review.sql'));
  await db.exec(read('0208_mark_answered_durable.sql'));
  await db.exec(`
    insert into public.companies values ('${CO}');
    insert into public.profiles values ('${ANA}', '${CO}', 'ana@x.com', 'Ana', 'admin'), ('${BIA}', '${CO}', 'bia@x.com', 'Bia', 'agent'), ('${CAIO}', '${CO}', 'caio@x.com', 'Caio', 'agent');
    insert into public.app_settings (company_id) values ('${CO}');
    insert into public.groups (id, company_id, name) values ('${G1}', '${CO}', 'Grupo A'), ('${G2}', '${CO}', 'Grupo B');
  `);
  const as = async (uid: string, sql: string, params: unknown[] = []) => {
    await db.exec(`select set_config('test.uid', '${uid}', false)`);
    try {
      return { rows: (await db.query<Record<string, unknown>>(sql, params)).rows, error: null as string | null };
    } catch (e) {
      return { rows: [], error: (e as { code?: string }).code ?? 'erro' };
    }
  };
  // o grupo fica sem resposta por causa de uma mensagem do cliente; a pessoa marca como respondida
  const answer = async (uid: string, group: string, body: string) => {
    const m = (await db.query<{ id: string }>(`insert into public.messages (company_id, group_id, body) values ('${CO}', $1, $2) returning id`, [group, body])).rows[0].id;
    await db.query(`update public.groups set pending_since = now(), pending_message_id = $1, pending_count = 1 where id = $2`, [m, group]);
    return as(uid, 'select public.mark_group_answered($1)', [group]);
  };
  return { db, as, answer };
}

test('marcar como respondida guarda o texto, limpa o grupo e continua funcionando', async () => {
  const t = await setup();
  assert.equal((await t.answer(BIA, G1, 'Por nada!')).error, null);
  const g = (await t.db.query<{ pending_since: string | null; pending_count: number }>('select pending_since, pending_count from public.groups where id = $1', [G1])).rows[0];
  assert.equal(g.pending_since, null);
  assert.equal(g.pending_count, 0);
  const f = (await t.db.query<{ kind: string; body: string; created_by_name: string }>('select kind, body, created_by_name from public.followup_feedback')).rows;
  assert.deepEqual(f, [{ kind: 'no_reply', body: 'Por nada!', created_by_name: 'Bia' }]);
});

test('a mesma cortesia marcada como respondida por duas pessoas (ou uma à mão e outra em "Não está pendente") entra em Mensagens a ignorar', async () => {
  const t = await setup();
  await t.answer(BIA, G1, 'Por nada');
  await t.answer(BIA, G2, 'por nada!'); // a mesma pessoa de novo não ensina
  let s = (await t.db.query<{ ignore_phrases: string[] }>('select ignore_phrases from public.app_settings')).rows[0];
  assert.deepEqual(s.ignore_phrases, []);
  await t.answer(CAIO, G1, 'Por nada');
  s = (await t.db.query<{ ignore_phrases: string[] }>('select ignore_phrases from public.app_settings')).rows[0];
  assert.deepEqual(s.ignore_phrases, ['Por nada']);
});

test('pergunta ou número não são aprendidos; "Era pedido" devolve a mensagem ao aguardando resposta e tira a frase', async () => {
  const t = await setup();
  await t.answer(BIA, G1, 'Qual o prazo?');
  await t.answer(CAIO, G2, 'Qual o prazo?');
  let s = (await t.db.query<{ ignore_phrases: string[] }>('select ignore_phrases from public.app_settings')).rows[0];
  assert.deepEqual(s.ignore_phrases, []);
  await t.answer(BIA, G1, 'Imagina');
  await t.answer(CAIO, G2, 'Imagina');
  s = (await t.db.query<{ ignore_phrases: string[] }>('select ignore_phrases from public.app_settings')).rows[0];
  assert.deepEqual(s.ignore_phrases, ['Imagina']);
  await t.db.query("update public.messages set opens_pending = false");
  const id = (await t.db.query<{ id: string }>("select id from public.followup_feedback where norm = 'imagina' order by id limit 1")).rows[0].id;
  assert.equal((await t.as(BIA, 'select public.followup_mark_request($1)', [id])).error, '42501');
  assert.equal((await t.as(ANA, 'select public.followup_mark_request($1)', [id])).error, null);
  s = (await t.db.query<{ ignore_phrases: string[] }>('select ignore_phrases from public.app_settings')).rows[0];
  assert.deepEqual(s.ignore_phrases, []);
  const reopened = (await t.db.query<{ n: number }>("select count(*)::int n from public.messages where body = 'Imagina' and opens_pending")).rows[0].n;
  assert.ok(reopened >= 1);
  const rev = await t.as(ANA, 'select kind from public.followup_review(14)');
  assert.ok(rev.rows.some((r) => r.kind === 'no_reply'));
});

test('marcar como respondida vale de verdade: as mensagens deixam de pedir resposta e o registro nunca impede a marcação', async () => {
  const t = await setup();
  const old = (await t.db.query<{ id: string }>(`insert into public.messages (company_id, group_id, body, opens_pending) values ('${CO}', '${G1}', 'antiga', true) returning id`)).rows[0].id;
  await t.db.query(`update public.messages set opens_pending = true where id = $1`, [old]);
  const m1 = (await t.db.query<{ id: string }>(`insert into public.messages (company_id, group_id, body) values ('${CO}', '${G1}', 'primeira') returning id`)).rows[0].id;
  const m2 = (await t.db.query<{ id: string }>(`insert into public.messages (company_id, group_id, body) values ('${CO}', '${G1}', 'segunda') returning id`)).rows[0].id;
  await t.db.query(`update public.messages set sent_at = now() - interval '30 hours' where id = $1`, [old]);
  await t.db.query(`update public.messages set sent_at = now() - interval '20 hours' where id = $1`, [m1]);
  await t.db.query(`update public.messages set sent_at = now() - interval '19 hours' where id = $1`, [m2]);
  // como no banco real, o "sem resposta" começa na hora da primeira mensagem que sustenta
  await t.db.query(`update public.groups set pending_since = (select sent_at from public.messages where id = $2), pending_message_id = $1, pending_count = 2 where id = '${G1}'`, [m2, m1]);
  // o registro quebrado (tabela fora do ar) não impede a marcação
  await t.db.query('alter table public.followup_feedback rename to followup_feedback_off');
  assert.equal((await t.as(BIA, 'select public.mark_group_answered($1)', [G1])).error, null);
  const flags = (await t.db.query<{ body: string; opens_pending: boolean }>('select body, opens_pending from public.messages order by body')).rows;
  assert.deepEqual(flags.map((f) => [f.body, f.opens_pending]), [['antiga', true], ['primeira', false], ['segunda', false]]);
  const g = (await t.db.query<{ pending_since: string | null; pending_count: number }>('select pending_since, pending_count from public.groups where id = $1', [G1])).rows[0];
  assert.equal(g.pending_since, null);
  assert.equal(g.pending_count, 0);
});
