import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demandFor } from './document-ai-core.js';
import { analyzeByRules, findAction, findDueDate, findHearing, findKind, findNoticeDate, findProcess, findTerm, fold } from './document-rules.js';

const n = (s: string) => fold(s).replace(/\s+/g, ' ');

const INTIMACAO = `PODER JUDICIÁRIO
TRIBUNAL DE JUSTIÇA DO ESTADO DE SÃO PAULO
2ª Vara Cível do Foro Central da Comarca de São Paulo
Processo nº 0001234-56.2026.8.26.0100
Autor: João da Silva
Réu: Provedor Net Ltda
INTIMAÇÃO
Fica a parte ré intimada, por meio de seu advogado, para, no prazo de 15 (quinze) dias,
manifestar-se sobre o laudo pericial juntado às fls. 210/245.
Disponibilizado no DJE em 03/11/2026.`;

const CITACAO_TRABALHISTA = `PODER JUDICIÁRIO - JUSTIÇA DO TRABALHO
3ª Vara do Trabalho de Porto Alegre
ATOrd 0020456-11.2026.5.04.0003
Reclamante: Maria Souza
Reclamado: Provedor Net Ltda
NOTIFICAÇÃO - CITAÇÃO
Fica V.Sa. citada para comparecer à audiência inicial designada para 10/02/2027 às 14h30,
oportunidade em que poderá apresentar defesa, sob pena de revelia e confissão.`;

const PETICAO = `EXCELENTÍSSIMO SENHOR DOUTOR JUIZ DE DIREITO DA 2ª VARA CÍVEL
Processo nº 0001234-56.2026.8.26.0100
JOÃO DA SILVA, já qualificado, vem, respeitosamente, requerer a intimação da ré para pagamento.
Nestes termos, pede deferimento.`;

const NOTIFICACAO = `NOTIFICAÇÃO EXTRAJUDICIAL
Notificante: Condomínio Edifício Sol
Notificado: Provedor Net Ltda
Fica V.Sa. NOTIFICADA para, no prazo de 10 (dez) dias, regularizar a instalação dos equipamentos no telhado,
sob pena de remoção. Valor da multa: R$ 1.500,00.`;

const SENTENCA = `Processo 1009876-12.2026.8.26.0002
SENTENÇA
Ante o exposto, JULGO PROCEDENTE o pedido. Publique-se. Intime-se.
Data da publicação: 20/11/2026`;

test('número do processo no padrão CNJ', () => {
  assert.equal(findProcess(INTIMACAO), '0001234-56.2026.8.26.0100');
  assert.equal(findProcess('protocolo 12345678901234567890'), '');
});

test('tipo da peça', () => {
  assert.equal(findKind(n(INTIMACAO), true), 'intimacao');
  assert.equal(findKind(n(CITACAO_TRABALHISTA), true), 'citacao');
  assert.equal(findKind(n(PETICAO), true), 'peticao');
  assert.equal(findKind(n(NOTIFICACAO), false), 'notificacao');
  assert.equal(findKind(n(SENTENCA), true), 'intimacao'); // "Intime-se" numa sentença: tratada como intimação da sentença
  assert.equal(findKind(n('Ante o exposto, JULGO IMPROCEDENTE o pedido.'), true), 'decisao_judicial');
  assert.equal(findKind(n('Ata de reunião do condomínio'), false), 'outro');
  assert.equal(findKind(n('Certidão de objeto e pé'), true), 'juridico_outro');
});

test('prazo: número, número por extenso, úteis/corridos', () => {
  assert.deepEqual(findTerm(n('no prazo de 15 (quinze) dias'), 'uteis'), { days: 15, kind: 'uteis' });
  assert.deepEqual(findTerm(n('no prazo de cinco dias úteis'), 'corridos'), { days: 5, kind: 'uteis' });
  assert.deepEqual(findTerm(n('prazo improrrogável de 48 (quarenta e oito) dias corridos'), 'uteis'), { days: 48, kind: 'corridos' });
  assert.deepEqual(findTerm(n('em 10 dias'), 'corridos'), { days: 10, kind: 'corridos' });
  assert.equal(findTerm(n('o prazo será informado'), 'uteis'), null);
  assert.equal(findTerm(n('vence em 2026'), 'uteis'), null);
});

