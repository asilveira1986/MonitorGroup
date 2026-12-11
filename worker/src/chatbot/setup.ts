import { generateMessageIDV2 } from 'baileys';
import { createSender } from '../automation/sender.js';
import type { SockLike } from '../automation/types.js';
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
    sender: { sendText: (req) => text.send({ ...req, typing: true }) },
    logger,
  });
}
