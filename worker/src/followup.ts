/**
 * Pendência da conversa por regras, sem IA (0167): lê as últimas mensagens do grupo, na ordem, e diz com quem ficou a
 * próxima ação.
 *
 *  - EMPRESA: o cliente perguntou/pediu/escreveu e a equipe não respondeu; a equipe PROMETEU algo ("vou verificar e te
 *    retorno", "fico de enviar") e ainda não entregou; ou o cliente mandou o que foi pedido e falta a equipe conferir.
 *  - CLIENTE: a equipe pediu algo ao cliente ("favor enviar o RG", "pode assinar?") e ele ainda não mandou.
 *  - Sem pendência: a equipe respondeu, entregou ("segue em anexo", "pronto", arquivo enviado) ou encerrou (mensagem de
 *    fechamento), ou o cliente agradeceu depois do retorno.
 *
 * Promessa: os mesmos gatilhos de compromisso das demandas (`findCommitment`). Prazo citado ("até sexta", "em 2 dias"):
 * `parsePromise`, o mesmo das demandas. Frases de pedido ao cliente e de entrega são configuráveis por empresa.
 *
 * Arquivo puro (sem banco nem WhatsApp): o worker busca as mensagens, chama `classifyFollowup` e grava o resultado.
 */
import { findCommitment } from './commitment.js';
import { hitsNotCourtesy, isShortCourtesyAfterTeam, isThanksAfterTeam } from './acknowledgement.js';
import { parsePromise } from './dates.js';
import { DEFAULT_DELIVERY_PHRASES, DEFAULT_REQUEST_PHRASES } from './followup-phrases.js';

export { DEFAULT_DELIVERY_PHRASES, DEFAULT_REQUEST_PHRASES };

export type FollowupMessage = {
  id: string;
  fromTeam: boolean;
  type: string;
  body: string | null;
  /** quando foi enviada (ms) */
  at: number;
  sender: string | null;
  /** false = confirmação/agradecimento/figurinha do cliente (não pede resposta), como já calculado na gravação */
  opensPending: boolean;
  /** mensagem de fechamento da conversa */
  closes: boolean;
  /** identificadores (só dígitos: telefone ou LID) de quem enviou, para reconhecer a resposta de quem foi marcado */
  senderKeys?: string[];
  /** conversa entre clientes: marca outra pessoa do grupo (que não é da equipe) ou é a resposta dela; fora da conta (markAddressedElsewhere) */
  elsewhere?: boolean;
};

type FollowupStatus = 'company' | 'client' | 'resolved';
type FollowupKind =
  | 'question' // cliente perguntou/pediu
  | 'reply' // cliente escreveu e ninguém respondeu
  | 'promise' // equipe prometeu
  | 'received' // cliente mandou o que foi pedido; falta a equipe conferir
  | 'request' // equipe pediu algo ao cliente
  | 'answered'
  | 'delivered'
  | 'closed'
  | 'thanked'
  | 'confirmed' // cliente confirmou que viu/recebeu o que a equipe prometeu
  | 'reacted'; // a equipe reagiu (👍) à mensagem do cliente, e a reação conta como resposta (0111)

type FollowupResult = {
  status: FollowupStatus | null;
  kind: FollowupKind | null;
  /** frase pronta para a tela, ex.: "Promessa da equipe sem entrega" */
  reason: string | null;
  /** trecho da mensagem que decidiu (até 140 caracteres) */
  excerpt: string | null;
  /** gatilho encontrado ("vou verificar", "favor enviar"), se houver */
  trigger: string | null;
  messageId: string | null;
  /** desde quando a pendência existe (ms) */
  since: number | null;
  /** prazo citado na promessa ou no pedido (ms) */
  dueAt: number | null;
  /** quem deixou a pendência ou resolveu */
  actor: string | null;
  /** mensagens do cliente que NÃO pediram resposta da empresa por a bola estar com ele (a equipe pediu algo e ele só se desculpou, avisou que não deu...) */
  heldIds?: string[];
  /** por que está assim, em frase para a tela (qual regra decidiu) */
  why?: string | null;
  /** mensagens que a regra de resposta curta tratou como cortesia (para a revisão) */
  softIds?: string[];
};

type FollowupOptions = {
  commitmentVerbs: string[];
  commitmentPhrases: string[];
  requestPhrases?: string[] | null;
  deliveryPhrases?: string[] | null;
  /** frases que nunca valem como cortesia (marcadas como "Era pedido") */
  notCourtesy?: string[] | null;
  /** reações da equipe às mensagens (já filtradas: só quando "reação da equipe conta como resposta" está ligado) */
  teamReactions?: { messageId: string; at: number }[] | null;
  timeZone: string;
  businessEnd: string;
};

/** Perguntas de cortesia da equipe: terminam em "?", mas não deixam nada com o cliente. */
const COURTESY = [
  'tudo bem', 'tudo bom', 'como vai', 'como esta', 'posso ajudar', 'podemos ajudar', 'ajudo em algo', 'em que posso',
  'algo mais', 'mais alguma', 'alguma duvida', 'ficou alguma duvida', 'ficou claro', 'certo', 'ok', 'bom dia', 'boa tarde',
  'boa noite',
];

/** Pedido/pergunta do cliente (além do "?"). */
const CLIENT_ASKS = [
  'pode me', 'podem me', 'poderia', 'poderiam', 'consegue', 'conseguem', 'preciso', 'precisamos', 'gostaria', 'por favor',
  'por gentileza', 'favor', 'solicito', 'solicitamos', 'aguardo retorno', 'aguardo resposta', 'alguem pode', 'alguem para',
  'urgente', 'quando', 'qual o', 'qual a', 'quais',
];

