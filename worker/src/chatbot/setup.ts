import { generateMessageIDV2 } from 'baileys';
import { serializePollMessage } from '../closing-flow/poll.js';
import { createSender } from '../automation/sender.js';
import type { SockLike } from '../automation/types.js';

type PollSock = SockLike & { sendMessage(jid: string, content: unknown, opts?: { messageId?: string }): Promise<unknown> };
import { env } from '../env.js';
import { logger } from '../logger.js';
import { createChatbot, type ChatbotService } from './service.js';
import { createSupabaseChatbotStore } from './store.js';

/**
 * Monta o chatbot (0240) sobre as conexões do worker e o Supabase. O eco das mensagens do robô entra na conversa
 * privada como mensagem enviada pelo número conectado (a equipe vê o que o cliente recebeu).
 */
export function createWorkerChatbot(connections: { getSock(instanceId: string): SockLike | undefined }): ChatbotService {
  const text = createSender({
    getSock: (instanceId) => connections.getSock(instanceId),
    generateId: (sock) => generateMessageIDV2(sock.user?.id),
    onSending: () => undefined,
    minIntervalMs: env.sendMinIntervalMs,
  });
  return createChatbot({
    store: createSupabaseChatbotStore(),
    sender: {
      sendText: (req) => text.send({ ...req, typing: true }),
      async sendPoll(req) {
        const sock = connections.getSock(req.instanceId) as PollSock | undefined;
        if (!sock || !sock.user) throw new Error('WhatsApp da instância não está conectado.');
        const id = generateMessageIDV2(sock.user.id);
        const sent = (await sock.sendMessage(req.jid, { poll: { name: req.question, values: req.options, selectableCount: 1 } }, { messageId: id })) as { message?: unknown } | undefined;
        if (!sent?.message) throw new Error('A enquete foi enviada sem retorno da mensagem.');
        return { id, message: serializePollMessage(sent.message) };
      },
    },
    logger,
  });
}
