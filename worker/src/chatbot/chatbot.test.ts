import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asksForMenu, createChatbot, fillVars, matchOption, menuText, type ChatbotMessage } from './service.js';
import type { ChatbotTest, ChatState, ChatbotOption, ChatbotPoll, ChatbotSession, ChatbotSettings, ChatbotStore, HandoffAlert } from './types.js';

const OPTIONS: ChatbotOption[] = [
  { id: 'o1', label: 'Financeiro', kind: 'sector', sectorId: 's1', sectorName: 'Financeiro', reply: '' },
  { id: 'o2', label: 'Horário de atendimento', kind: 'message', sectorId: null, sectorName: null, reply: 'Atendemos de segunda a sexta, das 8h às 18h.' },
  { id: 'o3', label: 'Falar com atendente', kind: 'human', sectorId: null, sectorName: null, reply: '' },
];

const SETTINGS: ChatbotSettings = {
  companyId: 'c1',
  enabled: true,
  menuStyle: 'numbered',
  welcomeMessage: 'Olá, {nome}!',
  menuPrompt: 'Escolha uma opção:',
  invalidMessage: 'Não entendi.',
  handoffMessage: 'Avisamos o setor {setor}.',
  resetHours: 12,
  maxInvalid: 2,
  options: OPTIONS,
};

function setup(over: { settings?: ChatbotSettings | null; chat?: ChatState | null; testActive?: boolean; pending?: ChatbotTest[] } = {}) {
  const marks: { id: string; status: string; error?: string }[] = [];
  const sent: string[] = [];
  const polls: { question: string; options: string[] }[] = [];
  const savedPolls = new Map<string, ChatbotPoll>();
  const alerts: HandoffAlert[] = [];
  const sessions = new Map<string, ChatbotSession & { option?: string | null }>();
  let clock = new Date('2026-12-11T12:00:00Z');
  const store: ChatbotStore = {
    getSettings: async () => (over.settings === undefined ? SETTINGS : over.settings),
    getChatState: async () => (over.chat === undefined ? { assignedTo: null, closedAt: null } : over.chat),
    getSession: async (id) => sessions.get(id) ?? null,
    saveSession: async (s) => {
      sessions.set(s.chatId, { chatId: s.chatId, status: s.status, invalidCount: s.invalidCount, updatedAt: s.at, option: s.option?.label ?? null });
    },
    createHandoffAlert: async (a) => void alerts.push(a),
    savePoll: async (p) => void savedPolls.set(p.pollWaId, { pollWaId: p.pollWaId, companyId: p.companyId, chatId: p.chatId, instanceId: p.instanceId, jid: p.jid, optionIds: p.optionIds }),
    getPoll: async (id) => savedPolls.get(id) ?? null,
    hasActiveTest: async () => over.testActive ?? false,
    listPendingTests: async () => over.pending ?? [],
    resetSessionsByPhone: async () => undefined,
    markTest: async (id, status, info) => void marks.push({ id, status, error: info.error }),
  };
  const bot = createChatbot({
    store,
    sender: {
      sendText: async (r) => (sent.push(r.text), 'id'),
      sendPoll: async (r) => (polls.push({ question: r.question, options: r.options }), sent.push(`[enquete] ${r.question}`), { id: `poll${polls.length}`, message: '{}' }),
    },
    logger: { info() {}, warn() {}, error() {} },
    now: () => clock,
  });
  const msg = (text: string | null): ChatbotMessage => ({ companyId: 'c1', instanceId: 'i1', chatId: 'chat1', jid: '5511@s.whatsapp.net', clientName: 'Maria Silva', text, sentAt: clock });
  return { bot, sent, polls, marks, alerts, sessions, msg, advance: (h: number) => (clock = new Date(clock.getTime() + h * 3_600_000)) };
}

test('matchOption aceita número, texto e ignora acento', () => {
  assert.equal(matchOption('2', OPTIONS), 1);
  assert.equal(matchOption('financeiro', OPTIONS), 0);
  assert.equal(matchOption('HORARIO de atendimento!', OPTIONS), 1);
  assert.equal(matchOption('9', OPTIONS), -1);
  assert.equal(matchOption('bom dia', OPTIONS), -1);
});

test('asksForMenu, fillVars e menuText', () => {
  assert.ok(asksForMenu('0') && asksForMenu('Menu') && asksForMenu('Voltar'));
  assert.ok(!asksForMenu('financeiro'));
  assert.equal(fillVars('Olá, {nome}! Setor {setor}.', { nome: 'Maria Silva', setor: 'Fiscal' }), 'Olá, Maria! Setor Fiscal.');
  assert.equal(menuText('Escolha:', OPTIONS.slice(0, 2)), 'Escolha:\n\n*1* - Financeiro\n*2* - Horário de atendimento');
});