/** "estamos/estou prontos (para...)": a equipe está disponível, não entregou nada. */
const READY_RE = /\b(estamos|estou|estaremos|ficamos|fico|permanecemos|seguimos) (a )?pront[oa]s?\b/g;

const FILE_TYPES = new Set(['image', 'video', 'document']);

const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}?/ ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Primeira frase da lista que aparece como palavras inteiras no texto (já normalizado com espaços nas pontas). */
function findPhrase(text: string, phrases: string[]): string | null {
  let best: { phrase: string; index: number } | null = null;
  for (const raw of phrases) {
    const p = normalize(raw);
    if (!p) continue;
    const index = text.indexOf(` ${p} `);
    if (index >= 0 && (!best || index < best.index)) best = { phrase: raw.trim(), index };
  }
  return best?.phrase ?? null;
}

const excerptOf = (body: string | null) => {
  const t = (body ?? '').replace(/\s+/g, ' ').trim();
  return t ? (t.length > 140 ? `${t.slice(0, 139)}…` : t) : null;
};

/**
 * Mensagem institucional (apresentação da empresa, aviso geral, plantão): não é conversa sobre um assunto, então o
 * classificador a ignora por inteiro: não abre pendência, não conta como resposta nem como entrega.
 * Vale com o texto de apresentação (frases típicas) ou com mensagem longa assinada (mais de 700 caracteres).
 */
const INSTITUTIONAL_MARKERS = [
  'reforcar nosso compromisso', 'nosso contato e para', 'estamos prontos para atende', 'estamos a disposicao para',
  'caso tenha alguma demanda', 'basta nos informar aqui', 'sempre que necessario, entraremos em contato',
  'seja bem-vindo', 'seja bem vindo', 'e um prazer atende', 'informo que estarei responsavel pelo plantao',
  'informamos que o escritorio', 'comunicado', 'aviso importante', 'feliz natal', 'feliz ano novo', 'boas festas',
];
const SIGNATURE = /\b(atenciosamente|cordialmente|abracos|cordiais cumprimentos)\b/;
const MAX_SIGNED_MESSAGE = 700;
const MIN_INSTITUTIONAL = 160;
/** resposta da equipe com este tamanho já traz o resultado do trabalho: o agradecimento do cliente a encerra */
const LONG_REPORT = 300;
/** resposta da equipe com este tamanho, depois de uma promessa, já é o retorno prometido (parecer, análise, posição) */
const SUBSTANTIVE_REPLY = 200;

/** Comunicado ao grupo: abre falando com todos ("Prezados(as), bom dia!") ou anunciando ("Gostaríamos de informar que..."). */
const ANNOUNCEMENT_OPENING =
  /^(?:ola |oi |bom dia |boa tarde |boa noite )*(?:prezad[oa]s?(?: as| os)?|car[oa]s?(?: as| os)?|senhores|senhoras|pessoal|a todos|a todas|time|equipe)\b/;
const ANNOUNCEMENT_PHRASES = ['gostariamos de informar', 'gostaria de informar', 'informamos que', 'comunicamos que', 'venho informar', 'viemos informar', 'vimos informar', 'passando para informar', 'passando para avisar', 'temos o prazer de informar', 'divulgamos'];
const MIN_ANNOUNCEMENT = 300;

function isInstitutional(body: string | null | undefined): boolean {
  if (!body || body.length < MIN_INSTITUTIONAL) return false;
  const plain = normalize(body);
  // comunicado ao grupo (texto longo para todos): informa, não combina nada com um cliente específico
  if (body.length >= MIN_ANNOUNCEMENT) {
    const opening = plain.slice(0, 90);
    const head = plain.slice(0, 260);
    if (ANNOUNCEMENT_OPENING.test(opening) && ANNOUNCEMENT_PHRASES.some((p) => head.includes(p))) return true;
    if (ANNOUNCEMENT_OPENING.test(opening) && body.length >= 600) return true;
  }
  if (body.length > MAX_SIGNED_MESSAGE && SIGNATURE.test(plain)) return true;
  const hits = INSTITUTIONAL_MARKERS.filter((m) => plain.includes(normalize(m))).length;
  return hits >= 2 || (hits >= 1 && SIGNATURE.test(plain));
}

/** A frase só promete se algo acontecer ("caso tenha...", "sempre que necessário...", "qualquer dúvida..."). */
const CONDITIONAL = /\b(caso|se|sempre que|quando|qualquer|eventual|eventuais|havendo|na hipotese|se necessario|se precisar)\b/;

/**
 * Promessa de verdade: um compromisso com algo específico ("vou verificar e te retorno"). Não conta o que é condicional
 * ("caso tenha alguma demanda, retornaremos") nem aviso institucional longo, assinado ("Atenciosamente, Flores Advogados").
 * A promessa é procurada frase por frase, para a condição de uma frase não valer para a outra.
 */
function findSpecificPromise(body: string | null | undefined, verbs: string[] | null | undefined, phrases: string[] | null | undefined) {
  if (!body) return null;
  if (isInstitutional(body)) return null;
  for (const sentence of body.split(/(?<=[.!?:])\s+|\n+/)) {
    const found = findCommitment(sentence, verbs, phrases);
    if (!found) continue;
    const s = ` ${normalize(sentence)} `;
    const at = s.indexOf(normalize(found.trigger));
    // condição antes do gatilho, na mesma frase: promessa condicional, não vale
    if (at > 0 && CONDITIONAL.test(s.slice(0, at))) continue;
    return found;
  }
  return null;
}

