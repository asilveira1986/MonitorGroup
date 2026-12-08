/**
 * Análise de documentos (0226): quando um cliente manda um documento num grupo monitorado, o sistema lê o arquivo, diz o
 * que é, tira os dados principais e diz se pede ação da equipe. Dois modos (app_settings.document_ai_mode):
 *  - 'rules' (padrão): só regras, sem IA e sem custo; lê o texto de PDFs, .txt e .csv (`document-rules.ts`).
 *  - 'ai': o Claude lê o arquivo (PDF, imagem, texto); precisa de ANTHROPIC_API_KEY no worker.
 * O resultado fica na mensagem (messages.doc_ai) e aparece embaixo do arquivo na conversa. Tipos escolhidos pela empresa
 * abrem alerta; documentos que pedem ação (intimação, citação, notificação...) com o tipo na lista abrem uma DEMANDA
 * (origem "document"), com a ação e o prazo, contado em `legal-deadline.ts`.
 *
 * Só entra em ação com a opção ligada em Configurações (desligada por padrão). Roda depois de o arquivo ser guardado
 * (reaproveita o arquivo já baixado), sem atrasar a mensagem. A parte pura está em `document-ai-core.ts`.
 */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { extractText, getDocumentProxy } from 'unpdf';
import { getClient } from './ai.js';
import { getSettings } from './cache.js';
import { db, type AppSettings } from './db.js';
import {
  DOCUMENT_SYSTEM_PROMPT,
  DocumentAnalysisSchema,
  alertReason,
  alertText,
  analyzable,
  baseMime,
  buildContent,
  MAX_PDF_BYTES,
  demandFor,
  normalizeAnalysis,
  typeEnabled,
  type DocumentAnalysis,
  type StoredDocumentAnalysis,
} from './document-ai-core.js';
import { analyzeByRules, MAX_RULES_CHARS, MIN_TEXT_CHARS } from './document-rules.js';
import { ocrImage, ocrPdf } from './ocr.js';
import { Gate } from './gate.js';
import { logger } from './logger.js';

/** Motor da análise: Claude Haiku 5.5 (troque por DOCUMENT_AI_MODEL, se precisar). */
export const DOCUMENT_AI_MODEL = process.env.DOCUMENT_AI_MODEL || 'claude-haiku-5-5';

/** No máximo 2 análises ao mesmo tempo: cada arquivo vai inteiro para a API. */
const gate = new Gate(2);

type Settings = AppSettings & {
  document_ai_enabled?: boolean;
  document_ai_types?: string[] | null;
  document_ai_alert_kinds?: string[] | null;
  document_ai_monthly_limit?: number | null;
  document_ai_demand_kinds?: string[] | null;
  document_ai_mode?: string | null;
};

/** 'rules' (padrão: só regras, sem IA e sem custo) ou 'ai' (Claude). */
const modeOf = (s: Settings): 'rules' | 'ai' => (s.document_ai_mode === 'ai' ? 'ai' : 'rules');

/** Dia de hoje em Brasília (AAAA-MM-DD). */
const todaySaoPaulo = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());

// ---------------------------------------------------------------------------
// Limite mensal por empresa (document_ai_usage)
// ---------------------------------------------------------------------------
const USAGE_REFRESH_MS = 5 * 60_000;
const usage = new Map<string, { month: string; calls: number; loadedAt: number }>();
const monthKey = () => new Date().toISOString().slice(0, 7);

async function callsThisMonth(companyId: string): Promise<number> {
  const month = monthKey();
  const known = usage.get(companyId);
  if (known && known.month === month && Date.now() - known.loadedAt < USAGE_REFRESH_MS) return known.calls;
  const { data } = await db.from('document_ai_usage').select('calls').eq('company_id', companyId).eq('month', `${month}-01`).maybeSingle();
  const calls = Number((data as { calls?: number } | null)?.calls ?? 0);
  usage.set(companyId, { month, calls, loadedAt: Date.now() });
  return calls;
}

