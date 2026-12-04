import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_STAGES, DelayStats, realtimeRetryMs, SerialRunner, STAGE_OF_TABLE, WantedStages, wakeFromBroadcast } from './outbox-fast.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('uma execução por vez para a mesma chave, na ordem; chaves diferentes andam juntas', async () => {
  const runner = new SerialRunner<string>();
  const log: string[] = [];
  const job = (name: string, ms: number) => async () => {
    log.push(`começa ${name}`);
    await sleep(ms);
    log.push(`termina ${name}`);
    return name;
  };
  const a1 = runner.run('A', job('A1', 30));
  const a2 = runner.run('A', job('A2', 5));
  const b1 = runner.run('B', job('B1', 5));
  assert.deepEqual(await Promise.all([a1, a2, b1]), ['A1', 'A2', 'B1']);
  assert.ok(log.indexOf('termina A1') < log.indexOf('começa A2'), 'A2 só começa quando A1 termina');
  assert.ok(log.indexOf('começa B1') < log.indexOf('termina A1'), 'B não espera A');
});

test('pedidos durante uma execução viram uma execução só (não uma para cada pedido)', async () => {
  const runner = new SerialRunner<number>();
  let runs = 0;
  const fn = async () => {
    runs += 1;
    await sleep(20);
    return runs;
  };
  const first = runner.run('A', fn);
  const rest = [runner.run('A', fn), runner.run('A', fn), runner.run('A', fn)];
  const results = await Promise.all([first, ...rest]);
  assert.equal(runs, 2, 'a em andamento + uma seguinte para os três pedidos');
  assert.deepEqual(results, [1, 2, 2, 2]);
  // depois de tudo terminar, o próximo pedido começa na hora
  assert.equal(await runner.run('A', fn), 3);
});

test('uma execução que falha não trava a fila', async () => {
  const runner = new SerialRunner<string>();
  const bad = runner.run('A', async () => {
    await sleep(5);
    throw new Error('falhou');
  });
  const good = runner.run('A', async () => 'ok');
  await assert.rejects(bad, /falhou/);
  assert.equal(await good, 'ok');
  assert.equal(await runner.run('A', async () => 'de novo'), 'de novo');
});

test('etapas pedidas acumulam e saem na ordem das filas; levar zera', () => {
  const w = new WantedStages();
  w.add('A', ['private']);
  w.add('A', ['groups', 'private']);
  assert.deepEqual(w.take('A'), ['groups', 'private']);
  assert.deepEqual(w.take('A'), []);
  w.add('B', ALL_STAGES);
  assert.deepEqual(w.take('B'), ALL_STAGES);
  assert.equal(STAGE_OF_TABLE.private_outgoing, 'private');
  assert.equal(STAGE_OF_TABLE.outgoing_messages, 'groups');
});

test('estatística de espera: média, p95 e máximo; zera ao resumir', () => {
  const s = new DelayStats();
  assert.equal(s.flush(), null);
  for (const ms of [10, 20, 30, 40, 1000]) s.record(ms);
  const r = s.flush()!;
  assert.equal(r.messages, 5);
  assert.equal(r.avgMs, 220);
  assert.equal(r.maxMs, 1000);
  assert.equal(r.p95Ms, 1000);
  assert.equal(s.flush(), null);
  s.record(-5);
  assert.equal(s.flush()!.maxMs, 0, 'negativo vira zero');
});

test('espera para reabrir o Realtime cresce até o teto', () => {
  assert.equal(realtimeRetryMs(1), 2_000);
  assert.equal(realtimeRetryMs(2), 4_000);
  assert.ok(realtimeRetryMs(3) > realtimeRetryMs(2));
  assert.equal(realtimeRetryMs(20), 30_000);
});

test('wakeFromBroadcast só acorda com mensagem nova e pendente na fila privada', () => {
  const row = { id: 'o1', instance_id: 'i1', status: 'pending' };
  assert.deepEqual(wakeFromBroadcast({ table: 'private_outgoing', op: 'INSERT', row }), { table: 'private_outgoing', instanceId: 'i1', id: 'o1' });
  // sem status no aviso também vale (a linha acabou de entrar)
  assert.deepEqual(wakeFromBroadcast({ table: 'private_outgoing', op: 'INSERT', row: { id: 'o1', instance_id: 'i1' } }), { table: 'private_outgoing', instanceId: 'i1', id: 'o1' });
  // atualização, outra tabela, outro status, aviso antecipado e lixo: nada
  assert.equal(wakeFromBroadcast({ table: 'private_outgoing', op: 'UPDATE', row }), null);
  assert.equal(wakeFromBroadcast({ table: 'private_messages', op: 'INSERT', row }), null);
  assert.equal(wakeFromBroadcast({ table: 'private_outgoing', op: 'INSERT', row: { ...row, status: 'sent' } }), null);
  assert.equal(wakeFromBroadcast({ table: 'private_messages', op: 'EARLY', row }), null);
  assert.equal(wakeFromBroadcast({ table: 'private_outgoing', op: 'INSERT', row: { id: 'o1' } }), null);
  assert.equal(wakeFromBroadcast(null), null);
  assert.equal(wakeFromBroadcast('x'), null);
});