/** Alguma frase da mensagem é pergunta de verdade (termina em "?") e não só cortesia ("tudo bem?", "algo mais?"). */
function asksQuestion(body: string | null): boolean {
  if (!body || !body.includes('?')) return false;
  const plain = body
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
  const questions = plain
    .split('?')
    .slice(0, -1)
    .map((q) => normalize(q.split(/[.!\n]/).pop() ?? ''))
    .filter(Boolean);
  return questions.some((q) => {
    const words = q.split(' ').length;
    const courtesy = COURTESY.some((c) => ` ${q} `.includes(` ${c} `));
    return !(courtesy && words <= 6);
  });
}

type State = {
  status: FollowupStatus | null;
  kind: FollowupKind | null;
  msg: FollowupMessage | null;
  since: number | null;
  trigger: string | null;
  dueAt: number | null;
  /** a equipe falou depois da promessa (um "obrigado" do cliente então encerra) */
  teamAfterPromise: boolean;
};

/** Encerramento ou repasse do assunto pela equipe: "o grupo será encerrado", "substabelecemos o processo", "arquivado". */
const CLOSING_PHRASES = [
  'sera encerrado', 'sera encerrada', 'esta encerrado', 'esta encerrada', 'foi encerrado', 'foi encerrada', 'sera arquivado',
  'sera arquivada', 'foi arquivado', 'foi arquivada', 'encerramos', 'encerraremos', 'vamos encerrar', 'iremos encerrar',
  'vamos arquivar', 'iremos arquivar', 'atendimento encerrado', 'processo encerrado', 'encerrar o grupo', 'encerrar este grupo',
  'encerrar esse grupo', 'substabelecemos', 'substabelecido', 'substabelecida', 'acabamos de substabelecer', 'acabei de substabelecer',
];

type TeamIntent = { kind: 'promise' | 'request' | 'closed'; trigger: string | null };

/** Frase a frase: a última promessa ou pedido ao cliente da mensagem (na mesma frase, a promessa vale). */
function teamIntent(body: string | null, opts: FollowupOptions, requestPhrases: string[]): TeamIntent | null {
  if (!body || isInstitutional(body)) return null;
  let last: TeamIntent | null = null;
  for (const sentence of body.split(/(?<=[.!?:])\s+|\n+/)) {
    // encerramento/repasse: a conversa acabou ali; vale sobre o que veio antes na mensagem
    const closing = findPhrase(` ${normalize(sentence)} `, CLOSING_PHRASES);
    if (closing) {
      last = { kind: 'closed', trigger: closing };
      continue;
    }
    const promise = findSpecificPromise(sentence, opts.commitmentVerbs, opts.commitmentPhrases);
    if (promise) {
      last = { kind: 'promise', trigger: promise.trigger };
      continue;
    }
    const phrase = findPhrase(` ${normalize(sentence)} `, requestPhrases);
    if (phrase) last = { kind: 'request', trigger: phrase };
    else if (asksQuestion(sentence)) last = { kind: 'request', trigger: null };
  }
  return last;
}

/** Verbos de "já foi enviado/recebido" ditos pelo cliente (sem acento). */
const DELIVERED_WORDS = [
  'enviou', 'enviaste', 'enviado', 'enviada', 'enviados', 'enviadas', 'mandou', 'mandaste', 'mandado', 'recebi', 'recebemos',
  'recebido', 'recebida', 'recebidos', 'recebidas', 'chegou', 'chegaram', 'li', 'vi',
];
/** Palavras de pedido, dúvida ou problema: o cliente não está confirmando, está cobrando ou reclamando. */
const NOT_CONFIRMING = new Set([
  'nao', 'mas', 'porem', 'entretanto', 'contudo', 'ainda', 'falta', 'faltou', 'faltando', 'erro', 'problema', 'duvida', 'quando',
  'como', 'qual', 'quais', 'onde', 'preciso', 'precisamos', 'favor', 'urgente', 'poderia', 'pode', 'podem', 'reenviar', 'reenvia',
  'incompleto', 'incompleta', 'errado', 'errada', 'faltam',
]);
/**
 * Mensagem do cliente que confirma ter visto ou recebido o que a equipe prometeu: um verbo de "enviou/recebi/chegou/vi"
 * sem pergunta, pedido, "não", "mas" ou problema. Só vale com uma promessa da equipe em aberto.
 */
function confirmsDelivery(type: string, body: string | null | undefined): boolean {
  if (type !== 'text' || !body || body.includes('?') || body.length > 400) return false;
  const words = normalize(body).split(' ').filter(Boolean);
  if (words.some((w) => NOT_CONFIRMING.has(w))) return false;
  return words.some((w) => DELIVERED_WORDS.includes(w));
}

/** Mesmo remetente: algum identificador (telefone/LID) em comum, ou o mesmo nome quando não há identificadores. */
const sameSender = (a: FollowupMessage, b: FollowupMessage) => {
  if (a.senderKeys?.length && b.senderKeys?.length) return a.senderKeys.some((k) => b.senderKeys!.includes(k));
  return Boolean(a.sender) && a.sender === b.sender;
};

/** Até quando as mensagens seguintes do mesmo cliente ainda contam como parte da mesma resposta dele. */
const CONFIRM_WINDOW_MS = 10 * 60_000;
/** Resposta curta: acima disto já é uma mensagem de verdade, que a equipe precisa ler. */
const MAX_PLAIN_STATEMENT = 80;
/** Palavras que mostram pedido, dúvida, problema ou cobrança: a mensagem não é só uma resposta curta. */
const NOT_PLAIN = new Set([
  'nao', 'nada', 'problema', 'problemas', 'erro', 'ainda', 'falta', 'faltou', 'faltando', 'urgente', 'mas', 'porem', 'entretanto',
  'preciso', 'precisamos', 'precisa', 'quero', 'queria', 'quer', 'gostaria', 'favor', 'aguardo', 'aguardando', 'pendente', 'duvida',
  'atraso', 'atrasado', 'cade', 'novidade', 'novidades', 'quando', 'como', 'qual', 'quais', 'onde', 'porque', 'pq', 'poderia',
  'poderiam', 'pode', 'podem', 'consegue', 'conseguem', 'ajuda', 'ajudar', 'verificar', 'verifica', 'enviar', 'envia', 'manda',
]);