function noteCall(companyId: string, inputTokens: number, outputTokens: number) {
  const known = usage.get(companyId);
  if (known) known.calls += 1;
  void db.rpc('document_ai_usage_add', { p_company: companyId, p_input: inputTokens, p_output: outputTokens }).then(
    ({ error }) => {
      if (error) logger.warn({ err: error }, 'IA de documentos: falha ao registrar o consumo');
    },
    () => {},
  );
}

// ---------------------------------------------------------------------------
// Análise
// ---------------------------------------------------------------------------

/** A análise de documentos está ligada para esta empresa e este tipo de mensagem? (no modo IA, também a chave no worker) */
export function documentAiActive(settings: AppSettings, messageType: string): boolean {
  const s = settings as Settings;
  if (!s.document_ai_enabled || !typeEnabled(messageType, s.document_ai_types)) return false;
  return modeOf(s) === 'rules' || Boolean(process.env.ANTHROPIC_API_KEY);
}

/** Fotos que o OCR lê. */
const OCR_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'];
/** Acima disso a foto não passa pelo OCR (fotos do WhatsApp têm bem menos). */
const MAX_OCR_IMAGE_BYTES = 15 * 1024 * 1024;

/**
 * Texto do arquivo, para o modo por regras: PDF (camada de texto; escaneado → OCR das páginas), foto (OCR, 0228) ou texto
 * simples. null = formato sem texto ou OCR indisponível. source diz de onde veio o texto.
 */
