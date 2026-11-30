import assert from 'node:assert/strict';
import test from 'node:test';
import { isBrazilianPhoneJid, JidCache, needsRedelivery, resolveDestination } from './jid-resolve.ts';

const WITH_9 = '5551996250257@s.whatsapp.net'; // como a conversa guardou
const REAL = '555196250257@s.whatsapp.net'; // como o WhatsApp conhece (conta antiga, sem o 9)

const counter = (answer: unknown) => {
  const calls: string[] = [];
  const lookup = async (phone: string) => {
    calls.push(phone);
    return answer as never;
  };
  return { calls, lookup };
};

test('quais endereços são telefone brasileiro', () => {
  assert.equal(isBrazilianPhoneJid(WITH_9), true);
  assert.equal(isBrazilianPhoneJid(REAL), true);
  assert.equal(isBrazilianPhoneJid('5511912345678@s.whatsapp.net'), true);
  assert.equal(isBrazilianPhoneJid('14155550123@s.whatsapp.net'), false);
  assert.equal(isBrazilianPhoneJid('123456789012@lid'), false);
  assert.equal(isBrazilianPhoneJid('5551@s.whatsapp.net'), false);
});

test('conversa com histórico e número com o 9 a mais: manda para o endereço que o WhatsApp conhece (caso Juci)', async () => {
  const cache = new JidCache();
  const { calls, lookup } = counter([{ exists: true, jid: REAL }]);
  const to = await resolveDestination({ jid: WITH_9, strict: false, cache, lookup });
  assert.equal(to, REAL);
  assert.deepEqual(calls, ['5551996250257']);
});

test('o endereço achado fica guardado: as próximas mensagens não consultam de novo', async () => {
  const cache = new JidCache();
  const { calls, lookup } = counter([{ exists: true, jid: `${REAL.split('@')[0]}:12@s.whatsapp.net` }]);
  assert.equal(await resolveDestination({ jid: WITH_9, strict: false, cache, lookup }), REAL, 'tira o dispositivo');
  assert.equal(await resolveDestination({ jid: WITH_9, strict: false, cache, lookup }), REAL);
  assert.equal(await resolveDestination({ jid: WITH_9, strict: true, cache, lookup }), REAL);
  assert.equal(calls.length, 1);
});

test('o guardado vence depois de algumas horas', async () => {
  let now = 1_000_000;
  const cache = new JidCache(() => now);
  const { calls, lookup } = counter([{ exists: true, jid: REAL }]);
  await resolveDestination({ jid: WITH_9, strict: false, cache, lookup });
  now += 7 * 3_600_000;
  await resolveDestination({ jid: WITH_9, strict: false, cache, lookup });
  assert.equal(calls.length, 2);
});

test('conversa com histórico: se a consulta falha ou não acha, mantém o endereço guardado (o envio não para)', async () => {
  const cache = new JidCache();
  assert.equal(await resolveDestination({ jid: WITH_9, strict: false, cache, lookup: counter([{ exists: false }]).lookup }), WITH_9);
  assert.equal(await resolveDestination({ jid: WITH_9, strict: false, cache, lookup: counter([]).lookup }), WITH_9);
  const boom = async () => {
    throw new Error('sem conexão');
  };
  assert.equal(await resolveDestination({ jid: WITH_9, strict: false, cache, lookup: boom }), WITH_9);
  // e nada disso fica guardado como se fosse resposta
  const { calls, lookup } = counter([{ exists: true, jid: REAL }]);
  assert.equal(await resolveDestination({ jid: WITH_9, strict: false, cache, lookup }), REAL);
  assert.equal(calls.length, 1);
});

test('conversa nova: sempre confere, e número sem WhatsApp é erro', async () => {
  const cache = new JidCache();
  await assert.rejects(() => resolveDestination({ jid: WITH_9, strict: true, cache, lookup: counter([{ exists: false }]).lookup }), /não tem WhatsApp/);
  await assert.rejects(() => resolveDestination({ jid: WITH_9, strict: true, cache, lookup: counter([]).lookup }), /não tem WhatsApp/);
  const boom = async () => {
    throw new Error('sem conexão');
  };
  await assert.rejects(() => resolveDestination({ jid: WITH_9, strict: true, cache, lookup: boom }), /sem conexão/);
  // estrangeiro, conversa nova: confere também
  const { calls, lookup } = counter([{ exists: true, jid: '14155550123@s.whatsapp.net' }]);
  assert.equal(await resolveDestination({ jid: '14155550123@s.whatsapp.net', strict: true, cache, lookup }), '14155550123@s.whatsapp.net');
  assert.equal(calls.length, 1);
});

test('fora do caso: histórico + número estrangeiro ou @lid não consulta nada', async () => {
  const cache = new JidCache();
  const { calls, lookup } = counter([{ exists: true, jid: 'x@s.whatsapp.net' }]);
  assert.equal(await resolveDestination({ jid: '14155550123@s.whatsapp.net', strict: false, cache, lookup }), '14155550123@s.whatsapp.net');
  assert.equal(await resolveDestination({ jid: '123456789012@lid', strict: false, cache, lookup }), '123456789012@lid');
  assert.equal(await resolveDestination({ jid: '123456789012@lid', strict: true, cache, lookup }), '123456789012@lid');
  assert.equal(calls.length, 0);
});

test('quais mensagens valem ser reenviadas ao endereço certo', () => {
  const now = Date.parse('2026-11-30T15:00:00Z');
  const base = { marked: false, chatJid: WITH_9, sentAt: '2026-11-30T11:29:00Z', status: null, gone: false, movedOn: false };
  assert.equal(needsRedelivery(base, now), true);
  assert.equal(needsRedelivery({ ...base, status: 1 }, now), true, 'sem confirmação de entrega');
  // não: já entregue/lida, apagada, já reenviada, estrangeira/@lid, antiga demais, sem data
  assert.equal(needsRedelivery({ ...base, status: 3 }, now), false);
  assert.equal(needsRedelivery({ ...base, status: 4 }, now), false);
  assert.equal(needsRedelivery({ ...base, gone: true }, now), false);
  assert.equal(needsRedelivery({ ...base, marked: true }, now), false);
  assert.equal(needsRedelivery({ ...base, chatJid: '14155550123@s.whatsapp.net' }, now), false);
  assert.equal(needsRedelivery({ ...base, chatJid: '123456789012@lid' }, now), false);
  assert.equal(needsRedelivery({ ...base, sentAt: '2026-11-20T11:29:00Z' }, now), false);
  assert.equal(needsRedelivery({ ...base, sentAt: null }, now), false);
  // a conversa já seguiu (o cliente respondeu ou uma mensagem da equipe chegou depois): não reenvia a antiga
  assert.equal(needsRedelivery({ ...base, movedOn: true }, now), false);
  assert.equal(needsRedelivery({ ...base, sentAt: '2026-11-23T15:00:01Z' }, now), true, 'dentro dos 7 dias');
});