/** Anexo sem texto (print, foto, arquivo) do cliente. */
const bareFile = (m: FollowupMessage) => FILE_TYPES.has(m.type) && !(m.body ?? '').trim();

/**
 * Resposta curta do cliente, sem pedido, pergunta, problema nem entrega ("Seguimos então", "Fechado"): só informa ou concorda.
 * "Aguardo o prazo", "Não consegui" ou "Segue o contrato" não são respostas simples e continuam valendo.
 */
function plainStatement(m: FollowupMessage, deliveryPhrases: string[]): boolean {
  const body = (m.body ?? '').trim();
  if (m.type !== 'text' || !body || body.length > MAX_PLAIN_STATEMENT || body.includes('?')) return false;
  const text = ` ${normalize(body)} `;
  if (findPhrase(text, CLIENT_ASKS) || findPhrase(text, deliveryPhrases)) return false;
  return !text.split(' ').some((w) => NOT_PLAIN.has(w));
}

/**
 * O cliente respondeu à equipe e agradeceu/confirmou: não pede nada. Vale para a mensagem `i` quando ela é um anexo sem
 * texto (print, foto, arquivo) ou uma resposta curta sem pedido ("Seguimos então", "Fechado"), e:
 *  - a mensagem antes dessa resposta do cliente (pulando as outras mensagens dele) é da equipe: ele está respondendo a ela;
 *  - depois, o mesmo cliente manda só respostas desse tipo e confirmações ("Tudo certo", "Ok", "Obrigado"), em até 10 minutos,
 *    sem a equipe nem outra pessoa falar antes, e a última é uma confirmação.
 * Uma resposta sozinha, ainda sem a confirmação no fim, continua pendente até ela chegar. Quem chama aqui já descartou o caso em
 * que a equipe pediu algo ao cliente (aí a resposta ou o anexo é a entrega pedida).
 */
function closedByAck(ordered: FollowupMessage[], i: number, deliveryPhrases: string[]): boolean {
  const m = ordered[i];
  const plain = (x: FollowupMessage) => bareFile(x) || plainStatement(x, deliveryPhrases);
  if (m.fromTeam || !plain(m)) return false;
  // o que veio antes (pulando as mensagens do mesmo cliente) é da equipe
  let k = i - 1;
  while (k >= 0 && !ordered[k].fromTeam && sameSender(ordered[k], m) && m.at - ordered[k].at <= CONFIRM_WINDOW_MS) k--;
  if (k < 0 || !ordered[k].fromTeam) return false;
  // depois: só respostas curtas, anexos e confirmações do mesmo cliente, terminando numa confirmação
  let endsWithAck = false;
  for (let j = i + 1; j < ordered.length; j++) {
    const next = ordered[j];
    if (next.fromTeam || !sameSender(next, m) || next.at - m.at > CONFIRM_WINDOW_MS) break;
    if (!next.opensPending) endsWithAck = true;
    else if (plain(next)) endsWithAck = false;
    else return false; // escreveu outra coisa: vale como antes
  }
  return endsWithAck;
}

/** A mensagem `i` do cliente responde à equipe: o que veio antes (pulando as outras mensagens recentes do mesmo cliente) é da equipe. */
function answersTeam(ordered: FollowupMessage[], i: number): boolean {
  const m = ordered[i];
  let k = i - 1;
  while (k >= 0 && !ordered[k].fromTeam && sameSender(ordered[k], m) && m.at - ordered[k].at <= CONFIRM_WINDOW_MS) k--;
  return k >= 0 && ordered[k].fromTeam;
}

/** Mensagem do cliente que abre concordando ou confirmando ("Agendado, ...", "Confirmado, estaremos presentes", "Ciente"). */
const CONFIRM_OPENERS = [
  'agendado', 'agendada', 'confirmado', 'confirmada', 'confirmo', 'combinado', 'fechado', 'fechada', 'ciente', 'anotado', 'anotada',
  'certo', 'ok', 'okay', 'beleza', 'blz', 'perfeito', 'perfeita', 'otimo', 'otima', 'show', 'entendido', 'entendi', 'positivo',
  'tranquilo', 'joia', 'concordo', 'estarei', 'estaremos', 'presente', 'presentes', 'valeu', 'obrigado', 'obrigada', 'de acordo',
  'tudo certo', 'tudo bem', 'sem problema', 'sem problemas', 'ta bom', 'esta bem', 'com certeza', 'bacana', 'maravilha', 'excelente',
];
/** Palavras de prazo, urgência ou reclamação: depois de concordar, a mensagem ainda chama a equipe ("Ok, o prazo vence hoje", "Certo, mas ninguém responde"). */
const CONFIRM_BLOCKERS = new Set([
  'prazo', 'prazos', 'vence', 'vencem', 'vencimento', 'vencido', 'vencida', 'cobrar', 'cobranca', 'reclamar', 'reclamacao', 'insatisfeito',
  'insatisfeita', 'ruim', 'pessimo', 'demora', 'demorando', 'demorou', 'parado', 'parada', 'sumiu', 'ninguem', 'responde', 'responderam',
]);
/** Quanto o cliente pode escrever depois de concordar sem que a equipe precise ler: acima disto já é outro assunto. */
const MAX_CONFIRM_STATEMENT = 240;

