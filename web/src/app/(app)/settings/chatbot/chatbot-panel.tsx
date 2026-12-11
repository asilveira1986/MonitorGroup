'use client';

import { ArrowDown, ArrowUp, Bot, FlaskConical, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Badge, Button, Card, CardHeader, EmptyState, Field, Input, Select, Textarea, Toggle } from '@/components/ui';
import { DEFAULTS, KIND_LABEL, MAX_OPTIONS, MENU_STYLE_LABEL, emptyOption, previewMenu, type ChatbotMenuStyle, type ChatbotOptionKind, type ChatbotOptionValue } from '@/lib/chatbot';
import { timeAgo } from '@/lib/format';
import { saveChatbot, startChatbotTest } from './actions';

export type ChatbotSettingsItem = {
  enabled: boolean;
  menu_style?: ChatbotMenuStyle | null;
  welcome_message: string;
  menu_prompt: string;
  invalid_message: string;
  handoff_message: string;
  reset_hours: number;
  max_invalid: number;
};
export type ChatbotOptionItem = { id: string; label: string; kind: ChatbotOptionKind; sector_id: string | null; reply: string; enabled: boolean };
export type ChatbotTestItem = { id: string; phone: string; status: 'pending' | 'active' | 'expired' | 'failed'; error: string | null; created_at: string; expires_at: string | null; live: boolean };
export type ChatbotSessionItem = {
  chat_id: string;
  status: 'menu' | 'handoff';
  option_label: string | null;
  sector_name: string | null;
  updated_at: string;
  private_chats: { name: string | null; phone: string | null } | null;
};

