/**
 * Importar lista de contatos (planilha CSV ou Excel): lê as linhas, acha as colunas pelo título e monta o que vai ao banco
 * (RPC import_contacts_chunk, 0234). Sem dependências, para a tela e os testes usarem a mesma regra.
 */
export type ImportRow = { line: number; name: string; phone: string; email: string; organization: string; notes: string; tags: string[] };

export const IMPORT_CHUNK = 200;
export const IMPORT_MAX_ROWS = 20000;

const norm = (s: unknown) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const COLUMNS: Record<keyof Omit<ImportRow, 'line'>, string[]> = {
  name: ['nome', 'name', 'contato', 'cliente', 'nome completo', 'razao social'],
  phone: ['telefone', 'celular', 'whatsapp', 'fone', 'numero', 'tel', 'phone', 'telefone celular', 'numero de telefone'],
  email: ['email', 'e mail', 'mail'],
  organization: ['empresa', 'organizacao', 'company', 'organization'],
  notes: ['observacoes', 'observacao', 'obs', 'notas', 'anotacoes', 'notes'],
  tags: ['etiquetas', 'etiqueta', 'tags', 'tag', 'grupos', 'categorias'],
};

/** CSV com separador ; , ou tab (o Excel brasileiro salva com ;), aspas e quebras de linha dentro das aspas. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const first = src.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch: string) => first.split(ch).length - 1;
  const sep = [';', '\t', ','].sort((a, b) => count(b) - count(a))[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const text = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  if (v instanceof Date) return '';
  return String(v).trim();
};

export type ParsedSheet = { rows: ImportRow[]; error: string | null; ignored: number };

/** A primeira linha é o título das colunas. Linhas totalmente vazias são ignoradas. */
export function sheetToRows(table: unknown[][]): ParsedSheet {
  if (!table.length) return { rows: [], error: 'A planilha está vazia.', ignored: 0 };
  const header = table[0].map(norm);
  const find = (names: string[]) => header.findIndex((h) => names.includes(h));
  const idx = {
    name: find(COLUMNS.name),
    phone: find(COLUMNS.phone),
    email: find(COLUMNS.email),
    organization: find(COLUMNS.organization),
    notes: find(COLUMNS.notes),
    tags: find(COLUMNS.tags),
  };
  if (idx.phone < 0 && idx.email < 0) {
    return { rows: [], error: 'Não achei a coluna de telefone nem a de e-mail. Use os títulos Nome, Telefone, E-mail, Empresa, Observações e Etiquetas na primeira linha.', ignored: 0 };
  }
  const rows: ImportRow[] = [];
  let ignored = 0;
  table.slice(1).forEach((cells, i) => {
    const get = (k: number) => (k >= 0 ? text(cells[k]) : '');
    const row: ImportRow = {
      line: i + 2,
      name: get(idx.name),
      phone: get(idx.phone),
      email: get(idx.email),
      organization: get(idx.organization),
      notes: get(idx.notes),
      tags: get(idx.tags)
        .split(/[,;|]/)
        .map((t) => t.trim())
        .filter(Boolean),
    };
    if (!row.name && !row.phone && !row.email && !row.organization && !row.notes && !row.tags.length) ignored++;
    else rows.push(row);
  });
  if (!rows.length) return { rows, error: 'Não há contatos na planilha (só o título das colunas).', ignored };
  if (rows.length > IMPORT_MAX_ROWS) return { rows: [], error: `A planilha tem mais de ${IMPORT_MAX_ROWS} contatos. Divida em planilhas menores.`, ignored };
  return { rows, error: null, ignored };
}

/** Modelo para baixar (CSV com ponto e vírgula, abre direto no Excel). */
export const IMPORT_TEMPLATE = '﻿Nome;Telefone;E-mail;Empresa;Observações;Etiquetas\r\nMaria Silva;(82) 99999-0001;maria@exemplo.com;Loja Exemplo;Cliente desde 2024;VIP, Novo\r\n';

export function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
