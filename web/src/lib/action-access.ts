/**
 * Permissão para ações que tiram a conversa da fila de pendências. Por padrão só administradores as fazem; o administrador libera
 * para outra pessoa em Configurações › Pessoas, e o que foi liberado fica em `profiles.action_access` ({ "mark_answered": true }).
 * O banco confere de novo (função has_action_access, 0233). Sem dependências, para as telas, as ações e os testes.
 */
export type ActionKey = 'mark_answered' | 'not_pending';

export const ACTIONS: { key: ActionKey; label: string; description: string }[] = [
  { key: 'mark_answered', label: 'Marcar como respondida', description: 'Tira o grupo da fila "Aguardando resposta" e resolve o alerta de falta de resposta.' },
  { key: 'not_pending', label: 'Não está pendente', description: 'Corrige a pendência apontada pelo sistema (regra ou IA): a conversa deixa de ser pendente.' },
];

type Who = { role?: string | null; platform_admin?: boolean | null; action_access?: Record<string, boolean> | null } | null | undefined;

export function canDoAction(who: Who, key: ActionKey): boolean {
  if (!who) return false;
  if (who.role === 'admin' || who.platform_admin) return true;
  return who.action_access?.[key] === true;
}

/** Só o que foi liberado: false e chaves desconhecidas ficam de fora (nulo = ninguém liberado). */
export function actionAccessOverrides(wanted: Record<string, unknown>): Record<string, boolean> | null {
  const out: Record<string, boolean> = {};
  for (const a of ACTIONS) if (wanted[a.key] === true) out[a.key] = true;
  return Object.keys(out).length ? out : null;
}
