/**
 * Análise da conversa por IA (0210): chama o Claude Haiku, grava a análise e devolve a pendência do grupo.
 * Só entra em ação com a opção ligada em Configurações (desligada por padrão) e ANTHROPIC_API_KEY no worker; em qualquer
 * outro caso (desligada, sem chave, limite do mês, erro, recusa, IA em dúvida) devolve null e vale a pendência por regras.
 * A parte pura (texto enviado, mascaramento, mapeamento) está em `conversation-ai-core.ts`.
 */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { getClient } from './ai.js';
import {
  AnalysisSchema,
  SYSTEM_PROMPT,
  buildTranscript,
  cacheKeyOf,
  statusOf,
  toFollowup,
  type AiFollowup,
  type ConversationAnalysis,
  type ConversationStatus,
} from './conversation-ai-core.js';
import { db, type AppSettings } from './db.js';
import type { FollowupMessage } from './followup.js';
import { logger } from './logger.js';

/** Motor da análise: Claude Haiku 5.5 (troque por CONVERSATION_AI_MODEL, se precisar). */
export const CONVERSATION_AI_MODEL = process.env.CONVERSATION_AI_MODEL || 'claude-haiku-5-5';

type Outcome = { ok: true; analysis: ConversationAnalysis; inputTokens: number; outputTokens: number } | { ok: false; error: string };

async function ask(transcript: string): Promise<Outcome> {
  const anthropic = getClient();
  if (!anthropic) return { ok: false, error: 'sem ANTHROPIC_API_KEY' };
  try {
    const response = await anthropic.messages.parse({
      model: CONVERSATION_AI_MODEL,
      max_tokens: 1024,
      system: SYSTEM_PROMPT,
      output_config: { effort: 'low', format: zodOutputFormat(AnalysisSchema) },
      messages: [{ role: 'user', content: `Conversa do grupo:\n<conversa>\n${transcript}\n</conversa>` }],
    });
    // recusa ou resposta incompleta: vale a pendência por regras
    if (response.stop_reason === 'refusal') return { ok: false, error: 'recusa do modelo' };
    if (!response.parsed_output) return { ok: false, error: 'resposta incompleta' };
    return { ok: true, analysis: response.parsed_output, inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens };
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) {
      logger.warn('IA da conversa: limite de requisições atingido');
      return { ok: false, error: 'limite de requisições' };
    }
    if (err instanceof Anthropic.AuthenticationError) {
      logger.error('IA da conversa: ANTHROPIC_API_KEY inválida');
      return { ok: false, error: 'chave inválida' };
    }
    if (err instanceof Anthropic.APIError) {
      logger.error({ status: err.status, message: err.message }, 'IA da conversa: erro na API');
      return { ok: false, error: `erro na API (${err.status ?? '?'})` };
    }
    logger.error({ err }, 'IA da conversa: falha na análise');
    return { ok: false, error: 'falha na análise' };
  }
}

// ---------------------------------------------------------------------------
// Limite mensal de análises por empresa (conversation_ai_usage)
// ---------------------------------------------------------------------------
const USAGE_REFRESH_MS = 5 * 60_000;
const usage = new Map<string, { month: string; calls: number; loadedAt: number }>();
const monthKey = () => new Date().toISOString().slice(0, 7);

async function callsThisMonth(companyId: string): Promise<number> {
  const month = monthKey();
  const known = usage.get(companyId);
  if (known && known.month === month && Date.now() - known.loadedAt < USAGE_REFRESH_MS) return known.calls;
  const { data } = await db.from('conversation_ai_usage').select('calls').eq('company_id', companyId).eq('month', `${month}-01`).maybeSingle();
  const calls = Number((data as { calls?: number } | null)?.calls ?? 0);
  usage.set(companyId, { month, calls, loadedAt: Date.now() });
  return calls;
}

function noteCall(companyId: string, inputTokens: number, outputTokens: number) {
  const known = usage.get(companyId);
  if (known) known.calls += 1;
  void db.rpc('conversation_ai_usage_add', { p_company: companyId, p_input: inputTokens, p_output: outputTokens }).then(
    ({ error }) => {
      if (error) logger.warn({ err: error }, 'IA da conversa: falha ao registrar o consumo');
    },
    () => {},
  );
}

// ---------------------------------------------------------------------------
// Análise do grupo
// ---------------------------------------------------------------------------
type Settings = AppSettings & { conversation_ai_enabled?: boolean; conversation_ai_monthly_limit?: number | null };