/**
 * Resposta do cliente à equipe que concorda ou confirma e só informa, sem pedir nada: "Agendado, pessoal, as maiores dúvidas serão
 * sobre nosso banco de horas e a nova lei" (resposta ao convite de uma reunião), "Confirmado, estaremos presentes", "Ciente".
 * Não pede resposta da empresa. Continua pendente com pergunta, pedido, problema, cobrança, "mas/não", entrega ou mensagem longa
 * ("Combinado, mas preciso de outro horário", "Certo, e o valor?", "Ok, aguardo o contrato").
 */
export function confirmsAndInforms(type: string, body: string | null | undefined, deliveryPhrases: string[] = DEFAULT_DELIVERY_PHRASES): boolean {
  const text0 = (body ?? '').trim();
  if (type !== 'text' || !text0 || text0.length > MAX_CONFIRM_STATEMENT || text0.includes('?')) return false;
  const text = ` ${normalize(text0)} `;
  if (!CONFIRM_OPENERS.some((o) => text.startsWith(` ${o} `))) return false;
  if (findPhrase(text, CLIENT_ASKS) || findPhrase(text, deliveryPhrases)) return false;
  return !text.split(' ').some((w) => NOT_PLAIN.has(w) || CONFIRM_BLOCKERS.has(w));
}

const EMAIL_RE = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
// telefone: 8 a 13 dígitos, com ou sem DDD, espaços, hífen ou parênteses
function hasContactData(body: string | null): boolean {
  if (!body) return false;
  if (EMAIL_RE.test(body)) return true;
  const digits = body.replace(/\D/g, '');
  return /\d{4}[\s-]?\d{4}/.test(body) && digits.length >= 8 && digits.length <= 13;
}

// a mensagem da equipe começa aceitando/agradecendo ("Boa tarde! certo, obrigada", "Perfeito, obrigado"), sem voltar a esperar nada
const TEAM_ACCEPTS_RE = /^ (?:(?:bom dia|boa tarde|boa noite|oi|ola) )?(?:certo|certinho|ok|okay|entendi|entendido|perfeito|combinado|beleza|blz|show|otimo|obrigad[oa]|tudo bem) /;
function teamAccepts(body: string | null): boolean {
  // a assinatura do painel ("*Nome:*") vem na frente do texto
  const text = ` ${normalize((body ?? '').replace(/^\s*\*[^*\n]{1,80}:\*\s*/, ''))} `;
  return TEAM_ACCEPTS_RE.test(text) && !/ (aguard|enviar|envie|mande|manda|preciso|precisamos|falta|pendente) /.test(text);
}

