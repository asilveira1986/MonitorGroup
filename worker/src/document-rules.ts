/**
 * Análise de documentos POR REGRAS, sem IA (0226, modo "rules"): lê o texto do arquivo (PDF com texto, .txt, .csv) e
 * procura padrões fixos: número do processo (padrão CNJ), tipo da peça, prazo ("no prazo de 15 (quinze) dias"), data de
 * ciência ("disponibilizado no DJE em 03/11/2026"), audiência, partes, vara e a providência por palavra-chave.
 * Devolve o mesmo formato da IA (`DocumentAnalysis`), então a nota na conversa, os alertas e as demandas são os mesmos.
 *
 * Limites: PDF escaneado ou foto não tem texto (precisaria de OCR) e volta como ilegível; frases fora do padrão escapam.
 * Por isso a confiança das regras nunca é "alta" e a demanda diz que o prazo é estimado.
 */
import { DOCUMENT_KIND_LABEL, type DocumentAnalysis, type DocumentKind } from './document-ai-core.js';

/** Menos que isso de texto = PDF escaneado / sem camada de texto. */
export const MIN_TEXT_CHARS = 60;
/** Só o começo de documentos longos (intimações cabem com folga). */
export const MAX_RULES_CHARS = 200_000;

/** Minúsculas e sem acento, para comparar. */
export const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const NUMBER_WORDS: Record<string, number> = {
  um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10,
  onze: 11, doze: 12, treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18,
  dezenove: 19, vinte: 20, trinta: 30, quarenta: 40, quarenta_e_cinco: 45, sessenta: 60, noventa: 90,
};

const DATE = String.raw`(\d{1,2})[/.](\d{1,2})[/.](\d{4})`;
const toIso = (d: string, m: string, y: string) => {
  const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const t = Date.UTC(+y, +m - 1, +d);
  return new Date(t).toISOString().slice(0, 10) === iso ? iso : '';
};

/** Número do processo no padrão CNJ (NNNNNNN-DD.AAAA.J.TR.OOOO). */
export function findProcess(text: string): string {
  return /\b\d{7}-\d{2}\.\d{4}\.\d\.\d{2}\.\d{4}\b/.exec(text)?.[0] ?? '';
}

/** Tipo da peça, pela linguagem típica de cada uma. */
export function findKind(t: string, hasProcess: boolean): DocumentKind {
  const has = (re: RegExp) => re.test(t);
  // petição: endereçamento ao juiz + fecho; vem antes porque petições pedem "a citação" / "a intimação"
  const petitionMarks = [/excelentissim[oa]\s+senhor/, /vem,?\s+(mui\s+)?respeitosamente/, /nestes\s+termos/, /pede\s+deferimento/].filter(has).length;
  if (petitionMarks >= 2) return 'peticao';
  if (has(/\bcite-se\b|\bfica\s+(v\.?\s*sa\.?\s+)?citad[oa]|\bmandado\s+de\s+citacao|\bcarta\s+de\s+citacao|\bcitacao\b/)) return 'citacao';
  if (has(/\bintimacao\b|\bintime-se\b|\bintimem-se\b|\bfica(m)?\s+(a\s+parte\s+\w+\s+|v\.?\s*sa\.?\s+)?intimad[oa]s?|\bnota\s+de\s+expediente|\bdisponibilizad[oa]\s+no\s+(dje|diario)/)) return 'intimacao';
  if (has(/\bnotificacao\s+extrajudicial|\bauto\s+de\s+infracao|\bprocon\b|\bnotificad[oa]\s+(a|para)\b|\bnotificacao\b/)) return 'notificacao';
  if (has(/\bsentenca\b|\bacordao\b|\bdecisao\s+interlocutoria|\bdespacho\b|\bjulgo\s+(procedente|improcedente)|\bdefiro\b|\bindefiro\b/)) return 'decisao_judicial';
  if (hasProcess) return 'juridico_outro';
  if (has(/\batestado\b|\bdeclaracao\s+de\s+comparecimento/)) return 'atestado';
  if (has(/\bcomprovante\b.*\b(pix|transferencia|pagamento|deposito)\b|\b(pix|transferencia)\b.*\bcomprovante\b/s)) return 'comprovante_pagamento';
  if (has(/\blinha\s+digitavel\b|\bboleto\b/)) return 'boleto';
  if (has(/\bdanfe\b|\bnota\s+fiscal\b|\bnf-?e\b/)) return 'nota_fiscal';
  if (has(/\bcontrato\b.*\bclausula\b/s)) return 'contrato';
  if (has(/\borcamento\b/)) return 'orcamento';
  return 'outro';
}