test('desligado ou sem configuração: não responde nada', async () => {
  for (const settings of [null, { ...SETTINGS, enabled: false }, { ...SETTINGS, options: [] }]) {
    const t = setup({ settings });
    assert.equal(await t.bot.handleMessage(t.msg('oi')), false);
    assert.equal(t.sent.length, 0);
    assert.equal(t.sessions.size, 0);
  }
});

test('primeira mensagem: boas-vindas com o menu numerado', async () => {
  const t = setup();
  assert.equal(await t.bot.handleMessage(t.msg('oi')), true);
  assert.equal(t.sent.length, 1);
  assert.match(t.sent[0]!, /^Olá, Maria!\n\nEscolha uma opção:\n\n\*1\* - Financeiro\n\*2\* - Horário de atendimento\n\*3\* - Falar com atendente$/);
  assert.equal(t.sessions.get('chat1')?.status, 'menu');
});

test('conversa com atendente responsável aberta: o robô não se mete', async () => {
  const t = setup({ chat: { assignedTo: 'u1', closedAt: null } });
  assert.equal(await t.bot.handleMessage(t.msg('oi')), false);
  assert.equal(t.sent.length, 0);
  // finalizada: volta a valer
  const t2 = setup({ chat: { assignedTo: 'u1', closedAt: new Date() } });
  assert.equal(await t2.bot.handleMessage(t2.msg('oi')), true);
});

test('escolha de setor: avisa o cliente, registra e cria o aviso para o setor', async () => {
  const t = setup();
  await t.bot.handleMessage(t.msg('oi'));
  await t.bot.handleMessage(t.msg('1'));
  assert.equal(t.sent.at(-1), 'Avisamos o setor Financeiro.');
  assert.equal(t.sessions.get('chat1')?.status, 'handoff');
  assert.equal(t.alerts.length, 1);
  assert.equal(t.alerts[0]!.sectorId, 's1');
  // direcionada: silêncio até o prazo de recomeçar
  const before = t.sent.length;
  assert.equal(await t.bot.handleMessage(t.msg('alguém aí?')), false);
  assert.equal(t.sent.length, before);
  t.advance(13);
  assert.equal(await t.bot.handleMessage(t.msg('oi de novo')), true);
  assert.match(t.sent.at(-1)!, /Escolha uma opção/);
});

test('opção de mensagem personalizada responde e mantém o menu aberto', async () => {
  const t = setup();
  await t.bot.handleMessage(t.msg('oi'));
  await t.bot.handleMessage(t.msg('Horário de atendimento'));
  assert.match(t.sent.at(-1)!, /^Atendemos de segunda a sexta, das 8h às 18h\.\n\nPara ver as opções de novo, responda \*0\*\.$/);
  assert.equal(t.sessions.get('chat1')?.status, 'menu');
  assert.equal(t.alerts.length, 0);
  await t.bot.handleMessage(t.msg('3'));
  assert.equal(t.sessions.get('chat1')?.status, 'handoff');
  assert.match(t.alerts[0]!.title, /pediu um atendente/);
});

test('resposta inválida: repete o menu e, passando do limite, chama um atendente', async () => {
  const t = setup();
  await t.bot.handleMessage(t.msg('oi'));
  await t.bot.handleMessage(t.msg('blá'));
  assert.match(t.sent.at(-1)!, /^Não entendi\./);
  await t.bot.handleMessage(t.msg(null)); // áudio/imagem
  assert.match(t.sent.at(-1)!, /^Não entendi\./);
  await t.bot.handleMessage(t.msg('???'));
  assert.equal(t.sessions.get('chat1')?.status, 'handoff');
  assert.equal(t.alerts.length, 1);
});

test('"0" mostra o menu de novo', async () => {
  const t = setup();
  await t.bot.handleMessage(t.msg('oi'));
  await t.bot.handleMessage(t.msg('blá'));
  await t.bot.handleMessage(t.msg('0'));
  assert.match(t.sent.at(-1)!, /^Escolha uma opção:/);
  assert.equal(t.sessions.get('chat1')?.invalidCount, 0);
});

const POLL: ChatbotSettings = { ...SETTINGS, menuStyle: 'poll' };

