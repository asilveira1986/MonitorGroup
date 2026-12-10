/**
 * Encaminhamento para outro setor (0236) como pendência: enquanto estiver aberto, o grupo fica "Pendente empresa" para o
 * setor de destino (Painel de grupos e faixa da conversa), com o recado de quem encaminhou. Só apresentação: a pendência
 * real do grupo (worker) não muda e volta a valer quando o encaminhamento fecha.
 */
import type { FollowupInfo } from './followup-view';

export type OpenHandoffRow = {
  group_id: string;
  to_sector_id: string;
  requested_by_name: string | null;
  note: string;
  created_at: string;
};

/** O encaminhamento mais antigo ainda aberto de cada grupo (o primeiro a pedir). */
export function handoffByGroup(rows: OpenHandoffRow[]): Map<string, OpenHandoffRow> {
  const map = new Map<string, OpenHandoffRow>();
  for (const r of [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    if (!map.has(r.group_id)) map.set(r.group_id, r);
  }
  return map;
}

/** Os campos de pendência que o encaminhamento aberto coloca por cima da pendência do grupo. */
export function handoffFollowup(h: OpenHandoffRow, sectorName: string): FollowupInfo {
  return {
    followup_status: 'company',
    followup_kind: 'handoff',
    followup_reason: `Encaminhado para ${sectorName}`,
    followup_excerpt: h.note.length > 200 ? `${h.note.slice(0, 200)}…` : h.note,
    followup_actor: h.requested_by_name,
    followup_since: h.created_at,
    followup_due_at: null,
    followup_trigger: null,
    followup_why: `Encaminhado por ${h.requested_by_name ?? 'alguém'} para o setor ${sectorName}`,
  };
}