/** Prazo em dias: "no prazo de 15 (quinze) dias úteis", "em 5 dias", "prazo de quinze dias". */
export function findTerm(t: string, defaultKind: 'uteis' | 'corridos'): { days: number; kind: 'uteis' | 'corridos' } | null {
  const num = String.raw`(\d{1,3})(?:\s*\([a-z\s]+\))?|(${Object.keys(NUMBER_WORDS).map((w) => w.replaceAll('_', '\\s+')).join('|')})`;
  const re = new RegExp(String.raw`(?:prazo\s+(?:legal\s+|improrrogavel\s+|comum\s+)?(?:de|em)|no\s+prazo\s+de|dentro\s+de|em\s+ate|\bem)\s+(?:${num})\s+dias?\s*(uteis|corridos)?`, 'g');
  for (const m of t.matchAll(re)) {
    const days = m[1] ? Number(m[1]) : NUMBER_WORDS[(m[2] ?? '').replace(/\s+/g, '_')];
    if (!days || days > 365) continue;
    return { days, kind: (m[3] as 'uteis' | 'corridos' | undefined) ?? defaultKind };
  }
  return null;
}

/** Data em que a parte tomou ciência (o prazo corre dela). */
export function findNoticeDate(t: string): string {
  const re = new RegExp(
    String.raw`(?:disponibilizad[oa]|publicad[oa]|data\s+da\s+(?:intimacao|publicacao|disponibilizacao|ciencia)|intimad[oa]\s+em|ciencia\s+em|juntad[oa]|recebid[oa]|considera-se\s+(?:realizada|feita)[^.]{0,40}?)[^0-9]{0,60}?${DATE}`,
    'g',
  );
  for (const m of t.matchAll(re)) {
    const iso = toIso(m[1], m[2], m[3]);
    if (iso) return iso;
  }
  return '';
}

/** Data final escrita no documento ("prazo final: 18/12/2026", "até o dia 18/12/2026"). */
export function findDueDate(t: string): string {
  const re = new RegExp(String.raw`(?:prazo\s+(?:final|fatal|limite)|vencimento\s+do\s+prazo|prazo[^.]{0,60}?ate\s+(?:o\s+dia\s+)?)\s*:?\s*(?:o\s+dia\s+)?${DATE}`, 'g');
  for (const m of t.matchAll(re)) {
    const iso = toIso(m[1], m[2], m[3]);
    if (iso) return iso;
  }
  return '';
}

/** Audiência ou perícia: data e hora (AAAA-MM-DDTHH:MM). */
export function findHearing(t: string): string {
  const re = new RegExp(String.raw`(?:audiencia|pericia|sessao\s+de\s+(?:conciliacao|mediacao))[^0-9]{0,120}?${DATE}(?:[^0-9]{0,12}(\d{1,2})\s*(?:h|:)\s*(\d{2})?)?`, 'g');
  for (const m of t.matchAll(re)) {
    const iso = toIso(m[1], m[2], m[3]);
    if (!iso) continue;
    const hh = m[4] && +m[4] < 24 ? m[4].padStart(2, '0') : '';
    return hh ? `${iso}T${hh}:${(m[5] ?? '00').padStart(2, '0')}` : iso;
  }
  return '';
}

