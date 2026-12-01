import { Lock, MessageCircle } from 'lucide-react';
import type { Metadata } from 'next';
import { Card, EmptyState, PageHeader } from '@/components/ui';
import { PrivateRecoveryAllButton } from '../groups/history-recovery-all';
import { appSettings } from '@/lib/app-settings';
import { requireMenu } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { PrivateInbox, type PrivateChat } from './inbox';
import type { ChatAgent } from './owner-control';
import type { CustomerTag } from '@/components/customer-tags';

export const metadata: Metadata = { title: 'Monitor Group · Conversas privadas' };

/**
 * Conversas privadas (1 a 1) do WhatsApp conectado: receber, responder e iniciar conversas com um
 * contato salvo ou um número novo. Administradores e atendentes: cada um vê as suas conversas e as sem
 * responsável; administradores veem todas (0114).
 */
export default async function PrivatePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const profile = await requireMenu('/private');
  const supabase = await createClient();
  const [{ data: allowed }, { data: openChats }, { data: mineChats }, { data: settings }, { data: instance }, { data: tagRows }] = await Promise.all([
    supabase.rpc('can_use_private_chats'),
    // em aberto: as 300 mais recentes. As finalizadas NÃO vêm daqui: o navegador as busca direto no banco ao abrir a aba
    // "Finalizado" (esta página é refeita a cada minuto; carregar mil finalizadas toda vez encarecia a hospedagem)
    // conversas novas, ainda sem mensagem, vêm primeiro (antes ficavam no fim e fora das 300)
    supabase.from('private_chats').select('*').is('closed_at', null).order('last_message_at', { ascending: false, nullsFirst: true }).limit(300),
    // as que estão com o próprio usuário vêm sempre (uma conversa antiga transferida para ele ficaria fora das 300 mais recentes)
    supabase.from('private_chats').select('*').eq('assigned_to', profile.id).is('closed_at', null).limit(500),
    appSettings(),
    supabase.from('whatsapp_instances').select('status').eq('status', 'connected').limit(1).maybeSingle(),
    // etiquetas de clientes (0103)
    supabase.from('customer_tags').select('id, name, color').order('name'),
  ]);
  // as 300 mais recentes e as do próprio usuário (sem repetir)
  const chats = [...(openChats ?? []), ...(mineChats ?? []).filter((m) => !(openChats ?? []).some((o) => o.id === m.id))];
  // foto de cada conversa (guardada pelo worker): pelo identificador da conversa ou, sem foto nele, pelo número
  const chatRows = (chats ?? []) as PrivateChat[];
  const phoneJid = (c: PrivateChat) => (c.phone ? `${c.phone}@s.whatsapp.net` : null);
  const photoJids = [...new Set(chatRows.flatMap((c) => [c.jid, phoneJid(c)]).filter((j): j is string => Boolean(j)))];
  const { data: avatarRows } = photoJids.length
    ? await supabase.from('contact_avatars').select('jid').in('jid', photoJids).not('path', 'is', null)
    : { data: [] };
  const withPhoto = new Set(((avatarRows ?? []) as { jid: string }[]).map((a) => a.jid));
  const photos: Record<string, string> = {};
  for (const c of chatRows) {
    const jid = [c.jid, phoneJid(c)].find((j) => j && withPhoto.has(j));
    if (jid) photos[c.id] = jid;
  }
  // responsável pelas conversas (0114): administradores veem todas; a lista de quem pode receber
  const [{ data: seesAll }, { data: seesTeam, error: seesTeamError }, { data: agents }, { data: instRows }, { data: sectorRows }] = await Promise.all([
    supabase.rpc('private_sees_all'),
    // vê as conversas de todos: administradores e quem é do setor padrão (0129)
    supabase.rpc('private_sees_team'),
    supabase.rpc('private_chat_agents'),
    // setor de cada número (0121): filtro por setor
    supabase.from('whatsapp_instances').select('*'),
    supabase.from('sectors').select('id, name').order('name'),
  ]);
  const byInstance: Record<string, string | null> = Object.fromEntries(
    ((instRows ?? []) as { id: string; sector_id?: string | null }[]).map((i) => [i.id, i.sector_id ?? null]),
  );
  const usedSectors = new Set(Object.values(byInstance).filter(Boolean));
  const sectorFilter = usedSectors.size
    ? { options: ((sectorRows ?? []) as { id: string; name: string }[]).filter((s) => usedSectors.has(s.id)), byInstance }
    : undefined;
  const sp = await searchParams;
  // recuperar mensagens de todas as conversas (0191, experimental): só o administrador geral da plataforma
  const { count: openChatCount } = profile.platform_admin
    ? await supabase.from('private_chats').select('id', { count: 'exact', head: true }).is('closed_at', null)
    : { count: 0 };

  return (
    <div data-wide>
      <PageHeader
        title="Conversas privadas"
        description="Mensagens no privado do WhatsApp conectado: responda, veja os contatos e inicie conversas. Não entram nos indicadores dos grupos."
      />
      {allowed && profile.platform_admin && (
        <div className="-mt-2 mb-3 flex justify-end">
          <PrivateRecoveryAllButton openChats={openChatCount ?? 0} />
        </div>
      )}
      {!allowed ? (
        <Card>
          <EmptyState
            icon={<Lock />}
            title="Desligado nesta empresa"
            description="As conversas privadas não estão liberadas para esta empresa. Quem administra a plataforma liga em Empresas › Conversas privadas."
          />
        </Card>
      ) : (
        <>
          {!instance && (
            <p className="mb-3 flex items-center gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning-ink">
              <MessageCircle className="h-4 w-4" /> O WhatsApp desta empresa está desconectado: as mensagens novas chegam quando ele reconectar.
            </p>
          )}
          <PrivateInbox
            initialChats={(chats ?? []) as PrivateChat[]}
            selectedId={typeof sp.c === 'string' ? sp.c : null}
            timeZone={settings?.timezone ?? 'America/Sao_Paulo'}
            tags={(tagRows ?? []) as CustomerTag[]}
            viewer={{
              me: profile.id,
              companyId: profile.company_id,
              seesAll: Boolean(seesAll),
              seesTeam: Boolean(seesTeamError ? seesAll : seesTeam),
              agents: (agents ?? []) as ChatAgent[],
              platformAdmin: Boolean(profile.platform_admin),
            }}
            sectors={sectorFilter}
            photos={photos}
          />
        </>
      )}
    </div>
  );
}
