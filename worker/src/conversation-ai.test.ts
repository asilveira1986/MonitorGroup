import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AnalysisSchema,
  MAX_MESSAGE_CHARS,
  MAX_TRANSCRIPT_MESSAGES,
  buildTranscript,
  cacheKeyOf,
  maskSensitive,
  statusOf,
  toFollowup,
  type ConversationAnalysis,
} from './conversation-ai-core.js';
import type { FollowupMessage } from './followup.js';

const T0 = Date.UTC(2026, 4, 14, 13, 0, 0); // 14/05 10:00 em São Paulo
const msg = (over: Partial<FollowupMessage> & { id: string; at: number }): FollowupMessage => ({
  fromTeam: false,
  type: 'text',
  body: 'oi',
  sender: 'Maria',
  opensPending: true,
  closes: false,
  ...over,
});
const analysis = (over: Partial<ConversationAnalysis> = {}): ConversationAnalysis => ({
  situacao: 'aguardando_resposta',
  aguardando_de: 'empresa',
  resumo: 'Cliente aguarda a segunda via do boleto',
  motivo: 'O cliente pediu o boleto e ninguém respondeu.',
  mensagem_ref: 1,
  confianca: 'alta',
  ...over,
});

test('maskSensitive: e-mail, CPF, CNPJ, telefone e números longos saem do texto', () => {
  assert.equal(maskSensitive('escreva para ana.silva@empresa.com.br'), 'escreva para [e-mail]');
  assert.equal(maskSensitive('meu cpf 123.456.789-09'), 'meu cpf [cpf]');
  assert.equal(maskSensitive('cpf 12345678909'), 'cpf [número]'); // sem pontuação cai na regra geral dos números
  assert.equal(maskSensitive('cnpj 12.345.678/0001-90'), 'cnpj [cnpj]');
  assert.equal(maskSensitive('liga no (11) 98765-4321 ou +55 11 98765-4321'), 'liga no [número] ou [número]');
  assert.equal(maskSensitive('boleto 34191.79001 01043.510047 91020.150008 5 91070026000'), 'boleto [número]');
});

test('maskSensitive: valores, datas e números curtos continuam legíveis', () => {
  assert.equal(maskSensitive('paguei R$ 1.234,56 em 10/05/2026'), 'paguei R$ 1.234,56 em 10/05/2026');
  assert.equal(maskSensitive('preciso de 3 vias, protocolo 4521'), 'preciso de 3 vias, protocolo 4521');
});

test('buildTranscript: numera as mensagens, marca cliente/equipe, arquivos e reações', () => {
  const messages = [
    msg({ id: 'a', at: T0, body: 'Preciso do boleto', sender: 'Maria' }),
    msg({ id: 'b', at: T0 + 60_000, fromTeam: true, body: 'Vou verificar', sender: 'João' }),
    msg({ id: 'c', at: T0 + 120_000, type: 'image', body: null, sender: 'Maria' }),
  ];
  const { text, refs } = buildTranscript(messages, { timeZone: 'America/Sao_Paulo', now: T0 + 180_000, teamReactions: [{ messageId: 'c', at: T0 + 150_000 }] });
  const lines = text.split('\n');
  assert.equal(lines[0], 'Agora: 14/05 10:03');
  assert.equal(lines[2], '[1] 14/05 10:00 CLIENTE (Maria): Preciso do boleto');
  assert.equal(lines[3], '[2] 14/05 10:01 EQUIPE (João): Vou verificar');
  assert.equal(lines[4], '[3] 14/05 10:02 CLIENTE (Maria): [imagem]');
  assert.match(lines[5], /↳ a equipe reagiu/);
  assert.equal(refs.get(2)?.id, 'b');
});

test('buildTranscript: ordena pela hora, mascara dados e marca mensagem automática e conversa entre clientes', () => {
  const messages = [
    msg({ id: 'b', at: T0 + 60_000, fromTeam: true, body: 'Obrigado pelo contato', closes: true, sender: 'Bot' }),
    msg({ id: 'a', at: T0, body: 'Meu e-mail é ana@x.com, cpf 123.456.789-09', elsewhere: true, sender: '5511987654321' }),
  ];
  const { text } = buildTranscript(messages, { timeZone: 'America/Sao_Paulo', now: T0 + 120_000 });
  assert.match(text, /\[1\].*CLIENTE \(\[número\]\): Meu e-mail é \[e-mail\], cpf \[cpf\] \(conversa entre clientes\)/);
  assert.match(text, /\[2\].*EQUIPE \(Bot\): Obrigado pelo contato \(mensagem automática\)/);
});

