// 0213: pesquisa de conversas privadas por nome ou telefone (sem acento, palavras em qualquer ordem, com ou sem o 9 do celular).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = readFileSync(new URL('../../../supabase/migrations/0213_search_private_chats.sql', import.meta.url), 'utf8');

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon;
    -- as mesmas funções do banco real (0075 e 0206)
    create function public.phone_key(p_phone text) returns text language sql immutable as $$
      select case when d ~ '^55[1-9][0-9]9[0-9]{8}$' then left(d, 4) || right(d, 8) else nullif(d, '') end
      from (select regexp_replace(coalesce(p_phone, ''), '\\D', '', 'g') as d) x; $$;
    create function public.followup_norm(p_text text) returns text language sql immutable as $$
      select btrim(regexp_replace(regexp_replace(
        translate(lower(coalesce(p_text, '')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'),
        '[^a-z0-9]+', ' ', 'g'), '\\s+', ' ', 'g')) $$;
    create table public.private_chats (id uuid primary key default gen_random_uuid(), name text, phone text, jid text, closed_at timestamptz, last_message_at timestamptz);
    insert into public.private_chats (name, phone, jid, closed_at, last_message_at) values
      ('José da Silva Santos', '5551999991234', '5551999991234@s.whatsapp.net', null, '2026-12-02T10:00:00Z'),
      ('Maria Conceição', '555188887777', '555188887777@s.whatsapp.net', '2026-11-01T10:00:00Z', '2026-10-30T10:00:00Z'),
      (null, '5511977776666', '5511977776666@s.whatsapp.net', null, '2026-12-01T10:00:00Z'),
      ('Ana Lima', null, '123@lid', null, null);
  `);
  await db.exec(MIGRATION);
  return db;
}

const find = async (db: PGlite, term: string) => (await db.query<{ name: string | null; phone: string | null }>('select name, phone from public.search_private_chats($1)', [term])).rows.map((r) => r.name ?? r.phone);

test('acha sem acento, por qualquer palavra do nome e em qualquer ordem; finalizadas também', async () => {
  const db = await setup();
  assert.deepEqual(await find(db, 'jose'), ['José da Silva Santos']);
  assert.deepEqual(await find(db, 'SANTOS silva'), ['José da Silva Santos']);
  assert.deepEqual(await find(db, 'conceicao'), ['Maria Conceição']); // finalizada
  assert.deepEqual(await find(db, 'ana'), ['Ana Lima']); // sem telefone
  assert.deepEqual(await find(db, 'zzz'), []);
  assert.deepEqual(await find(db, 'j'), []); // uma letra só não pesquisa
});

test('telefone: com ou sem o 9 do celular, com máscara e parcial', async () => {
  const db = await setup();
  assert.deepEqual(await find(db, '(51) 99999-1234'), ['José da Silva Santos']); // com o 9, como guardado
  assert.deepEqual(await find(db, '5199991234'), ['José da Silva Santos']); // sem o 9
  assert.deepEqual(await find(db, '+55 51 9999 1234'), ['José da Silva Santos']);
  assert.deepEqual(await find(db, '1234'), ['José da Silva Santos']); // pedaço do número
  assert.deepEqual(await find(db, '51 98888-7777'), ['Maria Conceição']); // guardado sem o 9, digitado com
  assert.deepEqual(await find(db, '11 97777-6666'), ['5511977776666']);
  assert.deepEqual(await find(db, '12'), []); // menos de 3 dígitos não pesquisa por número
});
