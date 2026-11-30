/**
 * Endereço (jid) certo para enviar uma mensagem privada.
 *
 * O número de uma conversa pode estar guardado com o 9 do celular brasileiro (5551 9 9625-0257) enquanto a conta do WhatsApp é
 * antiga e foi registrada sem ele (5551 9625-0257). Mandar para o endereço errado não dá erro: o WhatsApp aceita e não entrega.
 * `onWhatsApp` devolve o endereço como o WhatsApp conhece. Esta peça resolve (e guarda por algumas horas, por conversa, para o
 * envio continuar rápido) antes de enviar. Sem dependências, testada em jid-resolve.test.ts.
 */

/** Resposta de `onWhatsApp` (só o que interessa). */
export type LookupResult = { exists?: boolean; jid?: string } | undefined;

const TTL_MS = 6 * 3_600_000;

/** Celular/fixo brasileiro no formato de telefone do WhatsApp: 55 + DDD + 8 ou 9 dígitos. O 9 é onde mora a dúvida. */
export function isBrazilianPhoneJid(jid: string): boolean {
  const m = /^(\d+)@s\.whatsapp\.net$/.exec(jid);
  return Boolean(m && /^55\d{10,11}$/.test(m[1]));
}

export class JidCache {
  private map = new Map<string, { jid: string; at: number }>();

  constructor(private now: () => number = Date.now) {}

  get(key: string): string | null {
    const hit = this.map.get(key);
    if (!hit) return null;
    if (this.now() - hit.at > TTL_MS) {
      this.map.delete(key);
      return null;
    }
    return hit.jid;
  }

  set(key: string, jid: string) {
    this.map.set(key, { jid, at: this.now() });
    if (this.map.size > 5000) for (const [k, v] of this.map) if (this.now() - v.at > TTL_MS) this.map.delete(k);
  }
}

/** Tira o dispositivo/servidor do jid ("5551...:12@s.whatsapp.net" vira "5551...@s.whatsapp.net"). */
const normalizeJid = (jid: string) => `${jid.split('@')[0].split(':')[0]}@${jid.split('@')[1] ?? 's.whatsapp.net'}`;

/**
 * Para onde enviar. Conversa por @lid e outros endereços seguem como estão. Número de telefone:
 *  - conversa nova (strict): confere sempre; se o número não tem WhatsApp, erro;
 *  - conversa com histórico: só confere números brasileiros (onde o 9 muda o endereço); se a consulta falhar ou não achar,
 *    mantém o endereço guardado (o envio nunca para por isso).
 * O endereço achado fica guardado por conversa, e a consulta não se repete a cada mensagem.
 */
export async function resolveDestination(opts: {
  jid: string;
  strict: boolean;
  cache: JidCache;
  lookup: (phone: string) => Promise<LookupResult[] | LookupResult | null | undefined>;
}): Promise<string> {
  const { jid, strict, cache, lookup } = opts;
  if (!jid.endsWith('@s.whatsapp.net')) return jid;
  if (!strict && !isBrazilianPhoneJid(jid)) return jid;
  const cached = cache.get(jid);
  if (cached) return cached;
  let found: LookupResult;
  try {
    const res = await lookup(jid.split('@')[0]);
    found = Array.isArray(res) ? res[0] : (res ?? undefined);
  } catch (err) {
    if (strict) throw err;
    return jid;
  }
  if (found?.exists && found.jid) {
    const resolved = normalizeJid(found.jid);
    cache.set(jid, resolved);
    return resolved;
  }
  if (strict) throw new Error('Este número não tem WhatsApp.');
  return jid;
}

/** Até quantos dias atrás o worker reenvia mensagens que foram para o endereço errado (mais velhas já não fazem sentido para o cliente). */
export const REDELIVER_DAYS = 7;

/** Uma mensagem privada enviada pelo painel, para decidir se precisa ser reenviada ao endereço certo. */
export type RedeliveryCandidate = {
  /** o envio já foi reenviado antes (marca guardada no próprio envio) */
  marked: boolean;
  chatJid: string;
  sentAt: string | null;
  /** tique da mensagem (null = nenhum aviso do WhatsApp; 3 = entregue, 4 = lida) */
  status: number | null;
  /** apagada ou oculta na conversa */
  gone: boolean;
  /**
   * a conversa já seguiu depois desta mensagem: veio uma mensagem do cliente (resposta) ou uma mensagem da equipe que chegou
   * (entregue ou lida). Mensagens da equipe que também não chegaram NÃO contam (todas as que falharam são reenviadas).
   */
  movedOn: boolean;
};

/**
 * Vale reenviar? Só mensagem de conversa com número brasileiro (onde o endereço pode estar com o 9 errado), que o WhatsApp nunca
 * confirmou como entregue ou lida, não apagada, ainda não reenviada, dos últimos dias e cuja conversa ainda não seguiu (sem resposta do cliente nem mensagem da equipe entregue depois). Quem chama ainda confere se o endereço
 * certo difere do guardado: se for o mesmo, a mensagem foi para o lugar certo e só está esperando o cliente.
 */
export function needsRedelivery(c: RedeliveryCandidate, now: number, days = REDELIVER_DAYS): boolean {
  if (c.marked || c.gone || !c.sentAt || c.movedOn) return false;
  if (!isBrazilianPhoneJid(c.chatJid)) return false;
  if (c.status !== null && c.status >= 3) return false;
  return now - new Date(c.sentAt).getTime() <= days * 86_400_000;
}