test('enquete: boas-vindas em texto e o menu como enquete', async () => {
  const t = setup({ settings: POLL });
  await t.bot.handleMessage(t.msg('oi'));
  assert.deepEqual(t.sent, ['Olá, Maria!', '[enquete] Escolha uma opção:']);
  assert.deepEqual(t.polls[0]!.options, ['Financeiro', 'Horário de atendimento', 'Falar com atendente']);
});

test('enquete: o voto direciona para o setor, igual ao número digitado', async () => {
  const t = setup({ settings: POLL });
  await t.bot.handleMessage(t.msg('oi'));
  assert.equal(await t.bot.handleVote({ pollWaId: 'poll1', optionIndex: 0, voterName: 'Maria Silva' }), true);
  assert.equal(t.sent.at(-1), 'Avisamos o setor Financeiro.');
  assert.equal(t.sessions.get('chat1')?.status, 'handoff');
  assert.equal(t.alerts[0]!.sectorId, 's1');
  // voto repetido (ou antigo) depois de direcionada: ignorado
  const before = t.sent.length;
  assert.equal(await t.bot.handleVote({ pollWaId: 'poll1', optionIndex: 2, voterName: null }), false);
  assert.equal(t.sent.length, before);
});

test('enquete: opção de mensagem responde e envia a enquete de novo', async () => {
  const t = setup({ settings: POLL });
  await t.bot.handleMessage(t.msg('oi'));
  await t.bot.handleVote({ pollWaId: 'poll1', optionIndex: 1, voterName: null });
  assert.equal(t.sent.at(-2), 'Atendemos de segunda a sexta, das 8h às 18h.');
  assert.equal(t.sent.at(-1), '[enquete] Escolha uma opção:');
  assert.equal(t.polls.length, 2);
  assert.equal(t.sessions.get('chat1')?.status, 'menu');
});

test('enquete: texto inválido reenvia o aviso e a enquete; número digitado continua valendo', async () => {
  const t = setup({ settings: POLL });
  await t.bot.handleMessage(t.msg('oi'));
  await t.bot.handleMessage(t.msg('blá'));
  assert.deepEqual(t.sent.slice(-2), ['Não entendi.', '[enquete] Escolha uma opção:']);
  await t.bot.handleMessage(t.msg('1'));
  assert.equal(t.sessions.get('chat1')?.status, 'handoff');
});

test('enquete: voto sem enquete conhecida, desligado ou com o menu alterado não faz nada', async () => {
  const t = setup({ settings: POLL });
  assert.equal(await t.bot.handleVote({ pollWaId: 'nenhuma', optionIndex: 0, voterName: null }), false);
  const off = setup({ settings: { ...POLL, enabled: false } });
  assert.equal(await off.bot.handleVote({ pollWaId: 'poll1', optionIndex: 0, voterName: null }), false);
  await t.bot.handleMessage(t.msg('oi'));
  assert.equal(await t.bot.handleVote({ pollWaId: 'poll1', optionIndex: 7, voterName: null }), false);
});

test('teste: o número em teste recebe o chatbot mesmo desligado, sem avisar o setor e sem olhar o responsável', async () => {
  const t = setup({ settings: { ...SETTINGS, enabled: false }, testActive: true, chat: { assignedTo: 'u1', closedAt: null } });
  assert.equal(await t.bot.handleMessage(t.msg('oi')), true);
  assert.match(t.sent[0]!, /Escolha uma opção/);
  await t.bot.handleMessage(t.msg('1'));
  assert.equal(t.sessions.get('chat1')?.status, 'handoff');
  assert.equal(t.alerts.length, 0);
});

test('teste: quem não está em teste continua sem resposta com o chatbot desligado', async () => {
  const t = setup({ settings: { ...SETTINGS, enabled: false }, testActive: false });
  assert.equal(await t.bot.handleMessage(t.msg('oi')), false);
  assert.equal(t.sent.length, 0);
});

test('teste: runTests manda o convite e ativa; sem opções, falha com o motivo', async () => {
  const pending = [{ id: 't1', companyId: 'c1', instanceId: 'i1', phone: '5511999990000' }];
  const ok = setup({ settings: { ...SETTINGS, enabled: false }, pending });
  await ok.bot.runTests();
  assert.match(ok.sent[0]!, /^Teste do chatbot/);
  assert.deepEqual(ok.marks.map((m) => m.status), ['active']);
  const empty = setup({ settings: { ...SETTINGS, options: [] }, pending });
  await empty.bot.runTests();
  assert.equal(empty.sent.length, 0);
  assert.equal(empty.marks[0]!.status, 'failed');
  assert.match(empty.marks[0]!.error!, /ao menos uma opção/);
});
