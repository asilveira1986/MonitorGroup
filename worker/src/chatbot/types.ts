/** Chatbot de atendimento (0240): tipos compartilhados entre o serviço, o envio e o banco. */

export type ChatbotOptionKind = 'sector' | 'message' | 'human';

export type ChatbotOption = {
  id: string;
  label: string;
  kind: ChatbotOptionKind;
  sectorId: string | null;
  sectorName: string | null;
  /** texto personalizado (resposta do 'message'; nos demais, substitui a mensagem padrão de direcionamento) */
  reply: string;
};

export type ChatbotSettings = {
  companyId: string;
  enabled: boolean;
  welcomeMessage: string;
  menuPrompt: string;
  invalidMessage: string;
  handoffMessage: string;
  resetHours: number;
  maxInvalid: number;
  options: ChatbotOption[];
};

export type ChatbotSession = {
  chatId: string;
  status: 'menu' | 'handoff';
  invalidCount: number;
  updatedAt: Date;
};

export type ChatState = {
  assignedTo: string | null;
  closedAt: Date | null;
};

export type HandoffAlert = {
  companyId: string;
  instanceId: string;
  chatId: string;
  /** quem recebe o aviso em tela (membros do setor); vazio: administradores */
  title: string;
  description: string;
  sectorId: string | null;
};

/** Acesso ao banco. Em produção é o Supabase (store.ts); nos testes, uma versão em memória. */
export interface ChatbotStore {
  /** null quando o chatbot não está configurado (ou o script do banco não rodou) */
  getSettings(companyId: string): Promise<ChatbotSettings | null>;
  getChatState(chatId: string): Promise<ChatState | null>;
  getSession(chatId: string): Promise<ChatbotSession | null>;
  saveSession(s: {
    chatId: string;
    companyId: string;
    status: 'menu' | 'handoff';
    invalidCount: number;
    option?: ChatbotOption | null;
    at: Date;
  }): Promise<void>;
  createHandoffAlert(a: HandoffAlert): Promise<void>;
}

export interface ChatbotSender {
  sendText(req: { instanceId: string; jid: string; text: string }): Promise<string>;
}