/** Vara, juízo, juizado ou tribunal (do texto original, com acentos). */
export function findCourt(text: string): string {
  const m = /\b(\d{1,3}ª\s+)?(Vara|Juizado|Juízo|Turma|Câmara)\b[^\n;]{3,80}/i.exec(text);
  if (!m) return '';
  // texto de OCR traz sujeira no fim da linha ("... Comarca de Agudo ds E rr"): corta na primeira dupla de palavras curtas
  const words = m[0].trim().split(/\s+/);
  const connector = /^(de|da|do|das|dos|e|ª|º)$/; // minúsculas: "E" solto é sujeira
  const short = (w: string | undefined) => w !== undefined && w.length <= 2 && !connector.test(w);
  const cut = words.findIndex((w, i) => short(w) && short(words[i + 1]));
  return (cut > 0 ? words.slice(0, cut) : words).join(' ').replace(/[.,:\s]+$/, '').slice(0, 120);
}

/** Partes: "Autor: X" / "Réu: Y" (e equivalentes). */
export function findParties(text: string): string {
  const pick = (labels: string) => new RegExp(String.raw`\b(?:${labels})\s*(?:\(a\)|\(s\))?\s*:\s*([^\n;]{3,80})`, 'i').exec(text)?.[1]?.trim() ?? '';
  const active = pick('Autor|Autora|Requerente|Exequente|Reclamante|Impetrante|Embargante|Apelante|Agravante');
  const passive = pick('Réu|Reu|Ré|Requerido|Requerida|Executado|Executada|Reclamado|Reclamada|Impetrado|Embargado|Apelado|Agravado');
  return active && passive ? `${active} x ${passive}` : active || passive;
}

/** Valor em reais citado no documento (o primeiro). */
export function findAmount(text: string): string {
  return /R\$\s?\d{1,3}(?:\.\d{3})*,\d{2}/.exec(text)?.[0] ?? '';
}

/** A providência, por palavra-chave (a primeira regra que bate). */
export function findAction(t: string, kind: DocumentKind, hasHearing: boolean, hasTerm: boolean): string {
  const rules: [RegExp, string][] = [
    [/\bcontrarrazo/, 'Apresentar contrarrazões'],
    [/\breplica\b/, 'Apresentar réplica'],
    [/\bembargos\b.*\b(pagar|pagamento|execucao)\b|\b(pagar|pagamento)\b.*\bembargos\b/s, 'Pagar o débito ou apresentar embargos'],
    [/\bcontestacao\b|\bcontestar\b|\bapresentar\s+(sua\s+)?defesa\b/, 'Apresentar contestação'],
    [/\blaudo\b/, 'Manifestar-se sobre o laudo pericial'],
    [/\bespecifi\w+\s+(as\s+)?provas\b/, 'Especificar as provas'],
    [/\bcalculos?\b.*\bmanifest|\bmanifest\w*.*\bcalculos?\b/s, 'Manifestar-se sobre os cálculos'],
    [/\b(recolh\w+|recolhimento)\b.*\bcustas\b|\bpreparo\b/s, 'Recolher as custas'],
    [/\bdeposit\w+|\befetuar\s+o\s+pagamento|\bpagar\b|\bpagamento\b/, 'Efetuar o pagamento'],
    [/\bjunt\w+\s+(os\s+|o\s+)?(documentos?|comprovante|procuracao)/, 'Juntar documentos aos autos'],
    [/\bmanifest\w+/, 'Manifestar-se nos autos'],
    [/\bcumpr\w+/, 'Cumprir a determinação'],
  ];
  if (kind === 'citacao' && hasHearing) return 'Comparecer à audiência e apresentar defesa';
  if (kind === 'notificacao') return /\bdefesa\b|\bimpugna/.test(t) ? 'Apresentar defesa' : 'Responder à notificação';
  for (const [re, action] of rules) if (re.test(t)) return action;
  if (hasHearing) return 'Comparecer à audiência';
  if (kind === 'citacao') return 'Apresentar contestação';
  if (kind === 'decisao_judicial') return 'Avaliar a decisão e eventual recurso';
  if (hasTerm) return 'Verificar a providência exigida';
  return '';
}

