import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeChatOf, belongsToColleague, buildActiveIndex, phoneKey, type ActiveChat } from './active-chat.ts';

const chat = (id: string, jid: string, phone: string | null, assigned: string | null, last: string | null = null): ActiveChat => ({ id, jid, phone, assigned_to: assigned, last_message_at: last });

test('phoneKey: celular brasileiro com e sem o 9 vira a mesma chave; outros números só os dígitos', () => {
  assert.equal(phoneKey('+55 (51) 99999-1234'), '555199991234'.slice(0, 4) + '99991234');
  assert.equal(phoneKey('555199991234'), phoneKey('5551999991234'));
  assert.equal(phoneKey('5551999991234'), phoneKey('55 51 9999-1234'));
  assert.equal(phoneKey('(51) 99999-1234'), phoneKey('5551999991234')); // sem o código do país
  assert.equal(phoneKey('+44 20 7946 0958'), '442079460958'); // estrangeiro (12 dígitos ou mais): só os dígitos
  assert.equal(phoneKey(null), null);
  assert.equal(phoneKey(''), null);
});

test('conversa ativa do contato: pelo identificador, pelo telefone (com ou sem o 9) e a mais recente quando há mais de uma', () => {
  const idx = buildActiveIndex([
    chat('a', '5551999991234@s.whatsapp.net', '5551999991234', 'u2', '2026-12-01T10:00:00Z'),
    chat('b', '5551999991234@lid', '5551999991234', 'u3', '2026-12-02T10:00:00Z'),
    chat('c', '5511988887777@s.whatsapp.net', null, null),
  ]);
  assert.equal(activeChatOf({ jid: '5551999991234@s.whatsapp.net', phone: null }, idx)?.id, 'a');
  assert.equal(activeChatOf({ jid: 'contact:x', phone: '555199991234' }, idx)?.id, 'b'); // sem o 9, a mais recente
  assert.equal(activeChatOf({ jid: 'contact:y', phone: '(11) 98888-7777' }, idx)?.id, 'c'); // telefone só no jid da conversa
  assert.equal(activeChatOf({ jid: 'contact:z', phone: '5599900001111' }, idx), null);
});

test('avisa só quando a conversa aberta é de outra pessoa', () => {
  assert.equal(belongsToColleague(chat('a', 'j', null, 'u2'), 'u1'), true);
  assert.equal(belongsToColleague(chat('a', 'j', null, 'u1'), 'u1'), false); // minha
  assert.equal(belongsToColleague(chat('a', 'j', null, null), 'u1'), false); // aguardando, sem responsável
  assert.equal(belongsToColleague(null, 'u1'), false);
});
