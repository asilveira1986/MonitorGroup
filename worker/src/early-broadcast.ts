/**
 * Aviso antecipado de mensagem enviada pelo painel: assim que o WhatsApp aceita o texto, o worker avisa a tela pelo Broadcast do
 * Supabase (canal privado `private:<empresa>`) sem esperar gravar no banco. A tela troca o relógio por ✓ na hora e, quando a linha
 * real chega (gatilho do banco, 0205), ela substitui a provisória. Só texto simples (sem arquivo, citação nem encaminhada).
 */
export type EarlyInput = {
  outgoingId: string;
  chatId: string;
  companyId: string;
  waMessageId: string;
  body: string;
  senderName: string;
  sentAt: string;
};

/** O que a tela recebe: no formato dos avisos do banco, com `op: 'EARLY'` e uma linha provisória (id `early-<id do WhatsApp>`). */
export function earlyPayload(i: EarlyInput) {
  return {
    table: 'private_messages',
    op: 'EARLY',
    row: {
      id: `early-${i.waMessageId}`,
      chat_id: i.chatId,
      company_id: i.companyId,
      wa_message_id: i.waMessageId,
      from_me: true,
      sender_name: i.senderName,
      message_type: 'text',
      body: i.body,
      sent_at: i.sentAt,
      wa_status: 2,
      outgoing_id: i.outgoingId,
    },
  };
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean }>;

/** Envia o aviso pela API HTTP do Realtime (não precisa de canal aberto). Nunca lança: o aviso é só um acelerador. */
export async function sendEarly(
  cfg: { supabaseUrl: string; serviceKey: string },
  i: EarlyInput,
  fetchImpl: Fetch = fetch as unknown as Fetch,
  timeoutMs = 2000,
): Promise<boolean> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${cfg.supabaseUrl.replace(/\/+$/, '')}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: cfg.serviceKey, authorization: `Bearer ${cfg.serviceKey}` },
      body: JSON.stringify({ messages: [{ topic: `private:${i.companyId}`, event: 'chg', payload: earlyPayload(i), private: true }] }),
      signal: ctl.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Aviso antecipado de um envio do grupo: a fila da conversa passa a mostrar "Enviada" (✓) na hora; a mensagem real chega depois. */
export function groupEarlyPayload(i: { outgoingId: string; groupId: string; waMessageId: string; sentAt: string }) {
  return {
    table: 'outgoing_messages',
    op: 'EARLY',
    row: { id: i.outgoingId, group_id: i.groupId, status: 'sent', wa_message_id: i.waMessageId, sent_at: i.sentAt, error: null },
  };
}

/** Envia um aviso qualquer pela API HTTP do Realtime, num canal privado (`topic`). Nunca lança: o aviso é só um acelerador. */
export async function sendBroadcast(
  cfg: { supabaseUrl: string; serviceKey: string },
  topic: string,
  payload: unknown,
  fetchImpl: Fetch = fetch as unknown as Fetch,
  timeoutMs = 2000,
): Promise<boolean> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${cfg.supabaseUrl.replace(/\/+$/, '')}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: cfg.serviceKey, authorization: `Bearer ${cfg.serviceKey}` },
      body: JSON.stringify({ messages: [{ topic, event: 'chg', payload, private: true }] }),
      signal: ctl.signal,
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