export async function fileText(buffer: Buffer, mime: string): Promise<{ text: string; source: 'text' | 'ocr' | 'photo' } | null> {
  const m = baseMime(mime);
  if (m === 'text/plain' || m === 'text/csv') return { text: buffer.toString('utf8').slice(0, MAX_RULES_CHARS), source: 'text' };
  if (OCR_IMAGE_MIMES.includes(m)) {
    if (buffer.length > MAX_OCR_IMAGE_BYTES) return null;
    const text = await ocrImage(buffer);
    return text === null ? null : { text: text.slice(0, MAX_RULES_CHARS), source: 'photo' };
  }
  if (m !== 'application/pdf' || buffer.length > MAX_PDF_BYTES) return null;
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  let text: string;
  try {
    const out = await extractText(pdf, { mergePages: true });
    text = (Array.isArray(out.text) ? out.text.join('\n') : out.text).slice(0, MAX_RULES_CHARS);
  } finally {
    void (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.().catch(() => {});
  }
  // PDF escaneado (sem camada de texto): tenta o OCR das páginas
  if (text.replace(/\s+/g, '').length < MIN_TEXT_CHARS) {
    const scanned = await ocrPdf(buffer);
    if (scanned !== null) return { text: scanned.slice(0, MAX_RULES_CHARS), source: 'ocr' };
  }
  return { text, source: 'text' };
}

/** Modo IA: manda o arquivo para o Claude. null = sem resposta utilizável (limite, recusa, sem chave). */
async function analyzeWithAi(args: { companyId: string; messageId: string; buffer: Buffer; mime: string; caption: string | null; fileName: string | null }, settings: Settings): Promise<DocumentAnalysis | null> {
  if (!analyzable(args.mime, args.buffer.length)) return null;
  const limit = Number(settings.document_ai_monthly_limit ?? 0);
  if (limit > 0 && (await callsThisMonth(args.companyId)) >= limit) {
    logger.warn({ companyId: args.companyId, limit }, 'IA de documentos: limite mensal atingido; arquivo sem análise');
    return null;
  }
  const anthropic = getClient();
  if (!anthropic) return null;
  const response = await gate.run(() =>
    anthropic.messages.parse({
      model: DOCUMENT_AI_MODEL,
      max_tokens: 2048,
      system: DOCUMENT_SYSTEM_PROMPT,
      output_config: { effort: 'low', format: zodOutputFormat(DocumentAnalysisSchema) },
      messages: [{ role: 'user', content: buildContent({ buffer: args.buffer, mime: args.mime, caption: args.caption, fileName: args.fileName }) }],
    }),
  );
  noteCall(args.companyId, response.usage.input_tokens, response.usage.output_tokens);
  if (response.stop_reason === 'refusal' || !response.parsed_output) {
    logger.info({ messageId: args.messageId, stop: response.stop_reason }, 'IA de documentos: sem resposta utilizável');
    return null;
  }
  return normalizeAnalysis(response.parsed_output);
}

/**
 * Analisa o arquivo já baixado de uma mensagem de cliente. Não lança erro: qualquer falha só fica no log (e a mensagem
 * segue sem análise).
 */
export async function analyzeDocument(args: {
  companyId: string;
  groupId: string;
  groupName: string;
  messageId: string;
  messageType: string;
  senderName: string | null;
  buffer: Buffer;
  mime: string;
  caption: string | null;
  fileName: string | null;
}): Promise<void> {
  try {
    const settings = (await getSettings(args.companyId)) as Settings;
    if (!documentAiActive(settings, args.messageType)) return;
    const mode = modeOf(settings);
    let analysis: DocumentAnalysis | null;
    if (mode === 'rules') {
      const read = await gate.run(() => fileText(args.buffer, args.mime));
      if (read === null) return; // formato sem texto ou OCR indisponível
      analysis = analyzeByRules(read.text, { ocr: read.source !== 'text' });
      // foto comum (paisagem, equipamento, print sem documento): nada a mostrar, para não encher a conversa de notas
      if (read.source === 'photo' && (!analysis.legivel || analysis.tipo === 'outro' || analysis.tipo === 'foto')) return;
    } else {
      analysis = await analyzeWithAi(args, settings);
    }
    if (!analysis) return;
    const stored: StoredDocumentAnalysis = { ...analysis, model: mode === 'rules' ? 'regras' : DOCUMENT_AI_MODEL, analyzed_at: new Date().toISOString() };
    const { error } = await db.from('messages').update({ doc_ai: stored }).eq('id', args.messageId);
    if (error) {
      // banco sem o script 0226: não há onde guardar, nem alerta
      if (!/doc_ai/.test(error.message)) logger.warn({ err: error, messageId: args.messageId }, 'Análise de documentos: falha ao gravar a análise');
      return;
    }

    const demand = demandFor(analysis, settings.document_ai_demand_kinds, todaySaoPaulo());
    if (demand) {
      const { error: demandError } = await db.rpc('create_demand', {
        p_group_id: args.groupId,
        p_description: demand.description,
        p_message_id: args.messageId,
        p_type: demand.type,
        p_promised_at: demand.promisedAt,
        p_source: 'document',
        p_actor: 'IA (documento)',
      });
      if (demandError) logger.warn({ err: demandError }, 'Análise de documentos: falha ao abrir a demanda');
      else logger.info({ group: args.groupName, mode, tipo: analysis.tipo, prazo: demand.deadline?.date ?? null }, 'Análise de documentos: demanda aberta');
    }

    const reason = alertReason(analysis, settings.document_ai_alert_kinds);
    if (reason) {
      const text = alertText(analysis, reason, args.groupName, args.senderName);
      const { error: alertError } = await db.from('alerts').insert({
        rule_id: null,
        type: 'document',
        severity: reason === 'unreadable' ? 'info' : 'warning',
        group_id: args.groupId,
        message_id: args.messageId,
        title: text.title,
        description: text.description,
      });
      if (alertError) logger.warn({ err: alertError }, 'Análise de documentos: falha ao criar o alerta');
      else logger.info({ group: args.groupName, tipo: analysis.tipo }, 'Análise de documentos: alerta criado');
    }
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) logger.warn('IA de documentos: limite de requisições atingido');
    else if (err instanceof Anthropic.AuthenticationError) logger.error('IA de documentos: ANTHROPIC_API_KEY inválida');
    else if (err instanceof Anthropic.APIError) logger.error({ status: err.status, message: err.message }, 'IA de documentos: erro na API');
    else logger.error({ err }, 'Análise de documentos: falha na análise');
  }
}