/** A análise por IA está ligada para esta empresa (e há chave no worker)? */
export const conversationAiActive = (settings: AppSettings) => Boolean((settings as Settings).conversation_ai_enabled) && Boolean(process.env.ANTHROPIC_API_KEY);

const inflight = new Map<string, Promise<AiFollowup | null>>();

/**
 * Analisa a conversa do grupo e devolve a pendência decidida pela IA; null = vale a pendência por regras.
 * Grava a análise (com o que as regras diziam, para medir a concordância) e não chama o modelo de novo enquanto a conversa
 * não mudar (última mensagem, quantidade e reações da equipe).
 */
export function aiFollowup(args: {
  companyId: string;
  groupId: string;
  settings: AppSettings;
  /** as mensagens que a pendência considera (da mais antiga para a mais nova) */
  messages: FollowupMessage[];
  teamReactions: { messageId: string; at: number }[];
  /** o que a pendência por regras decidiu (null = sem pendência) */
  rulesStatus: ConversationStatus | null;
}): Promise<AiFollowup | null> {
  if (!conversationAiActive(args.settings) || !args.messages.length) return Promise.resolve(null);
  const running = inflight.get(args.groupId);
  if (running) return running;
  const p = analyze(args).finally(() => inflight.delete(args.groupId));
  inflight.set(args.groupId, p);
  return p;
}

async function analyze(args: Parameters<typeof aiFollowup>[0]): Promise<AiFollowup | null> {
  const { companyId, groupId, settings, messages, teamReactions } = args;
  const rulesStatus: ConversationStatus = args.rulesStatus ?? 'resolved';
  const { text, refs } = buildTranscript(messages, { timeZone: settings.timezone, now: Date.now(), teamReactions });
  if (!refs.size) return null;
  const key = cacheKeyOf(messages, teamReactions);

  const { data: prevRow, error: prevError } = await db.from('conversation_analyses').select('cache_key, result, model, input_tokens, output_tokens').eq('group_id', groupId).maybeSingle();
  if (prevError) {
    if (!/conversation_analyses/.test(prevError.message)) logger.warn({ err: prevError }, 'IA da conversa: falha ao ler a análise anterior');
    return null; // sem o script 0210
  }
  const prev = prevRow as { cache_key: string | null; result: unknown; model: string | null; input_tokens: number | null; output_tokens: number | null } | null;

  let analysis: ConversationAnalysis | null = null;
  let model = CONVERSATION_AI_MODEL;
  let tokens: { input_tokens: number; output_tokens: number } | null = null;
  if (prev?.cache_key === key) {
    const parsed = AnalysisSchema.safeParse(prev.result);
    if (parsed.success) {
      analysis = parsed.data; // a conversa não mudou desde a última análise
      model = prev.model ?? model;
    }
  }
  if (!analysis) {
    const limit = Number((settings as Settings).conversation_ai_monthly_limit ?? 0);
    if (limit > 0 && (await callsThisMonth(companyId)) >= limit) {
      logger.warn({ companyId, limit }, 'IA da conversa: limite mensal de análises atingido; vale a pendência por regras');
      return null;
    }
    const out = await ask(text);
    if (!out.ok) {
      await db.from('conversation_analyses').upsert(
        { group_id: groupId, company_id: companyId, cache_key: null, result: null, ai_status: null, rules_status: rulesStatus, used: false, agreed: null, model, error: out.error, analyzed_at: new Date().toISOString() },
        { onConflict: 'group_id' },
      );
      return null;
    }
    analysis = out.analysis;
    tokens = { input_tokens: out.inputTokens, output_tokens: out.outputTokens };
    noteCall(companyId, out.inputTokens, out.outputTokens);
  }

  const followup = toFollowup(analysis, refs, model);
  const aiStatus = statusOf(analysis);
  const { error } = await db.from('conversation_analyses').upsert(
    {
      group_id: groupId,
      company_id: companyId,
      cache_key: key,
      result: analysis,
      ai_status: aiStatus,
      rules_status: rulesStatus,
      used: Boolean(followup),
      agreed: followup ? followup.status === rulesStatus : null,
      model,
      input_tokens: tokens?.input_tokens ?? prev?.input_tokens ?? null,
      output_tokens: tokens?.output_tokens ?? prev?.output_tokens ?? null,
      error: null,
      analyzed_at: new Date().toISOString(),
    },
    { onConflict: 'group_id' },
  );
  if (error) logger.warn({ err: error, groupId }, 'IA da conversa: falha ao gravar a análise');
  return followup;
}