export function classifyFollowup(messages: FollowupMessage[], opts: FollowupOptions): FollowupResult {
  const requestPhrases = opts.requestPhrases?.length ? opts.requestPhrases : DEFAULT_REQUEST_PHRASES;
  const deliveryPhrases = opts.deliveryPhrases?.length ? opts.deliveryPhrases : DEFAULT_DELIVERY_PHRASES;
  const due = (m: FollowupMessage) => parsePromise(m.body, new Date(m.at), { timeZone: opts.timeZone, businessEnd: opts.businessEnd })?.getTime() ?? null;

  let s: State = { status: null, kind: null, msg: null, since: null, trigger: null, dueAt: null, teamAfterPromise: false };
  // o cliente já escreveu depois do pedido da equipe (mesmo sem entregar nada)? Serve para a equipe aceitar a resposta ("certo, obrigada")
  let clientReplied = false;
  const set = (status: FollowupStatus, kind: FollowupKind, m: FollowupMessage, extra: Partial<State> = {}) => {
    clientReplied = false;
    // pendência que continua do mesmo lado e do mesmo tipo: mantém desde quando começou
    const keepSince = s.status === status && s.kind === kind && (kind === 'question' || kind === 'reply');
    s = { status, kind, msg: m, since: keepSince ? s.since : m.at, trigger: null, dueAt: null, teamAfterPromise: false, ...extra };
  };

  const ordered = [...messages].sort((a, b) => a.at - b.at);
  const held: string[] = [];
  const soft: string[] = [];
  for (const [i, m] of ordered.entries()) {
    const text = ` ${normalize(m.body ?? '')} `;
    const hasFile = FILE_TYPES.has(m.type);

    if (m.fromTeam) {
      // apresentação/aviso geral da empresa: fora da conta, sem abrir pendência nem resolver nenhuma (0167)
      if (m.type === 'text' && !m.closes && isInstitutional(m.body)) continue;
      if (m.closes) {
        set('resolved', 'closed', m);
        continue;
      }
      // promessa da equipe ou pedido ao cliente; com os dois na mesma mensagem, vale o que ela pede por último
      // ("vou solicitar mais prazo. Quando conseguir a informação, pode me passar": agora a bola está com o cliente)
      const intent = m.type === 'text' ? teamIntent(m.body, opts, requestPhrases) : null;
      if (intent?.kind === 'closed') {
        set('resolved', 'closed', m, { trigger: intent.trigger });
        continue;
      }
      if (intent?.kind === 'promise') {
        set('company', 'promise', m, { trigger: intent.trigger, dueAt: due(m) });
        continue;
      }
      if (intent?.kind === 'request') {
        set('client', 'request', m, { trigger: intent.trigger, dueAt: due(m) });
        continue;
      }
      const request = m.type === 'text' ? null : findPhrase(text, requestPhrases);
      if (request) {
        set('client', 'request', m, { trigger: request, dueAt: due(m) });
        continue;
      }
      // "estamos prontos para analisar" é disponibilidade, não entrega
      const delivery = hasFile ? 'arquivo' : findPhrase(text.replace(READY_RE, ' '), deliveryPhrases);
      if (delivery) {
        set('resolved', 'delivered', m, { trigger: delivery === 'arquivo' ? null : delivery });
        continue;
      }
      // resposta substantiva da equipe depois da promessa ("vou fazer a análise e retorno"): a análise/posição já veio no texto,
      // mesmo sem "segue" ou arquivo
      if (s.kind === 'promise' && m.type === 'text' && (m.body?.trim().length ?? 0) >= SUBSTANTIVE_REPLY) {
        set('resolved', 'answered', m);
        continue;
      }
      // o cliente respondeu ao pedido (mesmo sem arquivo) e a equipe aceitou ("certo, obrigada", "perfeito"): não há mais o que esperar dele
      if (s.status === 'client' && s.kind === 'request' && clientReplied && teamAccepts(m.body)) {
        set('resolved', 'answered', m);
        continue;
      }
      // resposta comum: responde o que o cliente perguntou/escreveu; promessa e pedido ao cliente continuam
      if (s.status === 'company' && s.kind !== 'promise') set('resolved', 'answered', m);
      else if (s.kind === 'promise') s.teamAfterPromise = true;
      else if (s.status === null) set('resolved', 'answered', m);
      continue;
    }

    // conversa entre clientes ("@fulano preciso do extrato" e a resposta do fulano): a equipe não foi chamada
    if (m.elsewhere) continue;
    if (s.status === 'client') clientReplied = true;

    // o cliente confirma que viu/recebeu o que a equipe prometeu ("vi que enviaste o e-mail, obrigado"): promessa cumprida,
    // mesmo que a entrega tenha sido fora do grupo
    if (s.kind === 'promise' && confirmsDelivery(m.type, m.body)) {
      set('resolved', 'confirmed', m);
      continue;
    }

    // cliente: agradecimento/confirmação (a regra de ignorar do sistema, ou o agradecimento logo depois da equipe:
    // "Bom obrigado por analisar o contrato") não abre pendência
    const afterTeam = i > 0 && ordered[i - 1].fromTeam;
    // resposta curta logo depois da equipe, sem pergunta, pedido, número nem problema ("Por nada", "Imagina"): cortesia, mesmo sem
    // uma palavra de agradecimento conhecida. Só quando a equipe não pediu nada ao cliente (aí a resposta é a entrega pedida)
    const denied = hitsNotCourtesy(m.body, opts.notCourtesy);
    const thanksAfterTeam = afterTeam && !denied && isThanksAfterTeam(m.type, m.body);
    const shortCourtesy = afterTeam && s.status !== 'client' && m.opensPending && !thanksAfterTeam && isShortCourtesyAfterTeam(m.type, m.body, opts.notCourtesy);
    if (shortCourtesy) {
      soft.push(m.id);
      held.push(m.id);
    }
    if (!m.opensPending || thanksAfterTeam || shortCourtesy) {
      // "obrigado" depois do retorno da equipe à promessa, ou depois de uma resposta longa (a análise entregue na
      // própria mensagem): encerrado; nos outros casos não muda nada
      if (s.kind === 'promise' && (s.teamAfterPromise || (s.msg?.body?.length ?? 0) >= LONG_REPORT)) set('resolved', 'thanked', m);
      continue;
    }
    // anexo sem texto ou resposta curta que o cliente fecha logo em seguida com uma confirmação ("Tudo certo", "Obrigado"), depois de
    // uma mensagem da equipe que não lhe pediu nada: ele só respondeu/confirmou. Se a equipe pediu algo (status 'client'), o anexo é a entrega pedida e conta, abaixo.
    if (s.status !== 'client' && closedByAck(ordered, i, deliveryPhrases)) {
      held.push(m.id);
      continue;
    }
    // o cliente responde à equipe concordando/confirmando e só informando, sem pedir nada ("Agendado, ... as dúvidas serão sobre X"):
    // não pede resposta da empresa, mesmo sozinho (sem uma confirmação depois). Se a equipe pediu algo ao cliente, vale a regra abaixo.
    if (s.status !== 'client' && answersTeam(ordered, i) && confirmsAndInforms(m.type, m.body, deliveryPhrases)) {
      held.push(m.id);
      continue;
    }
    // a equipe pediu um dado (e-mail, telefone) e o cliente o enviou: e-mail ou número de telefone na resposta é a entrega pedida
    if (s.status === 'client' && m.type === 'text' && hasContactData(m.body)) {
      set('company', 'received', m);
      continue;
    }
    if (s.status === 'client' && (hasFile || findPhrase(text, deliveryPhrases))) {
      set('company', 'received', m);
      continue;
    }
    // promessa em aberto: o cliente cobrar ou escrever de novo não apaga a promessa
    if (s.kind === 'promise') continue;
    const asks = text.includes('?') || findPhrase(text, CLIENT_ASKS);
    // a equipe pediu algo ao cliente e ele responde sem entregar e sem perguntar ou pedir nada (desculpa, "tanta coisa que não
    // deu para organizar", "amanhã envio"): a bola continua com ele (Pendente cliente), não com a empresa
    if (s.status === 'client' && s.kind === 'request' && !asks) {
      held.push(m.id);
      continue;
    }
    set('company', asks ? 'question' : 'reply', m);
  }

  // a equipe reagiu (👍) à mensagem do cliente que sustenta a pendência: conta como resposta, como no "aguardando resposta" (0111).
  // Só vale para a mensagem mais recente do cliente (se ele escreveu de novo depois, a reação foi à anterior) e não encerra promessa da equipe
  const target = s.msg;
  if (s.status === 'company' && (s.kind === 'question' || s.kind === 'reply' || s.kind === 'received') && target && opts.teamReactions?.some((r) => r.messageId === target.id && r.at >= target.at)) {
    set('resolved', 'reacted', target);
  }

  if (!s.status || !s.kind || !s.msg) {
    return { status: null, kind: null, reason: null, excerpt: null, trigger: null, messageId: null, since: null, dueAt: null, actor: null, why: null, softIds: soft };
  }
  return {
    status: s.status,
    kind: s.kind,
    reason: REASON[s.kind],
    excerpt: excerptOf(s.msg.body) ?? (FILE_TYPES.has(s.msg.type) ? `[${s.msg.type === 'image' ? 'imagem' : s.msg.type === 'video' ? 'vídeo' : 'documento'}]` : null),
    trigger: s.trigger,
    messageId: s.msg.id,
    since: s.since,
    dueAt: s.dueAt,
    actor: s.msg.sender,
    heldIds: held,
    why: whyOf(s.kind, s.trigger),
    softIds: soft,
  };
}

