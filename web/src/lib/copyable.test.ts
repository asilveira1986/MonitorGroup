import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyableValues } from './copyable.ts';

test('Pix: chave e copia e cola viram botões de copiar', () => {
  const body = '💰 Valor: R$ 150,50\n💠 Pix\nFavorecido: Loja X\nChave (CPF): 12345678900\nCopia e cola: 000201abc';
  assert.deepEqual(copyableValues(body), [
    { label: 'Copiar chave Pix', value: '12345678900' },
    { label: 'Copiar Pix copia e cola', value: '000201abc' },
  ]);
});

test('botão "copiar" do WhatsApp e mensagem comum', () => {
  assert.deepEqual(copyableValues('📋 Copiar código: 34191.79001'), [{ label: 'Copiar código', value: '34191.79001' }]);
  assert.deepEqual(copyableValues('Chave de acesso fica com você'), []);
  assert.deepEqual(copyableValues(null), []);
});
