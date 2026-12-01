// CÓPIA IDÊNTICA: este arquivo existe também em worker/src/acknowledgement.ts e web/src/lib/acknowledgement.ts (o painel e o worker são
// implantados separadamente). Altere nos dois lugares: o teste worker/src/acknowledgement.test.ts falha se divergirem.
/**
 * Mensagens a ignorar: agradecimentos e confirmações do cliente ("ok", "obrigado", 👍) que não
 * pedem resposta. Além da lista padrão, cada empresa cadastra as próprias frases
 * (Configurações › Respostas e mensagens › Mensagens a ignorar), ex.: "obrigado pelo retorno, doutora".
 *
 * Uma frase cadastrada vale quando a mensagem é ela (sem diferenciar acentos, maiúsculas e
 * pontuação) ou ela com sobras que também são de agradecimento/emoji ("Obrigado pelo retorno
 * doutora 🙏 valeu"). Pergunta ("…, mas e o prazo?") nunca é ignorada.
 *
 * ATENÇÃO: arquivo idêntico em worker/src/acknowledgement.ts e web/src/lib/acknowledgement.ts
 * (o painel testa as frases na hora). Um teste do worker confere que os dois são iguais.
 */

const ACKNOWLEDGEMENTS = new Set([
  'ok', 'okay', 'oks', 'okk', 'blz', 'beleza', 'obrigado', 'obrigada', 'obg', 'brigado', 'brigada', 'valeu', 'vlw',
  'show', 'top', 'perfeito', 'certo', 'ta bom', 'tá bom', 'tudo bem', 'combinado', 'entendi', 'otimo', 'ótimo',
  'muito obrigado', 'muito obrigada', 'obrigado!', 'de nada', 'por nada', 'imagina', 'magina', 'disponha', 'as ordens', 'às ordens', 'sempre as ordens', 'sempre às ordens', 'sim', 'ok obrigado', 'ok obrigada', 'joia', 'jóia',
]);

/** Palavras que, sozinhas ou combinadas, só agradecem ou confirmam. */
const ACK_WORDS = new Set([
  'ok', 'okay', 'oks', 'okk', 'blz', 'beleza', 'obrigado', 'obrigada', 'obrigadao', 'obg', 'brigado', 'brigada', 'valeu',
  'vlw', 'show', 'top', 'perfeito', 'perfeita', 'certo', 'ta', 'bom', 'tudo', 'bem', 'combinado', 'entendi', 'otimo',
  'otima', 'recebi', 'recebido', 'recebida', 'chegou', 'deu', 'funcionou', 'resolvido', 'joia', 'muito', 'mto', 'pela',
  'ajuda', 'demais', 'sim', 'de', 'nada', 'e', 'pessoal', 'gente', 'galera', 'tmj', 'abraco', 'abracos', 'fechado',
  'maravilha', 'excelente', 'agradeco', 'grato', 'grata',
  // retribuir o agradecimento ("eu que agradeço", "nós que agradecemos", "igualmente")
  'eu', 'que', 'nos', 'agradecemos', 'agradecido', 'agradecida', 'igualmente', 'voce', 'voces', 'vc', 'vcs', 'tambem', 'tb',
  // despedidas e votos ("bom final de semana", "boa semana", "até mais", "boa noite")
  'boa', 'otimo', 'final', 'fim', 'semana', 'feriado', 'descanso', 'dia', 'tarde', 'noite', 'ate', 'logo', 'mais', 'amanha',
  'tenha', 'tenham', 'pra', 'para', 'a', 'o', 'um', 'uma', 'att', 'atenciosamente', 'abs',
  // "qualquer dúvida só nos chamar", "fico à disposição"
  'qualquer', 'duvida', 'duvidas', 'so', 'chamar', 'chama', 'estamos', 'estou', 'fico', 'ficamos', 'disposicao', 'no', 'aguardo',
  // tratamento ("obrigado, doutora")
  'doutor', 'doutora', 'dr', 'dra', 'senhor', 'senhora', 'sr', 'sra',
]);

