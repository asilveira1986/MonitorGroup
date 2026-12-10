/**
 * Versão das regras de pendência. A pendência de cada conversa guarda com qual versão foi calculada; quando o worker sobe com
 * uma versão mais nova, ele recalcula sozinho as conversas calculadas com a antiga (sem ninguém mexer nas Configurações).
 *
 * Quem altera acknowledgement.ts, followup.ts ou followup-phrases.ts precisa subir `version` e atualizar `hash`: o teste
 * followup-rules.test.ts falha enquanto os dois não combinarem com os arquivos (o hash é a impressão digital das regras).
 */
export const FOLLOWUP_RULES = { version: 4, hash: '1ea94c8e0acaba6a' };