const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** Analisa o texto de um documento só com regras. */
export function analyzeByRules(rawText: string, opts: { ocr?: boolean } = {}): DocumentAnalysis {
  const text = rawText.slice(0, MAX_RULES_CHARS);
  const emptyLegal: DocumentAnalysis['juridico'] = { processo: '', orgao: '', partes: '', data_ciencia: '', prazo_dias: 0, prazo_tipo: 'nenhum', data_limite: '', audiencia: '' };

  if (text.replace(/\s+/g, '').length < MIN_TEXT_CHARS) {
    return {
      tipo: 'outro',
      titulo: 'Arquivo sem texto legível',
      resumo: 'Não foi possível ler o texto do arquivo (escaneado ou fotografado com pouca nitidez). Abra o arquivo para conferir.',
      campos: [],
      legivel: false,
      pede_acao: false,
      acao: '',
      confianca: 'baixa',
      juridico: emptyLegal,
    };
  }

  const t = fold(text).replace(/\s+/g, ' ');
  const processo = findProcess(text);
  const tipo = findKind(t, Boolean(processo));
  const legal = ['intimacao', 'citacao', 'decisao_judicial', 'notificacao', 'peticao', 'juridico_outro'].includes(tipo);
  const term = legal ? findTerm(t, tipo === 'notificacao' ? 'corridos' : 'uteis') : null;
  const juridico: DocumentAnalysis['juridico'] = legal
    ? {
        processo,
        orgao: findCourt(text),
        partes: findParties(text),
        data_ciencia: findNoticeDate(t),
        prazo_dias: term?.days ?? 0,
        prazo_tipo: term?.kind ?? 'nenhum',
        data_limite: findDueDate(t),
        audiencia: findHearing(t),
      }
    : emptyLegal;
  const hasTerm = Boolean(term || juridico.data_limite);
  const acao = legal && tipo !== 'peticao' ? findAction(t, tipo, Boolean(juridico.audiencia), hasTerm) : tipo === 'peticao' && hasTerm ? 'Verificar a providência exigida' : '';
  const amount = findAmount(text);

  const campos = [
    ['Processo', juridico.processo],
    ['Órgão', juridico.orgao],
    ['Partes', juridico.partes],
    ['Data de ciência', juridico.data_ciencia && br(juridico.data_ciencia)],
    ['Prazo', term ? `${term.days} dias ${term.kind === 'uteis' ? 'úteis' : 'corridos'}` : ''],
    ['Prazo final', juridico.data_limite && br(juridico.data_limite)],
    ['Audiência', juridico.audiencia && `${br(juridico.audiencia)}${juridico.audiencia.length > 10 ? ` às ${juridico.audiencia.slice(11, 16)}` : ''}`],
    ['Valor', amount],
  ]
    .filter(([, v]) => v)
    .map(([nome, valor]) => ({ nome: nome as string, valor: valor as string }));

  // ação, prazo e audiência já aparecem em campos próprios (na conversa e na demanda): o resumo não repete
  // prazo que corre da juntada do AR / mandado: a data não está no documento, só no processo
  const fromFiling = term && !juridico.data_ciencia && /contad[oa]s?\s+(a\s+partir\s+)?da[\s.,;]+juntada/.test(t);
  const resumo = [
    fromFiling ? 'O prazo conta da juntada do aviso de recebimento (ou do mandado) aos autos: confira essa data no processo.' : '',
    amount ? `Valor citado: ${amount}.` : '',
    opts.ocr ? 'Lido por regras a partir da imagem (OCR, sem IA); confira o documento.' : 'Lido por regras (sem IA); confira o documento.',
  ]
    .filter(Boolean)
    .join(' ');

  // as regras nunca têm certeza total; sem tipo reconhecido é só um palpite
  const confianca: DocumentAnalysis['confianca'] = tipo === 'outro' || tipo === 'juridico_outro' ? 'baixa' : 'media';
  return {
    tipo,
    titulo: `${DOCUMENT_KIND_LABEL[tipo]}${processo ? ` - Proc. ${processo}` : ''}`.slice(0, 120),
    resumo,
    campos,
    legivel: true,
    pede_acao: Boolean(acao),
    acao,
    confianca,
    juridico,
  };
}