export function ChatbotPanel({
  isAdmin,
  settings,
  options: initial,
  sectors,
  sessions,
  tests,
}: {
  isAdmin: boolean;
  settings: ChatbotSettingsItem | null;
  options: ChatbotOptionItem[];
  sectors: { id: string; name: string }[];
  sessions: ChatbotSessionItem[];
  tests: ChatbotTestItem[];
}) {
  const router = useRouter();
  const [testPhone, setTestPhone] = useState('');
  const [enabled, setEnabled] = useState(settings?.enabled ?? false);
  const [menuStyle, setMenuStyle] = useState<ChatbotMenuStyle>(settings?.menu_style === 'poll' ? 'poll' : 'numbered');
  const [welcome, setWelcome] = useState(settings?.welcome_message ?? DEFAULTS.welcomeMessage);
  const [prompt, setPrompt] = useState(settings?.menu_prompt ?? DEFAULTS.menuPrompt);
  const [invalid, setInvalid] = useState(settings?.invalid_message ?? DEFAULTS.invalidMessage);
  const [handoff, setHandoff] = useState(settings?.handoff_message ?? DEFAULTS.handoffMessage);
  const [reset, setReset] = useState(String(settings?.reset_hours ?? DEFAULTS.resetHours));
  const [maxInvalid, setMaxInvalid] = useState(String(settings?.max_invalid ?? DEFAULTS.maxInvalid));
  const [options, setOptions] = useState<ChatbotOptionValue[]>(
    initial.map((o) => ({ id: o.id, label: o.label, kind: o.kind, sectorId: o.sector_id, reply: o.reply, enabled: o.enabled })),
  );
  const [pending, startTransition] = useTransition();

  const setOption = (i: number, patch: Partial<ChatbotOptionValue>) => setOptions((prev) => prev.map((o, k) => (k === i ? { ...o, ...patch } : o)));
  const move = (i: number, to: number) =>
    setOptions((prev) => {
      if (to < 0 || to >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[to]] = [next[to]!, next[i]!];
      return next;
    });

  const save = () =>
    startTransition(async () => {
      const res = await saveChatbot({ enabled, menuStyle, welcomeMessage: welcome, menuPrompt: prompt, invalidMessage: invalid, handoffMessage: handoff, resetHours: reset, maxInvalid, options });
      if (!res.ok) return void toast.error(res.error);
      toast.success(enabled ? 'Chatbot salvo e ligado' : 'Chatbot salvo (desligado)');
    });

  const sendTest = () =>
    startTransition(async () => {
      const res = await startChatbotTest(testPhone);
      if (!res.ok) return void toast.error(res.error);
      toast.success('Teste pedido: a mensagem de convite chega em instantes');
    });

  const dis = pending || !isAdmin;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title={
            <>
              <Bot className="h-4 w-4" aria-hidden /> Chatbot de atendimento
            </>
          }
          description="Quando um cliente escreve no privado, o chatbot envia a primeira mensagem com um menu numerado, direciona para o setor escolhido (e avisa quem é dele) ou responde com uma mensagem personalizada. O WhatsApp não permite botões de verdade em números comuns: o cliente responde com o número da opção. Só age em conversas sem atendente responsável e só em mensagens novas."
        />
        <div className="space-y-3 px-4 pb-4 pt-3 sm:px-5 sm:pb-5">
          <Toggle checked={enabled} onChange={setEnabled} disabled={dis} label={<span className="text-sm font-medium">Chatbot ligado</span>} />
          <p className="text-xs text-muted">
            {enabled ? 'Depois de salvar, o chatbot passa a responder as conversas privadas novas.' : 'Desligado: o sistema funciona como antes, sem nenhuma resposta automática. Monte tudo com calma e ligue por último.'}
          </p>
        </div>
      </Card>

      <Card>
        <CardHeader title="Mensagens" description="Use {nome} para o primeiro nome do cliente e {setor} para o nome do setor escolhido." />
        <div className="space-y-4 px-4 pb-4 pt-3 sm:px-5 sm:pb-5">
          <Field label="Primeira mensagem">
            <Textarea value={welcome} onChange={(e) => setWelcome(e.target.value)} rows={3} maxLength={1000} disabled={dis} />
          </Field>
          <Field label="Como o menu aparece para o cliente" hint="A enquete é o mais próximo de botões que o WhatsApp permite a números comuns. Em qualquer estilo, digitar o número da opção também funciona.">
            <Select value={menuStyle} onChange={(e) => setMenuStyle(e.target.value as ChatbotMenuStyle)} disabled={dis}>
              {(Object.keys(MENU_STYLE_LABEL) as ChatbotMenuStyle[]).map((k) => (
                <option key={k} value={k}>
                  {MENU_STYLE_LABEL[k]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={menuStyle === 'poll' ? 'Pergunta da enquete' : 'Texto acima do menu'}>
            <Input value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={1000} disabled={dis} />
          </Field>
          <Field label="Quando o cliente responde algo que não é uma opção">
            <Input value={invalid} onChange={(e) => setInvalid(e.target.value)} maxLength={1000} disabled={dis} />
          </Field>
          <Field label="Mensagem ao direcionar para um setor ou atendente" hint="Cada opção pode ter a sua própria mensagem; esta vale quando ela ficar vazia.">
            <Textarea value={handoff} onChange={(e) => setHandoff(e.target.value)} rows={2} maxLength={1000} disabled={dis} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Recomeçar a conversa depois de (h)" hint="Sem mensagens por esse tempo, o cliente recebe a primeira mensagem de novo. Direcionado, o robô fica em silêncio até lá.">
              <Input type="number" min={1} max={168} inputMode="numeric" value={reset} onChange={(e) => setReset(e.target.value)} disabled={dis} />
            </Field>
            <Field label="Respostas não entendidas antes de chamar um atendente">
              <Input type="number" min={1} max={5} inputMode="numeric" value={maxInvalid} onChange={(e) => setMaxInvalid(e.target.value)} disabled={dis} />
            </Field>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader title="Opções do menu" description="Cada opção vira um número no menu, na ordem abaixo. Máximo de 9." />
        <div className="space-y-3 px-4 pb-4 pt-3 sm:px-5 sm:pb-5">
          {options.length === 0 && <p className="text-sm text-ink-2">Nenhuma opção ainda. Adicione a primeira abaixo (por exemplo, um setor).</p>}
          <ul className="space-y-3">
            {options.map((o, i) => (
              <li key={o.id ?? `new-${i}`} className="space-y-2 rounded-xl border border-line p-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-muted">{i + 1}</span>
                  <Input value={o.label} onChange={(e) => setOption(i, { label: e.target.value })} maxLength={80} placeholder="Texto da opção (ex.: Financeiro)" disabled={dis} aria-label={`Texto da opção ${i + 1}`} />
                  <Button variant="ghost" size="sm" onClick={() => move(i, i - 1)} disabled={dis || i === 0} aria-label={`Subir a opção ${i + 1}`}>
                    <ArrowUp className="h-4 w-4" />
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => move(i, i + 1)} disabled={dis || i === options.length - 1} aria-label={`Descer a opção ${i + 1}`}>
                    <ArrowDown className="h-4 w-4" />
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setOptions((p) => p.filter((_, k) => k !== i))} disabled={dis} aria-label={`Remover a opção ${i + 1}`}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Select value={o.kind} onChange={(e) => setOption(i, { kind: e.target.value as ChatbotOptionKind })} disabled={dis} aria-label={`O que a opção ${i + 1} faz`}>
                    {(Object.keys(KIND_LABEL) as ChatbotOptionKind[]).map((k) => (
                      <option key={k} value={k}>
                        {KIND_LABEL[k]}
                      </option>
                    ))}
                  </Select>
                  {o.kind === 'sector' && (
                    <Select value={o.sectorId ?? ''} onChange={(e) => setOption(i, { sectorId: e.target.value || null })} disabled={dis} aria-label={`Setor da opção ${i + 1}`}>
                      <option value="">Escolha o setor…</option>
                      {sectors.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  )}
                </div>
                <Textarea
                  value={o.reply}
                  onChange={(e) => setOption(i, { reply: e.target.value })}
                  rows={2}
                  maxLength={1000}
                  disabled={dis}
                  placeholder={o.kind === 'message' ? 'Mensagem enviada ao cliente (obrigatória)' : 'Mensagem personalizada ao direcionar (vazio: usa a mensagem padrão)'}
                />
                <Toggle checked={o.enabled} onChange={(v) => setOption(i, { enabled: v })} disabled={dis} label={<span className="text-sm">Opção ligada</span>} />
              </li>
            ))}
          </ul>
          <Button variant="secondary" size="sm" onClick={() => setOptions((p) => [...p, emptyOption()])} disabled={dis || options.length >= MAX_OPTIONS}>
            <Plus className="h-4 w-4" /> Adicionar opção
          </Button>
        </div>
      </Card>

      <Card>
        <CardHeader title="Como o cliente vê" description="Prévia da primeira mensagem e do menu, no estilo escolhido." />
        <div className="px-4 pb-4 pt-3 sm:px-5 sm:pb-5">
          {menuStyle === 'poll' ? (
            <div className="max-w-md space-y-2">
              <p className="whitespace-pre-wrap rounded-2xl rounded-tl-sm bg-surface-2 px-3.5 py-2.5 text-sm text-ink">{welcome.replaceAll('{nome}', 'Maria').trim()}</p>
              <div className="space-y-2.5 rounded-2xl rounded-tl-sm bg-surface-2 px-3.5 py-3 text-sm text-ink">
                <div>
                  <p className="font-semibold">{prompt.trim()}</p>
                  <p className="text-xs text-ink-2">Selecione uma opção</p>
                </div>
                {options
                  .filter((o) => o.enabled && o.label.trim())
                  .map((o, i) => (
                    <div key={o.id ?? `p-${i}`} className="flex items-center gap-2.5">
                      <span aria-hidden className="h-4 w-4 shrink-0 rounded-full border-2 border-ink-2" />
                      <span>{o.label.trim()}</span>
                    </div>
                  ))}
              </div>
            </div>
          ) : (
            <pre className="max-w-md whitespace-pre-wrap rounded-2xl rounded-tl-sm bg-surface-2 px-3.5 py-2.5 font-sans text-sm text-ink">
              {previewMenu({ welcomeMessage: welcome, menuPrompt: prompt, options })}
            </pre>
          )}
        </div>
      </Card>

      {isAdmin && (
        <div>
          <Button onClick={save} disabled={pending}>
            <Save className="h-4 w-4" /> Salvar chatbot
          </Button>
        </div>
      )}

      {isAdmin && (
        <Card>
          <CardHeader
            title={
              <>
                <FlaskConical className="h-4 w-4" aria-hidden /> Testar o chatbot
              </>
            }
            description="Teste no seu próprio WhatsApp sem ligar o chatbot para os clientes. Informe o seu número: você recebe uma mensagem de convite e, respondendo qualquer coisa, o chatbot atende só você, por 30 minutos, com a configuração salva. Nenhum setor é avisado. Salve as alterações antes de testar."
          />
          <div className="space-y-3 px-4 pb-4 pt-3 sm:px-5 sm:pb-5">
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[14rem] flex-1">
                <Field label="Seu número de WhatsApp (com DDD)">
                  <Input value={testPhone} onChange={(e) => setTestPhone(e.target.value)} inputMode="tel" placeholder="(11) 99999-0000" disabled={pending} />
                </Field>
              </div>
              <Button variant="secondary" onClick={sendTest} disabled={pending || !testPhone.trim()}>
                <FlaskConical className="h-4 w-4" /> Enviar teste
              </Button>
              <Button variant="ghost" onClick={() => router.refresh()} aria-label="Atualizar a situação dos testes">
                <RefreshCw className="h-4 w-4" />
              </Button>
            </div>
            {tests.length > 0 && (
              <ul className="divide-y divide-line">
                {tests.map((t) => {
                  const live = t.live;
                  const label = t.status === 'pending' ? 'Enviando…' : t.status === 'failed' ? 'Falhou' : live ? 'Em andamento' : 'Encerrado';
                  return (
                    <li key={t.id} className="flex flex-wrap items-center gap-3 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-ink">{t.phone}</p>
                        <p className="text-xs text-ink-2">
                          {timeAgo(t.created_at)}
                          {t.error ? ` · ${t.error}` : ''}
                        </p>
                      </div>
                      <Badge tone={t.status === 'failed' ? 'critical' : live ? 'good' : 'neutral'}>{label}</Badge>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </Card>
      )}

      <Card>
        <CardHeader title="Últimos atendimentos do chatbot" description="Conversas privadas que o chatbot atendeu e para onde foram." />
        <div className="px-4 pb-4 pt-2 sm:px-5 sm:pb-5">
          {sessions.length === 0 ? (
            <EmptyState icon={<Bot />} title="Nada por aqui ainda" description="Quando o chatbot atender alguém, aparece nesta lista." />
          ) : (
            <ul className="divide-y divide-line">
              {sessions.map((s) => (
                <li key={s.chat_id} className="flex flex-wrap items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-ink">{s.private_chats?.name || s.private_chats?.phone || 'Conversa privada'}</p>
                    <p className="truncate text-xs text-ink-2">
                      {s.status === 'handoff' ? `Direcionado${s.sector_name ? ` ao setor ${s.sector_name}` : ' a um atendente'}` : s.option_label ? `Escolheu "${s.option_label}"` : 'No menu'} · {timeAgo(s.updated_at)}
                    </p>
                  </div>
                  <Badge tone={s.status === 'handoff' ? 'good' : 'info'}>{s.status === 'handoff' ? 'Direcionado' : 'No menu'}</Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>
    </div>
  );
}
