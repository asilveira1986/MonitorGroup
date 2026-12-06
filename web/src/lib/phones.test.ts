import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePhones } from './phones.ts';

test('parsePhones aceita vários números, acrescenta 55 e tira repetidos', () => {
  assert.deepEqual(parsePhones('(11) 91234-5678\n+55 21 98765-4321, 11912345678; 5511912345678'), {
    ok: true,
    list: ['5511912345678', '5521987654321'],
  });
  assert.deepEqual(parsePhones('  \n '), { ok: true, list: [] });
});

test('parsePhones recusa número que não parece telefone e diz qual', () => {
  assert.deepEqual(parsePhones('11912345678\n1234'), { ok: false, bad: '1234' });
});
