/** Relatório de conversas privadas em aberto sem interação (0230). */
export type IdleChat = {
  id: string;
  name: string | null;
  phone: string | null;
  jid: string;
  instance_id: string;
  assigned_to: string | null;
  last_at: string;
  last_from_me: boolean | null;
  last_preview: string | null;
  tags: string[] | null;
  created_at: string;
};

export const IDLE_PRESETS = [3, 7, 15, 30, 60, 90];

/** Dias de parada vindos da URL: inteiro de 1 a 365; fora disso, 7. */
export function parseIdleDays(v: unknown): number {
  const n = typeof v === 'string' && /^\d{1,3}$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 365 ? n : 7;
}

/** Dias inteiros desde a última mensagem. */
export function idleDays(lastAt: string, now: Date = new Date()): number {
  return Math.max(0, Math.floor((now.getTime() - new Date(lastAt).getTime()) / 86_400_000));
}

export type LastSpeaker = 'all' | 'client' | 'team';
export const parseSpeaker = (v: unknown): LastSpeaker => (v === 'client' || v === 'team' ? v : 'all');

/** "Cliente" = o cliente falou por último (a equipe deve resposta); "Equipe" = a equipe falou por último. */
export function lastSpeakerLabel(c: Pick<IdleChat, 'last_from_me'>): string {
  return c.last_from_me === true ? 'Equipe' : c.last_from_me === false ? 'Cliente' : 'Sem mensagens';
}

export function filterIdle(rows: IdleChat[], opts: { speaker: LastSpeaker; assignee: string }): IdleChat[] {
  return rows.filter((c) => {
    if (opts.speaker === 'client' && c.last_from_me !== false) return false;
    if (opts.speaker === 'team' && c.last_from_me !== true) return false;
    if (opts.assignee === 'none') return c.assigned_to === null;
    if (opts.assignee && opts.assignee !== 'all') return c.assigned_to === opts.assignee;
    return true;
  });
}

const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
export function idleCsv(rows: { cliente: string; telefone: string; responsavel: string; numero: string; ultima: string; dias: number; falou: string; previa: string }[]): string {
  const head = ['Cliente', 'Telefone', 'Responsável', 'Número', 'Última mensagem', 'Dias sem interação', 'Falou por último', 'Prévia'];
  const lines = [head.map(csvCell).join(';'), ...rows.map((r) => [r.cliente, r.telefone, r.responsavel, r.numero, r.ultima, r.dias, r.falou, r.previa].map(csvCell).join(';'))];
  return `﻿${lines.join('\r\n')}`;
}