/** Exemplos mostrados na tela (a lista padrão, que vale sempre). */
export const DEFAULT_ACK_EXAMPLES = ['ok', 'obrigado', 'valeu', 'recebi, obrigado!', 'show, valeu pessoal', '👍', '🙏'];

const cleanAck = (body: string) =>
  body
    .trim()
    .toLowerCase()
    .replace(/[!.,;:?\s]+$/g, '')
    .replace(/\s+/g, ' ');

/** Sem acentos, minúsculas, só letras/números/emoji separados por um espaço. */
const normalizePhrase = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}?]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const EMOJI_ONLY = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}‍️⃣\s]+$/u;

/** Figurinha ou mensagem só com emojis (👍, 🙏, 😊 ...). */
export function isStickerOrEmoji(type: string, body: string | null): boolean {
  if (type === 'sticker') return true;
  if (type !== 'text' || !body) return false;
  const cleaned = cleanAck(body);
  if (!cleaned || !/[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(cleaned)) return false;
  return EMOJI_ONLY.test(cleaned);
}

/** Texto só com palavras de agradecimento/confirmação/despedida e emojis (até 8 palavras, sem pergunta). */
function onlyAckWords(cleaned: string): boolean {
  if (/\?/.test(cleaned)) return false;
  const words = cleaned
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z]+/)
    .filter(Boolean);
  // até 8 palavras: "Obrigada, bom final de semana para vocês" (pergunta já foi descartada acima)
  return words.length > 0 && words.length <= 8 && words.every((w) => ACK_WORDS.has(w));
}

/** A mensagem é uma das frases cadastradas (com sobras só de agradecimento/emoji)? */
export function matchIgnorePhrase(body: string | null, phrases: string[] | null | undefined): string | null {
  if (!body || !phrases?.length) return null;
  const text = ` ${normalizePhrase(body)} `;
  if (text.includes('?')) return null;
  for (const phrase of phrases) {
    const p = normalizePhrase(phrase);
    if (!p || !text.includes(` ${p} `)) continue;
    const rest = text.split(` ${p} `).join(' ').trim();
    if (!rest || EMOJI_ONLY.test(rest) || onlyAckWords(rest.replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}]/gu, ' ').trim())) {
      return phrase;
    }
  }
  return null;
}

/** Mensagem de confirmação/agradecimento que não exige resposta (lista padrão + frases da empresa). */
export function isAcknowledgement(type: string, body: string | null, phrases?: string[] | null): boolean {
  if (isStickerOrEmoji(type, body)) return true;
  if (type !== 'text' || !body) return false;
  const cleaned = cleanAck(body);
  if (!cleaned) return false;
  if (ACKNOWLEDGEMENTS.has(cleaned)) return true;
  if (matchIgnorePhrase(body, phrases)) return true;
  // frase curta só com palavras de agradecimento/confirmação ("Recebi, obrigado!", "show, valeu 👍")
  return onlyAckWords(cleaned);
}

/** Palavras de agradecimento/confirmação que, depois de uma mensagem da equipe, encerram o assunto. */
const THANKS_RE =
  /^(obrigad\w*|brigad\w*|obg|agradec\w*|grat[oa]s?|valeu|vlw|combinado|perfeit[oa]|otim[oa]|show|beleza|blz|ok|okay|okk|certo|entendi|entendido|maravilha|excelente|melhoras|recebi|recebid[oa]|top|joia|fechado|tranquilo|tmj|amem|amen|disponha|imagina|magina|ordens|disposicao)$/;
/** Palavras de pedido, dúvida ou problema: a mensagem pede resposta mesmo agradecendo. */
const REQUEST_WORDS = new Set([
  'preciso', 'precisamos', 'precisa', 'poderia', 'poderiam', 'pode', 'podem', 'podes', 'consegue', 'conseguem', 'conseguiria',
  'quando', 'como', 'qual', 'quais', 'onde', 'porque', 'porq', 'pq', 'favor', 'solicito', 'solicitar', 'gostaria', 'queria',
  'quero', 'mas', 'porem', 'entretanto', 'contudo', 'problema', 'erro', 'urgente', 'ainda', 'falta', 'faltou', 'faltando',
  'nao', 'nada', 'envia', 'enviar', 'enviem', 'manda', 'mandar', 'mande', 'verificar', 'verifica', 'verificam', 'ajudar',
  'duvida', 'duvidas', 'pergunta', 'aguardando', 'aguardo', 'aguardamos', 'segue', 'seguem', 'anexo', 'anexei', 'enviei', 'mandei', 'ninguem', 'responde', 'responderam', 'demora', 'demorando', 'parado', 'sumiu', 'vence', 'vencem', 'vencimento', 'retorno', 'prazo', 'cade', 'novidade', 'novidades', 'outra', 'outro',
]);

