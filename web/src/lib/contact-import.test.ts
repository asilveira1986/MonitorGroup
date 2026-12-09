import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chunks, parseCsv, sheetToRows } from './contact-import.ts';

test('CSV do Excel brasileiro (ponto e vírgula, aspas, BOM)', () => {
  const csv = '﻿Nome;Telefone;E-mail;Empresa;Observações;Etiquetas\r\n"Silva; Maria";(82) 99999-0001;m@x.com;Loja;"linha1\nlinha2";"VIP, Novo"\r\n';
  const r = sheetToRows(parseCsv(csv));
  assert.equal(r.error, null);
  assert.deepEqual(r.rows, [{ line: 2, name: 'Silva; Maria', phone: '(82) 99999-0001', email: 'm@x.com', organization: 'Loja', notes: 'linha1\nlinha2', tags: ['VIP', 'Novo'] }]);
});

test('colunas por título (com acento e outros nomes), vírgula e números da planilha', () => {
  const r = sheetToRows([['Cliente', 'Celular', 'Observação'], ['Ana', 82999990001, 'ok'], ['', '', '']]);
  assert.equal(r.error, null);
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0].phone, '82999990001');
  assert.equal(r.ignored, 1);
  assert.equal(parseCsv('a,b\n1,2')[1][1], '2');
});

test('planilha sem telefone nem e-mail ou vazia dá o aviso', () => {
  assert.match(sheetToRows([['Nome', 'Empresa'], ['Ana', 'X']]).error ?? '', /telefone nem a de e-mail/);
  assert.match(sheetToRows([]).error ?? '', /vazia/);
  assert.match(sheetToRows([['Nome', 'Telefone']]).error ?? '', /Não há contatos/);
});

test('lotes', () => {
  assert.deepEqual(chunks([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});