test('datas: ciência, prazo final e audiência', () => {
  assert.equal(findNoticeDate(n('Disponibilizado no DJE em 03/11/2026.')), '2026-11-03');
  assert.equal(findNoticeDate(n('Data da publicação: 20/11/2026')), '2026-11-20');
  assert.equal(findNoticeDate(n('São Paulo, 30/10/2026')), '');
  assert.equal(findDueDate(n('Prazo final: 18/12/2026')), '2026-12-18');
  assert.equal(findDueDate(n('cumprir o prazo até o dia 05/01/2027')), '2027-01-05');
  assert.equal(findDueDate(n('Prazo final: 31/02/2026')), '');
  assert.equal(findHearing(n('audiência de conciliação designada para o dia 10/02/2027, às 14:30')), '2027-02-10T14:30');
  assert.equal(findHearing(n('audiência designada para 10/02/2027 às 9h')), '2027-02-10T09:00');
  assert.equal(findHearing(n('perícia marcada para 03/03/2027')), '2027-03-03');
});

test('ação por palavra-chave', () => {
  assert.equal(findAction(n(INTIMACAO), 'intimacao', false, true), 'Manifestar-se sobre o laudo pericial');
  assert.equal(findAction(n('para apresentar contestação'), 'intimacao', false, true), 'Apresentar contestação');
  assert.equal(findAction(n('para pagar o débito em 3 dias ou opor embargos'), 'citacao', false, true), 'Pagar o débito ou apresentar embargos');
  assert.equal(findAction(n(CITACAO_TRABALHISTA), 'citacao', true, false), 'Comparecer à audiência e apresentar defesa');
  assert.equal(findAction(n('fica citado'), 'citacao', false, false), 'Apresentar contestação');
  assert.equal(findAction(n(NOTIFICACAO), 'notificacao', false, true), 'Responder à notificação');
  assert.equal(findAction(n('recolher as custas de preparo'), 'intimacao', false, true), 'Recolher as custas');
  assert.equal(findAction(n('julgo procedente'), 'decisao_judicial', false, false), 'Avaliar a decisão e eventual recurso');
});

test('analyzeByRules: intimação completa abre demanda com prazo contado', () => {
  const a = analyzeByRules(INTIMACAO);
  assert.equal(a.tipo, 'intimacao');
  assert.equal(a.confianca, 'media');
  assert.equal(a.juridico.orgao, '2ª Vara Cível do Foro Central da Comarca de São Paulo');
  assert.equal(a.juridico.partes, 'João da Silva x Provedor Net Ltda');
  assert.equal(a.juridico.data_ciencia, '2026-11-03');
  const d = demandFor(a, ['intimacao'], '2026-12-07');
  assert.equal(d?.promisedAt, '2026-11-25T18:00:00-03:00');
  assert.match(d!.description, /^Intimação - Proc\. 0001234-56\.2026\.8\.26\.0100: Manifestar-se sobre o laudo pericial\. Prazo estimado: 25\/11\/2026/);
});

test('analyzeByRules: citação trabalhista vence no horário da audiência', () => {
  const a = analyzeByRules(CITACAO_TRABALHISTA);
  assert.equal(a.juridico.audiencia, '2027-02-10T14:30');
  assert.equal(a.juridico.partes, 'Maria Souza x Provedor Net Ltda');
  assert.equal(demandFor(a, ['citacao'], '2026-12-07')?.promisedAt, '2027-02-10T14:30:00-03:00');
});

test('analyzeByRules: notificação conta em dias corridos e mostra o valor', () => {
  const a = analyzeByRules(NOTIFICACAO);
  assert.equal(a.tipo, 'notificacao');
  assert.deepEqual([a.juridico.prazo_dias, a.juridico.prazo_tipo], [10, 'corridos']);
  assert.match(a.resumo, /R\$ 1\.500,00/);
  // sem data de ciência: conta do recebimento (07/12 + 10 corridos = 17/12, quinta)
  assert.equal(demandFor(a, ['notificacao'], '2026-12-07')?.promisedAt, '2026-12-17T18:00:00-03:00');
});