/**
 * Logo depois de uma mensagem da equipe: o cliente só agradece ou confirma ("Combinado Alex!
 * Obrigada!", "Melhoras.", "Perfeito, obrigado pela atenção Dra. Ana") e não abre pendência.
 * Mais solto que isAcknowledgement (aceita nomes e palavras soltas), mas só vale nesse momento e
 * nunca com pergunta, pedido, problema ou "não"; até 15 palavras.
 */
export function isThanksAfterTeam(type: string, body: string | null): boolean {
  if (type !== 'text' || !body || body.includes('?')) return false;
  const words = body
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    // "de nada" / "por nada": resposta de cortesia (a palavra "nada" sozinha seria sinal de problema: "não recebi nada")
    .replace(/\b(?:de|por) nada\b/g, 'disponha')
    .split(/[^a-z]+/)
    .filter(Boolean);
  if (!words.length || words.length > 15) return false;
  if (words.some((w) => REQUEST_WORDS.has(w))) return false;
  return words.some((w) => THANKS_RE.test(w));
}

/** A mensagem tem alguma das frases que a equipe marcou como "Era pedido" (nunca valem como cortesia)? */
export function hitsNotCourtesy(body: string | null, notCourtesy?: string[] | null): boolean {
  if (!body || !notCourtesy?.length) return false;
  const clean = (t: string) =>
    t
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z]+/g, ' ')
      .trim();
  const padded = ` ${clean(body)} `;
  return notCourtesy.some((phrase) => {
    const p = clean(phrase);
    return Boolean(p) && padded.includes(` ${p} `);
  });
}

/** Cumprimentos: uma resposta só com eles ("Bom dia") ainda espera retorno da equipe. */
const GREETING_WORDS = new Set(['oi', 'ola', 'bom', 'boa', 'dia', 'tarde', 'noite', 'opa', 'eai', 'tudo']);
/** Negação e contraste: "sem", "nem", "nunca"... costumam acompanhar problema. */
const NEGATION_WORDS = new Set(['sem', 'nem', 'nunca', 'jamais', 'tampouco']);

/**
 * Resposta curta do cliente logo depois da equipe que não pede nada ("Por nada", "Imagina", "Isso mesmo"). Em vez de exigir uma
 * palavra de agradecimento conhecida, vale o contrário: curta (até 5 palavras e 40 caracteres), sem pergunta, número, endereço, marcação, cumprimento, negação nem palavra de pedido/problema, é cortesia. As frases em
 * `notCourtesy` (as que a equipe marcou como "Era pedido") nunca valem. Só o classificador da pendência usa, e só quando a
 * equipe não pediu nada ao cliente.
 */
export function isShortCourtesyAfterTeam(type: string, body: string | null, notCourtesy?: string[] | null): boolean {
  if (type !== 'text' || !body) return false;
  const raw = body.trim();
  if (!raw || raw.length > 40 || /[?@]|\d|https?:|www\./i.test(raw)) return false;
  const norm = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    // "de nada" / "por nada" são cortesia ("nada" sozinho é sinal de problema)
    .replace(/\b(?:de|por) nada\b/g, 'disponha')
    .replace(/[^a-z]+/g, ' ')
    .trim();
  const words = norm.split(' ').filter(Boolean);
  if (!words.length || words.length > 5) return false;
  if (words.some((w) => REQUEST_WORDS.has(w) || GREETING_WORDS.has(w) || NEGATION_WORDS.has(w))) return false;
  if (hitsNotCourtesy(body, notCourtesy)) return false;
  return true;
}
