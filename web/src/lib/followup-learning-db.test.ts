// Pendência (0206): "Não está pendente" guarda o texto, a mesma cortesia dispensada por duas pessoas entra em "Mensagens a ignorar",
// e "Era pedido" desfaz.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const M0167 = readFileSync(new URL('../../../supabase/migrations/0167_conversation_followup.sql', import.meta.url), 'utf8');
const M0206 = readFileSync(new URL('../../../supabase/migrations/0206_followup_transparency.sql', import.meta.url), 'utf8');
const M0209 = readFileSync(new URL('../../../supabase/migrations/0209_fix_feedback_company.sql', import.meta.url), 'utf8');
const CO = '00000000-0000-0000-0000-0000000000c1';
const ADMIN = '00000000-0000-0000-0000-0000000000a1';
const BIA = '00000000-0000-0000-0000-0000000000b1';
const CAIO = '00000000-0000-0000-0000-0000000000b2';
const G = '00000000-0000-0000-0000-00000000f001';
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
    create function public.can_write() returns boolean language sql stable as $$ select exists (select 1 from public.profiles where id = auth.uid() and role <> 'viewer') $$;
    create function public.visible_group_ids() returns uuid[] language sql stable as $$ select array['${G}'::uuid, '${G2}'::uuid] $$;
    create table public.app_settings (company_id uuid primary key, ignore_phrases text[] not null default '{}');
    create table public.groups (id uuid primary key, company_id uuid, name text);
    create table public.messages (id uuid primary key default gen_random_uuid(), group_id uuid, from_team boolean default false, body text, opens_pending boolean default true);
    create table public.activity_log (id bigserial primary key, company_id uuid, user_id uuid, user_email text, user_name text,
      category text, action text, entity text, entity_id text, summary text, details jsonb);
  `);
  await db.exec(M0167);
  await db.exec(M0206);
  await db.exec(M0209);
  await db.exec(`
    insert into public.companies values ('${CO}');
    insert into public.profiles values ('${ADMIN}', '${CO}', 'ana@x.com', 'Ana', 'admin'), ('${BIA}', '${CO}', 'bia@x.com', 'Bia', 'agent'), ('${CAIO}', '${CO}', 'caio@x.com', 'Caio', 'agent');
    insert into public.app_settings (company_id) values ('${CO}');
    insert into public.groups (id, company_id, name) values ('${G}', '${CO}', 'Grupo A'), ('${G2}', '${CO}', 'Grupo B');
  `);
  const as = async (uid: string, sql: string, params: unknown[] = []) => {
    await db.exec(`select set_config('test.uid', '${uid}', false)`);
    try {
      return { rows: (await db.query<Record<string, unknown>>(sql, params)).rows, error: null as string | null };
    } catch (e) {
      return { rows: [], error: (e as { code?: string }).code ?? 'erro' };
    }
  };
  // marca a pendência do grupo com uma mensagem do cliente e dispensa
  const dismiss = async (uid: string, group: string, body: string) => {
    const m = (await db.query<{ id: string }>(`insert into public.messages (group_id, body) values ($1, $2) returning id`, [group, body])).rows[0].id;
    await db.query(`update public.groups set followup_message_id = $1, followup_status = 'company', followup_kind = 'reply' where id = $2`, [m, group]);
    return as(uid, 'select public.dismiss_group_followup($1)', [group]);
  };
  return { db, as, dismiss };
}

test('dispensar à mão guarda o texto; a mesma cortesia dispensada por duas pessoas entra em Mensagens a ignorar', async () => {
  const t = await setup();
  assert.equal((await t.dismiss(BIA, G, 'Por nada!')).error, null);
  let s = (await t.db.query<{ ignore_phrases: string[] }>('select ignore_phrases from public.app_settings')).rows[0];
  assert.deepEqual(s.ignore_phrases, []); // uma pessoa só ainda não ensina
  assert.equal((await t.dismiss(BIA, G, 'por nada')).error, null);
  s = (await t.db.query<{ ignore_phrases: string[] }>('select ignore_phrases from public.app_settings')).rows[0];
  assert.deepEqual(s.ignore_phrases, []); // a mesma pessoa duas vezes também não
  assert.equal((await t.dismiss(CAIO, G2, 'Por nada')).error, null);
  s = (await t.db.query<{ ignore_phrases: string[] }>('select ignore_phrases from public.app_settings')).rows[0];
  assert.deepEqual(s.ignore_phrases, ['Por nada']);
  const learned = await t.db.query('select 1 from public.followup_feedback where learned_at is not null');
  assert.equal(learned.rows.length, 3);
  // uma terceira vez não duplica a frase
  await t.dismiss(ADMIN, G, 'por nada!');
  const again = (await t.db.query<{ ignore_phrases: string[] }>('select ignore_phrases from public.app_settings')).rows[0];
  assert.equal(again.ignore_phrases.length, 1);
});

test('pergunta, número ou texto longo não são aprendidos', async () => {
  const t = await setup();
  for (const body of ['Qual o prazo?', 'ok 123456', 'a b c d e f g h i j k l']) {
    await t.dismiss(BIA, G, body);
    await t.dismiss(CAIO, G2, body);
  }
  const s = (await t.db.query<{ ignore_phrases: string[] }>('select ignore_phrases from public.app_settings')).rows[0];
  assert.deepEqual(s.ignore_phrases, []);
});

test('"Era pedido": só administrador; tira a frase de ignoradas, guarda como pedido e manda recalcular o grupo', async () => {
  const t = await setup();
  await t.dismiss(BIA, G, 'Por nada');
  await t.dismiss(CAIO, G2, 'Por nada');
  const id = (await t.db.query<{ id: string }>('select id from public.followup_feedback order by id limit 1')).rows[0].id;
  assert.equal((await t.as(BIA, 'select public.followup_mark_request($1)', [id])).error, '42501');
  await t.db.query(`update public.groups set followup_updated_at = now()`);
  assert.equal((await t.as(ADMIN, 'select public.followup_mark_request($1)', [id])).error, null);
  const s = (await t.db.query<{ ignore_phrases: string[]; followup_not_courtesy: string[] }>('select ignore_phrases, followup_not_courtesy from public.app_settings')).rows[0];
  assert.deepEqual(s.ignore_phrases, []);
  assert.deepEqual(s.followup_not_courtesy, ['Por nada']);
  const reverted = await t.db.query('select 1 from public.followup_feedback where reverted_at is not null');
  assert.equal(reverted.rows.length, 2);
  // depois de revertida, a mesma frase não é aprendida de novo
  await t.dismiss(ADMIN, G, 'Por nada');
  await t.dismiss(BIA, G2, 'Por nada');
  const after = (await t.db.query<{ ignore_phrases: string[] }>('select ignore_phrases from public.app_settings')).rows[0];
  assert.deepEqual(after.ignore_phrases, []);
});

test('revisão: só administrador vê', async () => {
  const t = await setup();
  await t.dismiss(BIA, G, 'Por nada');
  assert.equal((await t.as(BIA, 'select * from public.followup_review(14)')).error, '42501');
  const r = await t.as(ADMIN, 'select * from public.followup_review(14)');
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].body, 'Por nada');
  assert.equal(r.rows[0].group_name, 'Grupo A');
});
