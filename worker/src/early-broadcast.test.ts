import assert from 'node:assert/strict';
import { test } from 'node:test';
import { earlyPayload, groupEarlyPayload, sendBroadcast, sendEarly } from './early-broadcast.js';

const input = { outgoingId: 'o1', chatId: 'c1', companyId: 'co1', waMessageId: 'WA1', body: 'Bom dia', senderName: 'Ana', sentAt: '2026-12-01T12:00:00.000Z' };

test('payload: linha provisória no formato dos avisos do banco, com id early-<id do WhatsApp> e ✓ (status 2)', () => {
  const p = earlyPayload(input);
  assert.equal(p.op, 'EARLY');
  assert.equal(p.table, 'private_messages');
  assert.deepEqual(
    [p.row.id, p.row.chat_id, p.row.wa_message_id, p.row.from_me, p.row.wa_status, p.row.outgoing_id, p.row.body, p.row.sender_name],
    ['early-WA1', 'c1', 'WA1', true, 2, 'o1', 'Bom dia', 'Ana'],
  );
});

test('envio: chama a API de Broadcast no canal privado da empresa; nunca lança', async () => {
  let call: { url: string; body: { messages: { topic: string; event: string; private: boolean }[] }; headers: Record<string, string> } | null = null;
  const ok = await sendEarly({ supabaseUrl: 'https://x.supabase.co/', serviceKey: 'KEY' }, input, async (url, init) => {
    call = { url, body: JSON.parse(init.body), headers: init.headers };
    return { ok: true };
  });
  assert.equal(ok, true);
  assert.equal(call!.url, 'https://x.supabase.co/realtime/v1/api/broadcast');
  assert.deepEqual([call!.body.messages[0].topic, call!.body.messages[0].event, call!.body.messages[0].private], ['private:co1', 'chg', true]);
  assert.equal(call!.headers.authorization, 'Bearer KEY');
  // falha de rede ou resposta de erro: só devolve false
  assert.equal(await sendEarly({ supabaseUrl: 'https://x', serviceKey: 'K' }, input, async () => { throw new Error('rede'); }), false);
  assert.equal(await sendEarly({ supabaseUrl: 'https://x', serviceKey: 'K' }, input, async () => ({ ok: false })), false);
});

test('grupo: aviso antecipado muda a fila para "enviada"; envio genérico vai ao canal privado do grupo', async () => {
  const p = groupEarlyPayload({ outgoingId: 'o1', groupId: 'g1', waMessageId: 'WA1', sentAt: '2026-12-01T12:00:00Z' });
  assert.deepEqual([p.table, p.op, p.row.id, p.row.status, p.row.wa_message_id, p.row.group_id], ['outgoing_messages', 'EARLY', 'o1', 'sent', 'WA1', 'g1']);
  let body: { messages: { topic: string; private: boolean }[] } | null = null;
  const ok = await sendBroadcast({ supabaseUrl: 'https://x.supabase.co', serviceKey: 'K' }, 'group:g1', p, async (_url, init) => {
    body = JSON.parse(init.body);
    return { ok: true };
  });
  assert.equal(ok, true);
  assert.deepEqual([body!.messages[0].topic, body!.messages[0].private], ['group:g1', true]);
  assert.equal(await sendBroadcast({ supabaseUrl: 'https://x', serviceKey: 'K' }, 't', p, async () => { throw new Error('rede'); }), false);
});
