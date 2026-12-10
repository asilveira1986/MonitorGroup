/** Entradas e saídas de participantes do grupo (0225), como linhas da conversa do painel. */
export type GroupEventPerson = { jid: string | null; phone: string | null; name: string | null };
export type GroupEvent = {
  id: string;
  type: 'added' | 'joined' | 'removed' | 'left' | 'handoff';
  people: GroupEventPerson[];
  actor: (GroupEventPerson & { is_me?: boolean }) | null;
  /** só no 'handoff' (0237): setor de destino e o recado */
  detail?: { to_sector?: string; note?: string } | null;
  created_at: string;
};

const digits = (v: string) => v.replace(/\D/g, '');
function phoneLabel(v: string | null): string | null {
  if (!v) return null;
  const d = digits(v);
  if (/^55\d{10,11}$/.test(d)) {
    const n = d.slice(2);
    const ddd = n.slice(0, 2);
    const rest = n.slice(2);
    return `+55 ${ddd} ${rest.slice(0, rest.length - 4)}-${rest.slice(-4)}`;
  }
  return d ? `+${d}` : null;
}
const nameOf = (p: GroupEventPerson) => p.name || phoneLabel(p.phone) || 'um participante';
const listOf = (ps: GroupEventPerson[]) => {
  const n = ps.map(nameOf);
  return n.length <= 1 ? (n[0] ?? 'alguém') : `${n.slice(0, -1).join(', ')} e ${n[n.length - 1]}`;
};

/** Texto da linha: "João adicionou Maria", "Maria entrou no grupo", "Você removeu Pedro", "Pedro saiu do grupo". */
export function describeGroupEvent(e: GroupEvent): string {
  const who = listOf(e.people);
  const actor = e.actor ? (e.actor.is_me ? 'Você' : nameOf(e.actor)) : null;
  switch (e.type) {
    case 'handoff':
      return `${actor ?? 'Alguém'} encaminhou a conversa para ${e.detail?.to_sector ?? 'outro setor'}${e.detail?.note ? `: “${e.detail.note}”` : ''}`;
    case 'joined':
      return `${who} entrou no grupo`;
    case 'left':
      return `${who} saiu do grupo`;
    case 'removed':
      return actor ? `${actor} removeu ${who}` : `${who} ${e.people.length > 1 ? 'foram removidos' : 'foi removido'} do grupo`;
    default:
      return actor ? `${actor} adicionou ${who}` : `${who} ${e.people.length > 1 ? 'foram adicionados' : 'foi adicionado'} ao grupo`;
  }
}

/** Eventos por posição na conversa: antes da mensagem i (cronológica) ou, no fim, depois da última. */
export function bucketEvents(
  events: GroupEvent[],
  sentAts: string[],
  includeBeforeFirst: boolean,
): Map<number, GroupEvent[]> {
  const out = new Map<number, GroupEvent[]>();
  const sorted = [...events].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
  for (const e of sorted) {
    let i = sentAts.findIndex((s) => s > e.created_at);
    if (i === -1) i = sentAts.length;
    if (i === 0 && sentAts.length > 0 && !includeBeforeFirst) continue;
    out.set(i, [...(out.get(i) ?? []), e]);
  }
  return out;
}
