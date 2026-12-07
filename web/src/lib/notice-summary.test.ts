import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noticeSummary } from './notice-summary.ts';

test('noticeSummary mostra o texto salvo em uma linha só', () => {
  assert.equal(noticeSummary({ enabled: true, template: '📋 *Demanda* (nº {numero})\n{demanda}\n\n📅 {prazo}', defaultText: 'padrão' }), '📋 *Demanda* (nº {numero}) {demanda} 📅 {prazo}');
});

test('noticeSummary marca desligado, os horários e o texto padrão', () => {
  assert.equal(noticeSummary({ enabled: false, template: null, defaultText: 'Oi\n{link}' }), 'Desligado · texto padrão: Oi {link}');
  assert.equal(
    noticeSummary({ enabled: true, template: '  ', defaultText: 'Resumo', times: ['12:00:00', '18:00'] }),
    'às 12:00, 18:00 · texto padrão: Resumo',
  );
});