test('analyzeByRules: petição não pede ação nem abre demanda', () => {
  const a = analyzeByRules(PETICAO);
  assert.equal(a.tipo, 'peticao');
  assert.equal(a.pede_acao, false);
  assert.equal(demandFor(a, ['peticao'], '2026-12-07'), null);
});

test('analyzeByRules: PDF escaneado (sem texto) volta ilegível e sem demanda', () => {
  const a = analyzeByRules('  \n  \f ');
  assert.equal(a.legivel, false);
  assert.equal(a.confianca, 'baixa');
  assert.equal(demandFor(a, ['intimacao', 'outro'], '2026-12-07'), null);
});

test('analyzeByRules: documento comum não vira jurídico', () => {
  const a = analyzeByRules('Segue o comprovante do PIX de R$ 350,00 referente à fatura de novembro, pagamento realizado hoje.');
  assert.equal(a.tipo, 'comprovante_pagamento');
  assert.equal(a.juridico.processo, '');
  assert.equal(a.pede_acao, false);
});

/** Texto que o Tesseract tirou de uma foto (de lado) de carta de citação do Eproc/TJRS, com a sujeira do OCR. */
const CITACAO_FOTO_OCR = `Poder Judiciário
Tribunal de Justiça do Estado do Rio Grande do Sul
Vara Judicial da Comarca de Agudo ds E rr
Rua Ramiro Barcelos, 234 - Bairro: Centro - CEP: 96540000 - Fone: 55 3029-9946 - Email: fragudovjudQtirs jus br
USUCAPIÃO Nº 5000113-03.2018.8.21.0154/RS
AUTOR: CONGREGACAO EVANGELICA LUTERANA MARTINHO LUTERO
REU: PAULA CRISTINI KONRATH E OUTRO(S)
Data: 06/11/2026
CARTA AR DE CITAÇÃO - USUCAPIÃO
E Fica CITADO(A) para oferecer contestação no processo acima referido, no PRAZO de 15 (QUINZE) DIAS, contados da
. juntada do aviso de recebimento desta carta aos autos. Não havendo contestação, será considerado(a) revel e serão presumidas
gs” verdadeiras as alegações de fato formuladas pela parte autora.
Documento assinado eletronicamente por JULIANA GARCIA EINHARDT, em 171/2026, às 16:47:25 conforme art. 1º, III, 'b”, da Lei 11.419/2006.`;

test('analyzeByRules: carta de citação lida de foto (OCR)', () => {
  const a = analyzeByRules(CITACAO_FOTO_OCR, { ocr: true });
  assert.equal(a.tipo, 'citacao');
  assert.equal(a.acao, 'Apresentar contestação');
  assert.equal(a.juridico.processo, '5000113-03.2018.8.21.0154');
  assert.equal(a.juridico.orgao, 'Vara Judicial da Comarca de Agudo');
  assert.equal(a.juridico.partes, 'CONGREGACAO EVANGELICA LUTERANA MARTINHO LUTERO x PAULA CRISTINI KONRATH E OUTRO(S)');
  assert.deepEqual([a.juridico.prazo_dias, a.juridico.prazo_tipo, a.juridico.data_ciencia], [15, 'uteis', '']);
  assert.match(a.resumo, /juntada do aviso de recebimento/);
  assert.match(a.resumo, /OCR/);
  // recebida em 08/12/2026: 15 dias úteis atravessando o recesso forense (20/12 a 20/01)
  assert.equal(demandFor(a, ['citacao'], '2026-12-08')?.promisedAt, '2027-01-29T18:00:00-03:00');
});

test('findCourt: corta a sujeira do OCR no fim da linha, mantém conectores', () => {
  assert.equal(analyzeByRules(`${INTIMACAO}`).juridico.orgao, '2ª Vara Cível do Foro Central da Comarca de São Paulo');
});
