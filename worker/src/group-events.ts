/**
 * Entradas e saídas de participantes (0225): monta o evento que a conversa do painel mostra
 * ("João adicionou Maria", "Pedro saiu do grupo"). Sem acesso ao banco nem ao WhatsApp: recebe
 * o que o Baileys entregou e o que já se sabe dos membros do grupo.
 */
import { phoneFromJid } from './text.js';

export type ParticipantLike = string | { id?: string | null; lid?: string | null; phoneNumber?: string | null; name?: string | null; notify?: string | null };
export type KnownMember = { jid: string; lid: string | null; phone: string | null; name: string | null };
export type EventPerson = { jid: string | null; phone: string | null; name: string | null };
export type GroupEventDraft = {
  type: 'added' | 'joined' | 'removed' | 'left';
  people: EventPerson[];
  actor: (EventPerson & { is_me: boolean }) | null;
};

const idsOf = (p: ParticipantLike | null | undefined): string[] =>
  !p ? [] : typeof p === 'string' ? [p] : ([p.id, p.lid, p.phoneNumber].filter(Boolean) as string[]);

const bare = (jid: string) => jid.split(':')[0].split('@')[0];

/** A pessoa, com o nome que o evento trouxe ou que o grupo já conhecia. */
function personOf(p: ParticipantLike, known: KnownMember[]): EventPerson {
  const ids = idsOf(p).map(bare);
  const match = known.find((k) => [k.jid, k.lid, k.phone].filter(Boolean).some((x) => ids.includes(bare(x as string))));
  const own = typeof p === 'string' ? null : p;
  const first = typeof p === 'string' ? p : (own?.id ?? own?.lid ?? null);
  return {
    jid: first ?? match?.jid ?? null,
    phone: phoneFromJid(typeof p === 'string' ? p : own?.phoneNumber) ?? phoneFromJid(first) ?? match?.phone ?? null,
    name: own?.name || own?.notify || match?.name || null,
  };
}

/**
 * "add" vira "added" (alguém adicionou) ou "joined" (a própria pessoa entrou, por link ou convite);
 * "remove" vira "removed" (alguém removeu) ou "left" (a própria pessoa saiu). Outras ações não geram linha.
 */
export function buildParticipantEvent(input: {
  action: string;
  participants: ParticipantLike[];
  author?: string | null;
  authorPn?: string | null;
  known?: KnownMember[];
  isMe?: (who: string | null | undefined) => boolean;
}): GroupEventDraft | null {
  if ((input.action !== 'add' && input.action !== 'remove') || !input.participants.length) return null;
  const known = input.known ?? [];
  const people = input.participants.map((p) => personOf(p, known));
  const authorIds = [input.author, input.authorPn].filter(Boolean).map((x) => bare(x as string));
  const self = authorIds.length > 0 && input.participants.every((p) => idsOf(p).some((x) => authorIds.includes(bare(x))));
  const type = input.action === 'add' ? (self ? 'joined' : 'added') : self ? 'left' : 'removed';
  const actor =
    input.author && !self
      ? { ...personOf(input.authorPn ? { id: input.author, phoneNumber: input.authorPn } : input.author, known), is_me: Boolean(input.isMe?.(input.author)) }
      : null;
  return { type, people, actor };
}
