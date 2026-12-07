// 0216: resumo diário dos grupos pendentes na fila de avisos da equipe.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const MIGRATION = ['0216_pending_daily_summary', '0217_pending_daily_phones', '0218_pending_daily_test', '0219_pending_daily_dedupe', '0220_pending_daily_groups_times']
  .map((f) => readFileSync(new URL(`../../../supabase/migrations/${f}.sql`, import.meta.url), 'utf8'))
  .join('\n');
const CO = '00000000-0000-0000-0000-0000000000c1';
const ADMIN = '00000000-0000-0000-0000-0000000000a1';
const MEMBER = '00000000-0000-0000-0000-0000000000a2';
const NOPHONE = '00000000-0000-0000-0000-0000000000a3';
const G1 = '00000000-0000-0000-0000-0000000000b1';
const G2 = '00000000-0000-0000-0000-0000000000b2';
const G3 = '00000000-0000-0000-0000-0000000000b3';

async function setup(opts: { enabled?: boolean; time?: string; template?: string | null; phones?: string[]; team?: boolean; groupIds?: string[]; times?: string[] } = {}) {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                      (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
    create table public.app_settings (company_id uuid primary key, timezone text, default_sla_minutes int default 60);
    create table public.profiles (id uuid primary key, company_id uuid, active boolean default true);
    create table public.groups (
      id uuid primary key, company_id uuid, jid text, name text, monitored boolean default true, removed_at timestamptz,
      pending_since timestamptz, pending_count int default 0, sla_minutes int);
    create table public.team_whatsapp_queue (
      id serial primary key, company_id uuid, user_id uuid, phone text, body text, link_path text, dedupe_key text unique);
    -- o administrador vê todos os grupos; o membro só o G1 (como visible_group_ids)
    create function public.visible_group_ids() returns uuid[] language sql stable as $$
      select case when auth.uid() = '${ADMIN}' then array(select id from public.groups)
                  when auth.uid() = '${MEMBER}' then array['${G1}'::uuid] else '{}'::uuid[] end $$;
    create function public.is_admin() returns boolean language sql stable as $$ select auth.uid() = '${ADMIN}' $$;
    create function public.current_company_id() returns uuid language sql stable as $$ select '${CO}'::uuid $$;
    create function public.user_whatsapp_phone(p uuid) returns text language sql stable as $$
      select case when p = '${NOPHONE}' then null else '5511999990000' end $$;
    create function public.queue_team_whatsapp(c uuid, u uuid, b text, l text, d text) returns void language sql as $$
      insert into public.team_whatsapp_queue (company_id, user_id, phone, body, link_path, dedupe_key) values (c, u, '5511999990000', b, l, d) on conflict do nothing $$;
  `);
  await db.exec(MIGRATION);
  // horário do envio = agora (no fuso da empresa), salvo se o teste pedir outro
  await db.query(
    `insert into public.app_settings (company_id, timezone, pending_daily_whats, pending_daily_whats_time, pending_daily_whats_template,
                                      pending_daily_whats_phones, pending_daily_whats_team, pending_daily_whats_group_ids, pending_daily_whats_times)
     values ($1, 'UTC', $2, coalesce($3, to_char((now() at time zone 'UTC') - interval '1 minute', 'HH24:MI')), $4, $5, $6, $7,
             coalesce($8::text[], array[coalesce($3, to_char((now() at time zone 'UTC') - interval '1 minute', 'HH24:MI'))]))`,
    [CO, opts.enabled ?? true, opts.time ?? null, opts.template ?? null, opts.phones ?? [], opts.team ?? true, opts.groupIds ?? [], opts.times ?? null],
  );
  await db.query(`insert into public.profiles values ($1, $4), ($2, $4), ($3, $4)`, [ADMIN, MEMBER, NOPHONE, CO]);
  await db.query(
    `insert into public.groups (id, company_id, name, pending_since, pending_count, sla_minutes) values
       ($1, $4, 'Cliente A', now() - interval '5 hours 20 minutes', 4, 60),
       ($2, $4, 'Cliente B', now() - interval '30 minutes', 1, 60),
       ($3, $4, 'Sem pendência', null, 0, 60)`,
    [G1, G2, G3, CO],
  );
  return db;
}

const run = async (db: PGlite) => (await db.query<{ n: number }>('select public.queue_pending_daily() as n')).rows[0].n;
const queue = async (db: PGlite) =>
  (await db.query<{ user_id: string; body: string; link_path: string }>('select user_id, body, link_path from public.team_whatsapp_queue order by user_id')).rows;

test('cada pessoa recebe só os grupos pendentes que enxerga, com o link da tela', async () => {
  const db = await setup();
  assert.equal(await run(db), 2); // quem não tem telefone não entra
  const rows = await queue(db);
  assert.deepEqual(rows.map((r) => r.user_id), [ADMIN, MEMBER]);
  const [admin, member] = rows;
  assert.match(admin.body, /2 grupo\(s\) ainda aguardando resposta \(1 fora do SLA\)/);
  assert.match(admin.body, /• \*Cliente A\* — há 5h 20min 🔴/);
  assert.match(admin.body, /• \*Cliente B\* — há 30min/);
  assert.ok(admin.body.indexOf('Cliente A') < admin.body.indexOf('Cliente B'), 'a mais antiga primeiro');
  assert.ok(!admin.body.includes('Sem pendência'));
  assert.match(member.body, /1 grupo\(s\)/);
  assert.ok(!member.body.includes('Cliente B'));
  assert.equal(admin.link_path, '/pending');
  assert.ok(admin.body.includes('{link}'), 'o worker troca {link} pelo endereço do painel');
});

test('um resumo por pessoa por dia: chamar de novo não repete', async () => {
  const db = await setup();
  assert.equal(await run(db), 2);
  assert.equal(await run(db), 0);
  assert.equal((await queue(db)).length, 2);
});

test('desligado, antes do horário ou depois da janela de 2 horas: não envia', async () => {
  assert.equal(await run(await setup({ enabled: false })), 0);
  const hour = new Date().getUTCHours();
  const far = `${String((hour + 5) % 24).padStart(2, '0')}:00`;
  assert.equal(await run(await setup({ time: far })), 0);
  const past = `${String((hour + 19) % 24).padStart(2, '0')}:00`; // 5 h atrás: fora da janela
  assert.equal(await run(await setup({ time: past })), 0);
});

test('sem grupos pendentes não manda nada', async () => {
  const db = await setup();
  await db.query('update public.groups set pending_since = null');
  assert.equal(await run(db), 0);
});

test('texto próprio com {total}, {grupos} e {data}; mais de 15 grupos viram "e mais N"', async () => {
  const db = await setup({ template: 'Resumo {data}: {total}\n{grupos}' });
  for (let i = 0; i < 16; i++) {
    await db.query(
      `insert into public.groups (id, company_id, name, pending_since, pending_count) values (gen_random_uuid(), $1, $2, now() - interval '10 minutes', 1)`,
      [CO, `Extra ${i}`],
    );
  }
  await run(db);
  const admin = (await queue(db)).find((r) => r.user_id === ADMIN)!;
  assert.match(admin.body, /^Resumo \d{2}\/\d{2}\/\d{4}: 18\n/);
  assert.match(admin.body, /… e mais 3 grupo\(s\)$/);
});

const phonesQueued = async (db: PGlite) =>
  (await db.query<{ phone: string; user_id: string | null; body: string; link_path: string }>(
    'select phone, user_id, body, link_path from public.team_whatsapp_queue where user_id is null order by phone',
  )).rows;

test('números escolhidos recebem o resumo com todos os grupos, além da equipe', async () => {
  const db = await setup({ phones: ['(11) 91234-5678', '5521987654321', '11912345678', 'lixo'] });
  assert.equal(await run(db), 4); // 2 pessoas + 2 números (o repetido e o inválido não contam)
  const rows = await phonesQueued(db);
  assert.deepEqual(rows.map((r) => r.phone), ['5511912345678', '5521987654321']);
  assert.match(rows[0].body, /2 grupo\(s\)/); // todos os grupos da empresa, não só os de um usuário
  assert.match(rows[0].body, /Cliente A/);
  assert.match(rows[0].body, /Cliente B/);
  assert.equal(rows[0].link_path, '/pending');
  assert.equal(await run(db), 0); // um por número por dia
});

test('só números, sem a equipe: desligar "enviar para a equipe"', async () => {
  const db = await setup({ phones: ['11912345678'], team: false });
  assert.equal(await run(db), 1);
  assert.equal((await queue(db)).filter((r) => r.user_id !== null).length, 0);
  assert.equal((await phonesQueued(db)).length, 1);
});

test('sem pendência, os números também não recebem', async () => {
  const db = await setup({ phones: ['11912345678'] });
  await db.query('update public.groups set pending_since = null');
  assert.equal(await run(db), 0);
});

const asUser = (db: PGlite, id: string) => db.exec(`select set_config('request.jwt.claim.sub', '${id}', false)`);

test('testar agora: manda a quem clicou e aos números, sem a equipe e fora do horário', async () => {
  const db = await setup({ time: '03:00', phones: ['11912345678'], team: true }); // fora da janela: o diário não sairia
  assert.equal(await run(db), 0);
  await asUser(db, ADMIN);
  const r = (await db.query<{ r: { queued: number; groups: number } }>('select public.send_pending_daily_test() as r')).rows[0].r;
  assert.deepEqual(r, { queued: 2, groups: 2 });
  const rows = (await db.query<{ phone: string; user_id: string | null; body: string }>('select phone, user_id, body from public.team_whatsapp_queue order by user_id nulls last')).rows;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].user_id, ADMIN);
  assert.equal(rows[1].phone, '5511912345678');
  for (const row of rows) assert.match(row.body, /^🧪 \*Teste\*\n/);
  // pode testar de novo (sem a trava de um por dia)
  assert.equal((await db.query<{ r: { queued: number } }>('select public.send_pending_daily_test() as r')).rows[0].r.queued, 2);
});

test('testar agora: só administrador; sem pendência não envia', async () => {
  const db = await setup({ phones: ['11912345678'] });
  await asUser(db, MEMBER);
  await assert.rejects(db.query('select public.send_pending_daily_test()'), /Só administradores/);
  await asUser(db, ADMIN);
  await db.query('update public.groups set pending_since = null');
  assert.deepEqual((await db.query<{ r: unknown }>('select public.send_pending_daily_test() as r')).rows[0].r, { queued: 0, groups: 0 });
});

test('a linha traz só o tempo sem resposta, sem a quantidade de mensagens', async () => {
  const db = await setup();
  await run(db);
  const admin = (await queue(db)).find((r) => r.user_id === ADMIN)!;
  assert.ok(!/\bmsg\b/.test(admin.body));
});

test('o mesmo grupo em dois números (mesmo jid) aparece uma vez, com a maior espera', async () => {
  const db = await setup({ team: true });
  await db.query("update public.groups set jid = 'a@g.us' where id = $1", [G1]);
  await db.query(
    `insert into public.groups (id, company_id, jid, name, pending_since, pending_count, sla_minutes)
     values (gen_random_uuid(), $1, 'a@g.us', 'Cliente A', now() - interval '1 hour', 2, 60)`,
    [CO],
  );
  await run(db);
  const admin = (await queue(db)).find((r) => r.user_id === ADMIN)!;
  assert.equal((admin.body.match(/Cliente A/g) ?? []).length, 1);
  assert.match(admin.body, /há 5h 20min/); // a cópia mais antiga vale
  assert.match(admin.body, /2 grupo\(s\)/); // Cliente A (uma vez) + Cliente B
});

test('horários: cada um vale até 2 horas depois ou até o próximo, o que vier antes', async () => {
  const db = await setup();
  const slot = async (local: string) =>
    (await db.query<{ s: string | null }>("select public.pending_daily_slot(array['09:00','10:00','18:00'], $1::timestamp) as s", [local])).rows[0].s;
  assert.equal(await slot('2026-01-05 08:59'), null);
  assert.equal(await slot('2026-01-05 09:30'), '09:00');
  assert.equal(await slot('2026-01-05 10:00'), '10:00'); // o 09:00 acaba quando o 10:00 começa
  assert.equal(await slot('2026-01-05 11:59'), '10:00');
  assert.equal(await slot('2026-01-05 12:00'), null);
  assert.equal(await slot('2026-01-05 19:59'), '18:00');
  assert.equal(await slot('2026-01-05 20:00'), null);
});

test('vários horários: o horário em vigor envia; o outro, longe, não', async () => {
  const hour = new Date().getUTCHours();
  const far = `${String((hour + 5) % 24).padStart(2, '0')}:00`;
  const near = new Date(Date.now() - 60_000).toISOString().slice(11, 16); // 1 min atrás (UTC)
  const db = await setup({ times: [far, near] });
  assert.equal(await run(db), 2);
  assert.equal(await run(db), 0);
  // outro horário do mesmo dia é outro resumo: simula dizendo que agora vale o outro
  await db.query('update public.app_settings set pending_daily_whats_times = $1', [[far]]);
  assert.equal(await run(db), 0);
});

test('grupos escolhidos recebem o resumo com todos os grupos pendentes', async () => {
  const db = await setup({ groupIds: [G3], team: false });
  assert.equal(await run(db), 1);
  const row = (await db.query<{ group_id: string; phone: string | null; body: string; link_path: string }>(
    'select group_id, phone, body, link_path from public.team_whatsapp_queue',
  )).rows[0];
  assert.equal(row.group_id, G3);
  assert.equal(row.phone, null);
  assert.match(row.body, /Cliente A/);
  assert.match(row.body, /Cliente B/);
  assert.equal(row.link_path, '/pending');
  assert.equal(await run(db), 0); // um por grupo por horário
});

test('grupo removido ou de outra empresa não recebe', async () => {
  const db = await setup({ groupIds: [G3, '00000000-0000-0000-0000-0000000000b9'], team: false });
  await db.query("update public.groups set removed_at = now() where id = $1", [G3]);
  await db.query("insert into public.groups (id, company_id, name) values ('00000000-0000-0000-0000-0000000000b9', '00000000-0000-0000-0000-0000000000c2', 'Outra empresa')");
  assert.equal(await run(db), 0);
});

test('testar agora também vai para os grupos escolhidos', async () => {
  const db = await setup({ groupIds: [G3], team: false });
  await asUser(db, ADMIN);
  const r = (await db.query<{ r: { queued: number } }>('select public.send_pending_daily_test() as r')).rows[0].r;
  assert.equal(r.queued, 2); // quem clicou + o grupo
  const grp = (await db.query<{ body: string }>('select body from public.team_whatsapp_queue where group_id is not null')).rows;
  assert.equal(grp.length, 1);
  assert.match(grp[0].body, /^🧪 \*Teste\*\n/);
});