test('buildTranscript: limita a quantidade e o tamanho das mensagens e ignora texto vazio', () => {
  const many = Array.from({ length: MAX_TRANSCRIPT_MESSAGES + 10 }, (_, i) => msg({ id: `m${i}`, at: T0 + i * 1000, body: 'x'.repeat(MAX_MESSAGE_CHARS * 2) }));
  many.push(msg({ id: 'vazio', at: T0 + 999_000, body: '   ' }));
  const { text, refs } = buildTranscript(many, { timeZone: 'America/Sao_Paulo', now: T0 + 1_000_000 });
  assert.equal(refs.size, MAX_TRANSCRIPT_MESSAGES);
  assert.equal(refs.get(1)?.id, 'm10'); // 50 mensagens, ficam as 40 mais recentes (m10 a m49)
  assert.ok(!text.includes('x'.repeat(MAX_MESSAGE_CHARS + 1)));
  assert.ok(![...refs.values()].some((m) => m.id === 'vazio'));
});

test('statusOf: dúvida ou confiança baixa não decidem; o resto vira o vocabulário das regras', () => {
  assert.equal(statusOf(analysis()), 'company');
  assert.equal(statusOf(analysis({ aguardando_de: 'cliente', resumo: 'Equipe aguarda o RG' })), 'client');
  assert.equal(statusOf(analysis({ situacao: 'encerrado', aguardando_de: 'ninguem', mensagem_ref: 0 })), 'resolved');
  assert.equal(statusOf(analysis({ situacao: 'incerto', aguardando_de: 'ninguem' })), null);
  assert.equal(statusOf(analysis({ confianca: 'baixa' })), null);
  // aguardando sem dizer de quem: não dá para decidir
  assert.equal(statusOf(analysis({ aguardando_de: 'ninguem' })), null);
});

test('toFollowup: liga a resposta à mensagem real (trecho, início, quem escreveu)', () => {
  const messages = [msg({ id: 'a', at: T0, body: 'Preciso da segunda via do boleto, por favor', sender: 'Maria' })];
  const { refs } = buildTranscript(messages, { timeZone: 'America/Sao_Paulo', now: T0 + 1000 });
  const f = toFollowup(analysis(), refs, 'claude-haiku-5-5');
  assert.ok(f);
  assert.equal(f.status, 'company');
  assert.equal(f.kind, 'ai');
  assert.equal(f.reason, 'Cliente aguarda a segunda via do boleto');
  assert.equal(f.messageId, 'a');
  assert.equal(f.since, T0);
  assert.equal(f.actor, 'Maria');
  assert.equal(f.excerpt, 'Preciso da segunda via do boleto, por favor');
  assert.match(f.why, /Análise da IA \(claude-haiku-5-5, confiança alta\)/);
});

test('toFollowup: encerrado não aponta mensagem; referência inválida não quebra; dúvida devolve null', () => {
  const { refs } = buildTranscript([msg({ id: 'a', at: T0 })], { timeZone: 'America/Sao_Paulo', now: T0 + 1000 });
  const closed = toFollowup(analysis({ situacao: 'encerrado', aguardando_de: 'ninguem', resumo: '', mensagem_ref: 1 }), refs, 'm');
  assert.equal(closed?.status, 'resolved');
  assert.equal(closed?.reason, 'Assunto encerrado');
  assert.equal(closed?.messageId, null);
  const bad = toFollowup(analysis({ mensagem_ref: 99, resumo: '' }), refs, 'm');
  assert.equal(bad?.status, 'company');
  assert.equal(bad?.messageId, null);
  assert.equal(bad?.reason, 'Aguardando resposta da empresa');
  assert.equal(toFollowup(analysis({ situacao: 'incerto', aguardando_de: 'ninguem' }), refs, 'm'), null);
});

test('cacheKeyOf: muda com a última mensagem, a quantidade e as reações', () => {
  const a = [msg({ id: 'a', at: T0 }), msg({ id: 'b', at: T0 + 1000 })];
  const base = cacheKeyOf(a);
  assert.equal(base, cacheKeyOf([...a].reverse())); // a ordem de entrada não importa
  assert.notEqual(base, cacheKeyOf([...a, msg({ id: 'c', at: T0 + 2000 })]));
  assert.notEqual(base, cacheKeyOf(a, [{ messageId: 'b', at: T0 + 1500 }]));
});

test('AnalysisSchema: aceita a resposta do modelo e recusa valores fora da lista', () => {
  assert.ok(AnalysisSchema.safeParse(analysis()).success);
  assert.ok(!AnalysisSchema.safeParse({ ...analysis(), situacao: 'talvez' }).success);
  assert.ok(!AnalysisSchema.safeParse({ ...analysis(), mensagem_ref: 1.5 }).success);
});
