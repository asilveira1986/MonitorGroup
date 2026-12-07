import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildParticipantEvent } from './group-events.js';

const known = [{ jid: '5511911112222@s.whatsapp.net', lid: '999@lid', phone: '5511911112222', name: 'João Lima' }];

test('alguém adiciona outra pessoa: added, com o autor e o nome conhecido', () => {
  const e = buildParticipantEvent({
    action: 'add',
    participants: [{ id: '5521988887777@s.whatsapp.net', name: 'Maria' }],
    author: '999@lid',
    authorPn: '5511911112222@s.whatsapp.net',
    known,
  })!;
  assert.equal(e.type, 'added');
  assert.deepEqual(e.people, [{ jid: '5521988887777@s.whatsapp.net', phone: '5521988887777', name: 'Maria' }]);
  assert.equal(e.actor?.name, 'João Lima');
  assert.equal(e.actor?.phone, '5511911112222');
  assert.equal(e.actor?.is_me, false);
});

test('a própria pessoa entra ou sai: joined e left, sem autor', () => {
  const p = [{ id: '5521988887777@s.whatsapp.net' }];
  const joined = buildParticipantEvent({ action: 'add', participants: p, author: '5521988887777@s.whatsapp.net' })!;
  assert.equal(joined.type, 'joined');
  assert.equal(joined.actor, null);
  const left = buildParticipantEvent({ action: 'remove', participants: p, author: '5521988887777@s.whatsapp.net' })!;
  assert.equal(left.type, 'left');
});

test('alguém remove outra pessoa: removed; o autor pode ser o número conectado', () => {
  const e = buildParticipantEvent({
    action: 'remove',
    participants: ['5521988887777@s.whatsapp.net'],
    author: '5511900000001@s.whatsapp.net',
    isMe: (who) => who === '5511900000001@s.whatsapp.net',
  })!;
  assert.equal(e.type, 'removed');
  assert.equal(e.actor?.is_me, true);
});

test('vários adicionados de uma vez, nome vindo do que o grupo já conhecia', () => {
  const e = buildParticipantEvent({
    action: 'add',
    participants: ['5511911112222@s.whatsapp.net', '5531977776666@s.whatsapp.net'],
    author: '5511900000001@s.whatsapp.net',
    known,
  })!;
  assert.equal(e.people.length, 2);
  assert.equal(e.people[0].name, 'João Lima');
  assert.equal(e.people[1].name, null);
});

test('promover, rebaixar e lista vazia não geram evento', () => {
  assert.equal(buildParticipantEvent({ action: 'promote', participants: ['a@s.whatsapp.net'] }), null);
  assert.equal(buildParticipantEvent({ action: 'demote', participants: ['a@s.whatsapp.net'] }), null);
  assert.equal(buildParticipantEvent({ action: 'add', participants: [] }), null);
});
