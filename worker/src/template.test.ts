import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { proto } from 'baileys';
import { extractContent } from './text.js';

const read = (m: proto.IMessage) => extractContent(m);

test('template (aviso do WhatsApp Business): título, texto, rodapé e botões', () => {
  assert.deepEqual(
    read({
      templateMessage: {
        hydratedTemplate: {
          hydratedTitleText: 'Pedido confirmado',
          hydratedContentText: 'Olá, Ana! Seu pedido 123 foi confirmado.',
          hydratedFooterText: 'Loja X',
          hydratedButtons: [
            { quickReplyButton: { displayText: 'Falar com atendente', id: '1' } },
            { urlButton: { displayText: 'Acompanhar', url: 'https://loja.x/123' } },
            { callButton: { displayText: 'Ligar', phoneNumber: '+5511999998888' } },
          ],
        },
      },
    }),
    {
      type: 'text',
      body: '*Pedido confirmado*\nOlá, Ana! Seu pedido 123 foi confirmado.\n_Loja X_\n🔘 Falar com atendente\n🔗 Acompanhar: https://loja.x/123\n📞 Ligar: +5511999998888',
    },
  );
});

test('template dentro de "ver uma vez" e interativo com botões novos', () => {
  const r = read({
    viewOnceMessage: {
      message: {
        interactiveMessage: {
          header: { title: 'Boleto disponível' },
          body: { text: 'Vencimento 10/11' },
          footer: { text: 'Financeiro' },
          nativeFlowMessage: {
            buttons: [
              { name: 'cta_copy', buttonParamsJson: JSON.stringify({ display_text: 'Copiar código', copy_code: '34191.79001' }) },
              { name: 'quick_reply', buttonParamsJson: JSON.stringify({ display_text: 'Já paguei', id: 'x' }) },
            ],
          },
        },
      },
    },
  });
  assert.deepEqual(r, { type: 'text', body: '*Boleto disponível*\nVencimento 10/11\n_Financeiro_\n📋 Copiar código: 34191.79001\n🔘 Já paguei' });
});

test('botões, lista e as respostas a eles', () => {
  assert.equal(
    read({ buttonsMessage: { contentText: 'Confirma a visita?', footerText: 'Agenda', buttons: [{ buttonText: { displayText: 'Sim' } }, { buttonText: { displayText: 'Não' } }] } })?.body,
    'Confirma a visita?\n_Agenda_\n🔘 Sim\n🔘 Não',
  );
  assert.equal(
    read({ listMessage: { title: 'Menu', description: 'Escolha', buttonText: 'Opções', sections: [{ rows: [{ title: 'Boleto' }, { title: 'Suporte', description: 'técnico' }] }] } })?.body,
    '*Menu*\nEscolha\n📋 Opções\n▫️ Boleto\n▫️ Suporte — técnico',
  );
  assert.deepEqual(read({ templateButtonReplyMessage: { selectedDisplayText: 'Falar com atendente' } }), { type: 'text', body: 'Falar com atendente' });
  assert.deepEqual(read({ buttonsResponseMessage: { selectedDisplayText: 'Sim' } }), { type: 'text', body: 'Sim' });
  assert.deepEqual(read({ listResponseMessage: { title: 'Boleto' } }), { type: 'text', body: 'Boleto' });
});

test('template sem texto continua como template', () => {
  assert.deepEqual(read({ templateMessage: { hydratedTemplate: {} } }), { type: 'template', body: null });
});

test('Pix enviado como botão interativo mostra favorecido, chave e valor', () => {
  const r = read({
    interactiveMessage: {
      nativeFlowMessage: {
        buttons: [
          {
            name: 'payment_info',
            buttonParamsJson: JSON.stringify({
              currency: 'BRL',
              total_amount: { value: 15050, offset: 100 },
              reference_id: 'ABC1',
              payment_settings: [{ type: 'pix_static_code', pix_static_code: { merchant_name: 'Loja X', key: '12345678900', key_type: 'CPF' } }],
            }),
          },
        ],
      },
    },
  });
  assert.equal(r?.type, 'text');
  assert.match(r?.body ?? '', /Favorecido: Loja X/);
  assert.match(r?.body ?? '', /Chave \(CPF\): 12345678900/);
  assert.match(r?.body ?? '', /Valor: R\$\s?150,50/);
});

test('templateRaw guarda o conteúdo da mensagem interativa e ignora as demais', async () => {
  const { templateRaw } = await import('./template.js');
  const raw = templateRaw({ interactiveMessage: { body: { text: 'oi' }, nativeFlowMessage: { buttons: [{ name: 'payment_info', buttonParamsJson: '{}' }] } } });
  assert.deepEqual(raw, { interactiveMessage: { body: { text: 'oi' }, nativeFlowMessage: { buttons: [{ name: 'payment_info', buttonParamsJson: '{}' }] } } });
  assert.equal(templateRaw({ conversation: 'oi' }), null);
});