/**
 * Menções (@pessoa) no texto: o WhatsApp manda o telefone ou o identificador interno (LID) de quem foi marcado,
 * ex.: "@121839833624806". Só os dígitos, sem repetir.
 */
export function mentionKeys(body: string | null | undefined): string[] {
  if (!body) return [];
  return [...new Set([...body.matchAll(/@(\d{8,20})\b/g)].map((m) => m[1]))];
}

/** Só os dígitos de um jid/telefone/LID ("5551999999999:12@s.whatsapp.net" vira "5551999999999"). */
export const personKey = (v: string | null | undefined): string => (v ?? '').split('@')[0].split(':')[0].replace(/\D/g, '');

/** Quem é a pessoa por trás de um identificador do grupo (telefone ou LID) e se é da equipe; null = não reconhecida. */
type PersonResolver = (key: string) => { person: string; team: boolean } | null;

/**
 * Monta o reconhecimento de pessoas a partir dos participantes do grupo (cada um com jid, LID e telefone) e dos
 * identificadores da equipe (cadastro de atendentes e quem já respondeu como equipe neste grupo).
 */
export function buildResolver(
  participants: { jid?: string | null; lid?: string | null; phone?: string | null }[],
  teamKeys: Iterable<string>,
): PersonResolver {
  const team = new Set([...teamKeys].map(personKey).filter(Boolean));
  const byKey = new Map<string, { person: string; team: boolean }>();
  participants.forEach((p, i) => {
    const keys = [p.jid, p.lid, p.phone].map(personKey).filter(Boolean);
    const isTeam = keys.some((k) => team.has(k));
    for (const k of keys) byKey.set(k, { person: `p${i}`, team: isTeam });
  });
  return (key) => byKey.get(personKey(key)) ?? null;
}

