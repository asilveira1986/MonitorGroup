import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_FIELDS,
  MAX_IMAGE_BYTES,
  MAX_PDF_BYTES,
  alertReason,
  alertText,
  analyzable,
  buildContent,
  demandFor,
  normalizeAnalysis,
  typeEnabled,
  type DocumentAnalysis,
} from './document-ai-core.js';

const base: DocumentAnalysis = {
  tipo: 'atestado',
  titulo: 'Atestado de 2 dias - Maria Souza',
  resumo: 'Afastamento de 2 dias a partir de 07/12.',
  campos: [{ nome: 'Nome', valor: 'Maria Souza' }],
  legivel: true,
  pede_acao: true,
  acao: 'Lançar o atestado na folha',
  confianca: 'alta',
  juridico: { processo: '', orgao: '', partes: '', data_ciencia: '', prazo_dias: 0, prazo_tipo: 'nenhum', data_limite: '', audiencia: '' },
};

test('analyzable: PDF, imagens e texto dentro do limite', () => {
  assert.equal(analyzable('application/pdf', 1000), true);
  assert.equal(analyzable('application/pdf; name=x.pdf', 1000), true);
  assert.equal(analyzable('application/pdf', MAX_PDF_BYTES + 1), false);
  assert.equal(analyzable('image/jpeg', 1000), true);
  assert.equal(analyzable('image/png', MAX_IMAGE_BYTES + 1), false);
  assert.equal(analyzable('text/csv', 10), true);
  assert.equal(analyzable('application/vnd.openxmlformats-officedocument.wordprocessingml.document', 1000), false);
  assert.equal(analyzable('audio/ogg', 1000), false);
  assert.equal(analyzable(null, 1000), false);
  assert.equal(analyzable('application/pdf', 0), false);
});

test('typeEnabled: padrão só documentos', () => {
  assert.equal(typeEnabled('document', null), true);
  assert.equal(typeEnabled('image', []), false);
  assert.equal(typeEnabled('image', ['document', 'image']), true);
  assert.equal(typeEnabled('sticker', ['document', 'image']), false);
});

test('buildContent: PDF em base64, nome e legenda em texto', () => {
  const blocks = buildContent({ buffer: Buffer.from('%PDF-1.4'), mime: 'application/pdf', caption: 'segue o atestado', fileName: 'atestado.pdf' });
  assert.equal(blocks.length, 2);
  assert.deepEqual(blocks[0], { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: Buffer.from('%PDF-1.4').toString('base64') } });
  assert.equal(blocks[1].type, 'text');
  const text = (blocks[1] as { text: string }).text;
  assert.match(text, /Nome do arquivo: atestado\.pdf/);
  assert.match(text, /Legenda enviada junto: segue o atestado/);
});

test('buildContent: legenda igual ao nome não se repete; imagem vai como image', () => {
  const blocks = buildContent({ buffer: Buffer.from('x'), mime: 'image/png', caption: 'foto.png', fileName: 'foto.png' });
  assert.equal(blocks[0].type, 'image');
  assert.doesNotMatch((blocks[1] as { text: string }).text, /Legenda/);
});

test('buildContent: texto vai como documento de texto', () => {
  const blocks = buildContent({ buffer: Buffer.from('a;b\n1;2'), mime: 'text/csv' });
  assert.deepEqual(blocks[0], { type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'a;b\n1;2' } });
});

test('normalizeAnalysis: corta campos vazios e excedentes; sem ação, acao vazia', () => {
  const campos = Array.from({ length: 15 }, (_, i) => ({ nome: `c${i}`, valor: `v${i}` }));
  const out = normalizeAnalysis({ ...base, campos: [{ nome: ' ', valor: 'x' }, ...campos], pede_acao: false, acao: 'algo' });
  assert.equal(out.campos.length, MAX_FIELDS);
  assert.equal(out.campos[0].nome, 'c0');
  assert.equal(out.acao, '');
});

test('alertReason: pelo tipo escolhido, ignorando palpites', () => {
  assert.equal(alertReason(base, ['atestado']), 'kind');
  assert.equal(alertReason(base, ['boleto']), null);
  assert.equal(alertReason(base, null), null);
  assert.equal(alertReason({ ...base, confianca: 'baixa' }, ['atestado']), null);
});

test('alertReason: ilegível só com "ilegivel" na lista', () => {
  const blurry = { ...base, legivel: false };
  assert.equal(alertReason(blurry, ['ilegivel']), 'unreadable');
  assert.equal(alertReason(blurry, ['atestado', 'ilegivel']), 'unreadable');
  assert.equal(alertReason(blurry, ['atestado']), 'kind');
});

test('alertText: título com o tipo e o grupo; descrição com quem enviou e a ação', () => {
  const t = alertText(base, 'kind', 'Cliente X', 'Maria');
  assert.equal(t.title, 'Atestado médico recebido - Cliente X');
  assert.match(t.description, /^Maria: Atestado de 2 dias/);
  assert.match(t.description, /Ação: Lançar o atestado na folha\./);
  assert.match(alertText(base, 'unreadable', 'Cliente X', null).title, /^Documento ilegível/);
});

const intimacao: DocumentAnalysis = {
  ...base,
  tipo: 'intimacao',
  titulo: 'Intimação para contestar',
  resumo: 'Réu intimado para apresentar contestação.',
  acao: 'Apresentar contestação',
  juridico: {
    processo: '0001234-56.2026.8.26.0100',
    orgao: '2ª Vara Cível de São Paulo',
    partes: 'João x Empresa',
    data_ciencia: '2026-11-03',
    prazo_dias: 15,
    prazo_tipo: 'uteis',
    data_limite: '',
    audiencia: '',
  },
};

test('demandFor: intimação na lista abre demanda com processo, ação e prazo contado', () => {
  const d = demandFor(intimacao, ['intimacao'], '2026-11-05');
  assert.ok(d);
  assert.equal(d.type, 'Intimação');
  assert.match(d.description, /^Intimação - Proc\. 0001234-56\.2026\.8\.26\.0100: Apresentar contestação\./);
  assert.match(d.description, /Prazo estimado: 25\/11\/2026 \(15 dias úteis a partir de 03\/11\/2026/);
  assert.match(d.description, /2ª Vara Cível/);
  assert.equal(d.promisedAt, '2026-11-25T18:00:00-03:00');
});

test('demandFor: fora da lista, sem ação ou palpite não abre demanda', () => {
  assert.equal(demandFor(intimacao, ['citacao'], '2026-11-05'), null);
  assert.equal(demandFor(intimacao, null, '2026-11-05'), null);
  assert.equal(demandFor({ ...intimacao, pede_acao: false }, ['intimacao'], '2026-11-05'), null);
  assert.equal(demandFor({ ...intimacao, confianca: 'baixa' }, ['intimacao'], '2026-11-05'), null);
});

test('demandFor: documento não jurídico abre demanda sem prazo', () => {
  const d = demandFor(base, ['atestado'], '2026-12-07');
  assert.ok(d);
  assert.equal(d.promisedAt, null);
  assert.match(d.description, /^Atestado médico: Lançar o atestado na folha\./);
  assert.doesNotMatch(d.description, /Proc\./);
});
