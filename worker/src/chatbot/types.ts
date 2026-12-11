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

export type ChatbotMenuStyle = 'numbered' | 'poll';

export type ChatbotSettings = {
  companyId: string;
  enabled: boolean;
  /** lista numerada no texto, ou enquete do WhatsApp (o cliente toca na opção) */
  menuStyle: ChatbotMenuStyle;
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
  /** guarda a enquete enviada: a chave para ler os votos depois */
  savePoll(p: { pollWaId: string; companyId: string; chatId: string; instanceId: string; jid: string; optionIds: string[]; message: string }): Promise<void>;
  getPoll(pollWaId: string): Promise<ChatbotPoll | null>;
  /** esta conversa é de um número em teste (0242)? o chatbot responde a ela mesmo desligado */
  hasActiveTest(companyId: string, chatId: string): Promise<boolean>;
  listPendingTests(): Promise<ChatbotTest[]>;
  /** zera o ponto da conversa desse número, para o teste começar do menu */
  resetSessionsByPhone(companyId: string, phone: string): Promise<void>;
  markTest(id: string, status: 'active' | 'failed', info: { error?: string; expiresAt?: Date }): Promise<void>;
}

export type ChatbotTest = { id: string; companyId: string; instanceId: string; phone: string };

export type ChatbotPoll = { pollWaId: string; companyId: string; chatId: string; instanceId: string; jid: string; optionIds: string[] };

export interface ChatbotSender {
  sendText(req: { instanceId: string; jid: string; text: string }): Promise<string>;
  /** devolve o id da enquete e a mensagem serializada (para abrir os votos depois) */
  sendPoll(req: { instanceId: string; jid: string; question: string; options: string[] }): Promise<{ id: string; message: string }>;
}