/** Primeiro nome, sem acento e em minúsculas ("Cleber Souza ❤️" vira "cleber"); null se não houver. */
export function firstNameOf(name: string | null | undefined): string | null {
  const plain = (name ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  return /[a-z]{2,}/.exec(plain)?.[0] ?? null;
}

/** Saudações que podem vir antes do nome ("Boa tarde, Cleber!"). */
const GREETING = '(?:ola|oi|opa|ei|eai|e ai|fala|salve|bom dia|boa tarde|boa noite)';
const NOT_NAMES = new Set(['bom', 'boa', 'ola', 'oi', 'opa', 'ei', 'eai', 'fala', 'salve', 'obrigado', 'obrigada', 'valeu', 'ok', 'sim', 'nao', 'tudo', 'bem', 'certo']);
const VOCATIVE = new RegExp(`^(?:${GREETING}[\\s,!.]*)*([a-z]{2,})(?:\\s+[a-z]{2,})?\\s*[,!:?]`);

/**
 * Nome de quem a mensagem chama logo no começo ("Boa tarde, Cleber! Tudo bem?", "Cleber, você viu?"): o primeiro nome,
 * sem acento e em minúsculas. Só vale com pontuação logo depois do nome (ou do sobrenome), para não confundir com uma
 * frase qualquer. null = a mensagem não chama ninguém pelo nome.
 */
export function addressedName(body: string | null | undefined): string | null {
  if (!body) return null;
  const first = body.split('\n')[0].normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim();
  const name = VOCATIVE.exec(first)?.[1] ?? null;
  // "Bom dia!", "Obrigado!", "Ok," são saudações e respostas curtas, não nomes
  return name && !NOT_NAMES.has(name) ? name : null;
}

/** Quem é a pessoa chamada por um primeiro nome: só se for uma pessoa do grupo, que não é da equipe; null = não dá para saber. */
type NameResolver = (firstName: string) => { person: string; team: boolean } | null;

/**
 * Reconhece quem o primeiro nome chama, a partir dos nomes dos participantes e de quem já escreveu no grupo. Na dúvida
 * devolve null (a mensagem continua valendo como antes): o nome também é de alguém da equipe (cadastro, ou quem já
 * respondeu como equipe), ou de mais de uma pessoa do grupo, ou de ninguém conhecido.
 */
export function buildNameResolver(
  participants: { jid?: string | null; lid?: string | null; phone?: string | null; name?: string | null }[],
  messages: FollowupMessage[],
  resolve: PersonResolver,
  teamNames: (string | null | undefined)[] = [],
): NameResolver {
  const teamFirst = new Set(
    [...teamNames, ...messages.filter((m) => m.fromTeam).map((m) => m.sender)].map(firstNameOf).filter((n): n is string => Boolean(n)),
  );
  const byName = new Map<string, Set<string>>();
  const add = (name: string | null | undefined, keys: (string | null | undefined)[]) => {
    const n = firstNameOf(name);
    if (!n) return;
    for (const k of keys) {
      const r = resolve(personKey(k));
      if (r && !r.team) {
        byName.set(n, (byName.get(n) ?? new Set()).add(r.person));
        return;
      }
    }
  };
  for (const p of participants) add(p.name, [p.jid, p.lid, p.phone]);
  for (const m of messages) if (!m.fromTeam) add(m.sender, m.senderKeys ?? []);
  return (first) => {
    if (teamFirst.has(first)) return null;
    const persons = byName.get(first);
    return persons?.size === 1 ? { person: [...persons][0], team: false } : null;
  };
}

/**
 * Conversa entre clientes: a mensagem do cliente que marca (@) só gente do grupo que NÃO é da equipe não chama a equipe.
 * Vira uma conversa lateral entre eles, que continua enquanto a equipe não entra:
 *  - tudo o que a pessoa marcada escreve (resposta, arquivo...) fica de fora;
 *  - quem marcou, ao continuar, também, desde que não peça nada (pergunta, "preciso", "por favor"...).
 * Também vale chamar pelo nome, sem "@" ("Boa tarde, Cleber! Tudo bem?"), se o nome é de uma única pessoa do grupo que não é da equipe.
 * A conversa lateral acaba quando a equipe fala, quando alguém marca a equipe (ou alguém não reconhecido), ou depois de
 * 3 horas / 8 mensagens sem ela continuar. Na dúvida a mensagem continua valendo como antes: nunca esconde um pedido à equipe.
 */
export function markAddressedElsewhere(
  messages: FollowupMessage[],
  resolve: PersonResolver,
  opts: { windowMs?: number; windowMessages?: number; resolveName?: NameResolver } = {},
): FollowupMessage[] {
  const windowMs = opts.windowMs ?? 3 * 3_600_000;
  const windowMessages = opts.windowMessages ?? 8;
  const ordered = [...messages].sort((a, b) => a.at - b.at);
  const hidden = new Set<string>();
  type Thread = { index: number; lastAt: number; author: string | null; persons: Set<string> };
  let thread: Thread | null = null;
  const personOf = (m: FollowupMessage) => {
    for (const k of m.senderKeys ?? []) {
      const r = resolve(k);
      if (r) return r.person;
    }
    return null;
  };
  const asks = (m: FollowupMessage) => m.type === 'text' && Boolean(m.body) && (m.body!.includes('?') || Boolean(findPhrase(` ${normalize(m.body!)} `, CLIENT_ASKS)));
  ordered.forEach((m, i) => {
    if (m.fromTeam) {
      thread = null;
      return;
    }
    if (thread && (i - thread.index > windowMessages || m.at - thread.lastAt > windowMs)) thread = null;
    const me = personOf(m);
    const keys = m.type === 'text' ? mentionKeys(m.body) : [];
    // sem "@": o cliente chamou o outro pelo nome ("Boa tarde, Cleber!"); só vale se o nome é de uma única pessoa do grupo que não é da equipe
    const named = !keys.length && m.type === 'text' && opts.resolveName ? addressedName(m.body) : null;
    const byName = named ? opts.resolveName!(named) : null;
    if (keys.length || byName) {
      const people = byName ? [byName] : keys.map(resolve);
      if (people.every((r) => r && !r.team && r.person !== me)) {
        hidden.add(m.id);
        const persons = people.map((r) => r!.person);
        if (thread) {
          persons.forEach((p) => thread!.persons.add(p));
          thread.index = i;
          thread.lastAt = m.at;
        } else thread = { index: i, lastAt: m.at, author: me, persons: new Set(persons) };
      } else thread = null; // marcou a equipe, alguém não reconhecido ou mistura: vale como antes
      return;
    }
    if (!thread || !me) return;
    if (thread.persons.has(me) || (me === thread.author && !asks(m))) {
      hidden.add(m.id);
      thread.index = i;
      thread.lastAt = m.at;
      if (me !== thread.author) thread.persons.add(me);
    }
  });
  return hidden.size ? messages.map((m) => (hidden.has(m.id) ? { ...m, elsewhere: true } : m)) : messages;
}

/** Frase que explica qual regra decidiu (mostrada na conversa, para conferir se a regra acertou). */
function whyOf(kind: FollowupKind, trigger: string | null): string {
  const t = trigger ? ` Frase detectada: "${trigger}".` : '';
  switch (kind) {
    case 'question':
      return `O cliente perguntou ou pediu (tem "?" ou uma frase de pedido) e a equipe ainda não respondeu depois.${t}`;
    case 'reply':
      return 'O cliente escreveu e a equipe ainda não respondeu depois. A mensagem não foi reconhecida como agradecimento, confirmação, informe nem resposta curta de cortesia.';
    case 'promise':
      return `A equipe prometeu algo e ainda não entregou nem respondeu com a análise.${t}`;
    case 'received':
      return 'A equipe pediu algo ao cliente, ele enviou (arquivo ou frase de entrega) e falta a equipe conferir.';
    case 'request':
      return `A equipe pediu algo ao cliente e ele ainda não enviou.${t}`;
    default:
      return REASON[kind];
  }
}

const REASON: Record<FollowupKind, string> = {
  question: 'Pergunta ou pedido do cliente sem resposta',
  reply: 'Mensagem do cliente sem resposta',
  promise: 'Promessa da equipe ainda sem entrega',
  received: 'Cliente enviou o que foi pedido; falta a equipe conferir',
  request: 'Equipe pediu algo ao cliente e aguarda',
  answered: 'Equipe respondeu',
  delivered: 'Equipe entregou o que foi pedido',
  closed: 'Conversa encerrada pela equipe',
  thanked: 'Cliente agradeceu depois do retorno',
  confirmed: 'Cliente confirmou que recebeu o que foi prometido',
  reacted: 'Equipe reagiu à mensagem do cliente',
};
