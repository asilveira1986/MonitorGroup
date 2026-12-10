import { ArrowLeft, Building2, CheckCheck, Hourglass, Lock, Trash2, UserCheck, Users } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ActionButton } from '@/components/action-button';
import { Card, CardHeader } from '@/components/ui';
import { appSettings } from '@/lib/app-settings';
import { DEFAULT_DEMAND_TYPES, formatDateTime, formatDuration, formatNumber, REMOVED_REASON_LABEL, timeAgo } from '@/lib/format';
import { requireProfile } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import type { Group, Message, OutgoingMessage } from '@/lib/types';
import { markGroupAnswered } from '../../actions';
import { canDoAction } from '@/lib/action-access';
import { LiveMessages, MonitorToggle, ResponsiblesSelect, SectorSelect } from '../group-controls';
import { GroupMembers, type GroupMember } from './members';
import { GroupTitleRow } from './group-stats';
import { PAGE_SIZE } from './constants';
import type { QuickReply } from '@/lib/quick-replies';
import { Avatar } from '@/components/avatar';
import { TagEditor, type CustomerTag } from '@/components/customer-tags';
import { Conversation } from './conversation';
import type { GroupEvent } from '@/lib/group-events';
import { GroupFiles } from './group-files';
import { GroupCopiesSyncButton, HistoryRecoveryButton } from './history-recovery';
import { FollowupBar } from './followup';
import { ChatSearchButton, HandoffButton, HandoffList, type OpenHandoff } from './handoff';
import type { FollowupInfo } from '@/lib/followup-view';
import { handoffByGroup, handoffFollowup, type OpenHandoffRow } from '@/lib/handoff-view';
import { withAdmins } from '@/lib/responsibles';
import { DeleteRemovedGroupButton } from '../removed-groups';

const minutesAgo = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

export default async function GroupPage({ params, searchParams }: PageProps<'/groups/[id]'>) {
  const { id } = await params;
  // aberto pelo Painel de grupos: o "voltar" leva de volta ao painel
  const fromPanel = (await searchParams).de === 'painel';
  const profile = await requireProfile();
  const supabase = await createClient();

  const recentlySent = minutesAgo(5);
  // tudo numa ida só ao banco (cada ida custa uma viagem de rede): o grupo, as mensagens e o que a tela precisa
  const [{ data: group }, { data: msgs }, { data: settings }, { data: stats }, { data: members }, { data: typeInd }, { data: outgoing }, { data: canReplyHere }, { data: canDemandsHere }, { data: canAlertsHere }, { data: sectors }, { data: groupMembers }, { data: quickReplies }, { data: closingCfg }, , { data: canPrivate }, { data: tagRows }, { data: groupEvents }] = await Promise.all([
    supabase.from('groups').select('*, team_members(name)').eq('id', id).maybeSingle(),
    // só as mais recentes; as anteriores são carregadas ao rolar a conversa
    supabase
      .from('messages')
      .select('*')
      .eq('group_id', id)
      .order('sent_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(PAGE_SIZE),
    appSettings(),
    // indicadores calculados no banco
    supabase.rpc('group_stats', { p_group_id: id, p_days: 30 }),
    supabase.from('team_members').select('id, name, active').order('name'),
    supabase.from('my_indicators').select('params').eq('key', 'tipo_demanda').maybeSingle(),
    // respostas do painel que ainda não voltaram pelo WhatsApp
    supabase
      .from('outgoing_messages')
      .select('*')
      .eq('group_id', id)
      .or(`status.neq.sent,sent_at.gt.${recentlySent}`)
      .order('created_at'),
    // permissões do setor do grupo para este usuário (administrador: todas)
    supabase.rpc('has_group_permission', { p_group_id: id, p_permission: 'reply' }),
    supabase.rpc('has_group_permission', { p_group_id: id, p_permission: 'demands' }),
    // tratar alertas: "Marcar como respondida" resolve os alertas de falta de resposta do grupo
    supabase.rpc('has_group_permission', { p_group_id: id, p_permission: 'alerts' }),
    supabase.from('sectors').select('id, name').order('name'),
    // membros do grupo (lista do WhatsApp)
    supabase.rpc('group_members', { p_group_id: id }),
    supabase.from('quick_replies').select('id, shortcut, title, body').order('shortcut'),
    // à parte: sem o script 0043 a coluna não existe e o resto da tela segue normal
    appSettings(),
    // imagem do grupo (guardada pelo worker): depende do grupo, busca logo depois
    Promise.resolve({ data: null }),
    // "Chamar no privado" (0069): administradores e atendentes, com o módulo ligado (0114)
    supabase.rpc('can_use_private_chats'),
    // etiquetas de clientes (0103)
    supabase.from('customer_tags').select('id, name, color').order('name'),
    // entradas e saídas de participantes, como linhas da conversa (0225; sem o script, vem vazio)
    supabase.from('group_events').select('id, type, people, actor, detail, created_at').eq('group_id', id).order('created_at', { ascending: false }).limit(300),
  ]);
  // o que depende do grupo, também junto: a imagem dele e a hora da mensagem da pendência (pode estar além das mensagens carregadas)
  const followupMessageId = (group as { followup_message_id?: string | null } | null)?.followup_message_id ?? null;
  const followupInLoaded = followupMessageId ? (msgs ?? []).find((m) => m.id === followupMessageId)?.sent_at ?? null : null;
  const [{ data: groupPhoto }, { data: followupRow }] = await Promise.all([
    supabase.from('contact_avatars').select('path').eq('jid', group?.jid ?? '').maybeSingle(),
    followupMessageId && !followupInLoaded
      ? supabase.from('messages').select('sent_at').eq('id', followupMessageId).maybeSingle()
      : Promise.resolve({ data: null as { sent_at: string } | null }),
  ]);
  const followupMessageAt: string | null = followupMessageId ? (followupInLoaded ?? followupRow?.sent_at ?? null) : null;
  const categories = (typeInd?.params as { categories?: { name: string }[] } | undefined)?.categories;
  if (!group) notFound();
  const g = group as Group;
  // responsáveis do grupo (inclui quem foi desativado da equipe, marcado como inativo)
  const allTeam = (members ?? []) as { id: string; name: string; active: boolean }[];
  const responsibleIds: string[] = g.responsible_member_ids?.length ? g.responsible_member_ids : g.responsible_member_id ? [g.responsible_member_id] : [];
  // administradores valem como responsáveis de todos os grupos (0162): aparecem ao lado dos escolhidos
  const responsibleNames = withAdmins(
    responsibleIds.map((rid) => allTeam.find((m) => m.id === rid)?.name ?? 'Responsável'),
    settings?.admins_responsible_all === true,
  );
  const teamOptions = allTeam
    .filter((m) => m.active || responsibleIds.includes(m.id))
    .map((m) => ({ id: m.id, name: m.active ? m.name : `${m.name} (inativo)` }));
  // encaminhamentos abertos deste grupo para outros setores (0236)
  const { data: handoffRows } = await supabase
    .from('group_handoffs')
    .select('id, to_sector_id, requested_by_name, note, created_at')
    .eq('group_id', id)
    .eq('status', 'open')
    .order('created_at');
  // encaminhado para outro setor (0236): a faixa mostra "Pendente empresa" para o destino, com o recado
  const handoff = handoffByGroup(((handoffRows ?? []) as (OpenHandoff & { group_id?: string })[]).map((h) => ({ ...h, group_id: id }) as OpenHandoffRow)).get(id) ?? null;
  const followupInfo = (handoff ? { ...g, ...handoffFollowup(handoff, (sectors ?? []).find((x) => x.id === handoff.to_sector_id)?.name ?? 'outro setor') } : g) as unknown as FollowupInfo;
  const tz = settings?.timezone;
  const st = (stats ?? {}) as {
    received?: number;
    sent?: number;
    responses?: number;
    avg_response_seconds?: number | null;
    in_sla?: number;
  };
  const sla = (g.sla_minutes ?? settings?.default_sla_minutes ?? 30) * 60;
  const canReplyRole = settings?.reply_allowed !== 'admin' || profile.role === 'admin';
  const viewer = profile.role === 'viewer';
  // "Marcar como respondida" e "Não está pendente": só administradores, ou quem recebeu a liberação (0233)
  const canMarkAnswered = canDoAction(profile, 'mark_answered');
  const canDismissPending = canDoAction(profile, 'not_pending');
  // a lista de grupos e o monitoramento são só dos administradores
  const isAdminUser = profile.role === 'admin' || profile.platform_admin;
  // cópias deste grupo em outros números conectados (outros setores), para o "Sincronizar setores" (0166)
  const { count: copiesCount } = isAdminUser
    ? await supabase.from('groups').select('id', { count: 'exact', head: true }).eq('jid', g.jid).neq('id', g.id).is('removed_at', null)
    : { count: 0 };
  const replyBlocked = viewer
    ? 'Seu perfil é somente para ver os painéis.'
    : !settings?.reply_enabled
    ? profile.role === 'admin'
      ? 'Responder pelo sistema está desligado. Ative em Configurações › Respostas e mensagens.'
      : null
    : !canReplyRole
      ? 'Só administradores podem responder pelo sistema.'
      : canReplyHere === false
        ? 'Seu setor não tem permissão para responder neste grupo.'
        : g.removed_at
        ? 'O número conectado não participa mais deste grupo.'
        : !g.monitored
          ? 'Ative o monitoramento do grupo para responder por aqui.'
          : null;
  const inSla = st.responses ? ((st.in_sla ?? 0) / st.responses) * 100 : null;

  return (
    // a partir do lg a tela do grupo cabe na janela (sem rolar a página): o cabeçalho ocupa o que precisa e as duas
    // janelas (membros e conversa) dividem o resto, cada uma rolando por dentro. 4rem = o respiro do <main>.
    <div className="flex flex-col lg:h-[calc(100dvh-4rem)] lg:min-h-[40rem]">
      <LiveMessages groupId={g.id} />
      <Link
        href={!isAdminUser || viewer || fromPanel ? '/panel' : g.removed_at ? '/groups?filter=removed' : '/groups'}
        className="mb-2 inline-flex items-center gap-1 text-sm text-ink-2 hover:text-ink"
      >
        <ArrowLeft className="h-4 w-4" /> {!isAdminUser || viewer || fromPanel ? 'Painel de grupos' : 'Grupos'}
      </Link>

      <div className="mb-3 flex flex-col gap-3">
        <GroupTitleRow
          stats={[
            { label: 'Msgs clientes (30d)', title: 'Mensagens de clientes (30 dias)', value: formatNumber(st.received) },
            { label: 'Msgs equipe (30d)', title: 'Mensagens da equipe (30 dias)', value: formatNumber(st.sent) },
            { label: 'Resposta média', title: 'Tempo médio de resposta', value: formatDuration(st.avg_response_seconds) },
            { label: 'Dentro do SLA', value: inSla == null ? '—' : `${inSla.toFixed(0)}%` },
          ]}
        >
        <div className="flex min-w-0 items-center gap-3 sm:gap-4">
          <Avatar
            jid={g.jid}
            hasPhoto={Boolean((groupPhoto as { path?: string | null } | null)?.path)}
            name={g.name}
            fallback={g.name.slice(0, 2).toUpperCase()}
            className="h-10 w-10 rounded-xl bg-brand-soft text-sm text-brand-text sm:h-11 sm:w-11 sm:text-base"
          />
          <div>
            <h1 className="text-[16px] font-semibold leading-tight tracking-tight break-words">{g.name}</h1>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-ink-2">
              <Users className="h-3.5 w-3.5" />{' '}
              <a href="#membros" className="underline-offset-2 hover:text-ink hover:underline" title="Ver os membros do grupo">
                {g.participants_count} participantes
              </a>{' '}
              · última atividade {timeAgo(g.last_message_at)}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {profile.role !== 'admin' && (
                <p className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-xs text-ink-2">
                  <Building2 className="h-3.5 w-3.5" /> Setor: {sectors?.find((s) => s.id === g.sector_id)?.name ?? '—'}
                </p>
              )}
              <p
                className={
                  responsibleNames.length
                    ? 'inline-flex items-center gap-1 rounded-full bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand-text'
                    : 'inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-xs text-muted'
                }
              >
                <UserCheck className="h-3.5 w-3.5" /> {responsibleNames.length > 1 ? 'Responsáveis' : 'Responsável'}:{' '}
                {responsibleNames.length ? responsibleNames.join(', ') : 'não definido'}
              </p>
              <TagEditor
                kind="group"
                targetId={g.id}
                value={g.tags ?? []}
                all={(tagRows ?? []) as CustomerTag[]}
                canEdit={!viewer && !g.removed_at}
              />
            </div>
            </div>
          </div>
        </div>
        </GroupTitleRow>
        {/* perfil "somente ver painéis": sem os controles do grupo */}
        {!g.removed_at && !viewer && (
          <div className="grid gap-3 rounded-2xl border border-line bg-surface px-3 py-2.5 sm:grid-cols-2 xl:grid-cols-[auto_minmax(8rem,1fr)_minmax(10rem,1.4fr)_auto] xl:items-end lg:gap-4">
            <div>
              <p className="mb-0.5 text-[9px] font-medium text-ink-2">Monitoramento</p>
              <div className="flex h-9 items-center [&_span.text-sm]:text-[12px]">
                {isAdminUser ? (
                  <MonitorToggle groupId={g.id} monitored={g.monitored} label="Monitorar este grupo" />
                ) : (
                  <span className="text-[12px] text-ink-2" title="Só administradores ligam ou desligam o monitoramento">
                    {g.monitored ? 'Monitorado' : 'Não monitorado'}
                  </span>
                )}
              </div>
            </div>
            <div>
              <p className="mb-0.5 flex items-center gap-1 text-[9px] font-medium text-ink-2">
                <Building2 className="h-3.5 w-3.5" /> Setor
              </p>
              {profile.role === 'admin' ? (
                <SectorSelect groupId={g.id} sectorId={g.sector_id ?? null} sectors={sectors ?? []} />
              ) : (
                <div className="flex h-9 items-center rounded-xl border border-line bg-surface-2 px-3 text-[12px] text-ink-2" title="Só administradores alteram o setor">
                  {(sectors ?? []).find((x) => x.id === g.sector_id)?.name ?? (g.sector_id ? 'Outro setor' : 'Sem setor')}
                </div>
              )}
            </div>
            <div>
              <p className="mb-0.5 flex items-center gap-1 text-[9px] font-medium text-ink-2">
                <UserCheck className="h-3.5 w-3.5" /> Responsáveis pelo grupo (da equipe)
              </p>
              {profile.role !== 'admin' ? (
                <div className="flex h-9 items-center truncate rounded-xl border border-line bg-surface-2 px-3 text-[12px] text-ink-2" title="Só administradores alteram os responsáveis">
                  {responsibleNames.length ? responsibleNames.join(', ') : 'Sem responsável'}
                </div>
              ) : (
                <>
                <ResponsiblesSelect groupId={g.id} memberIds={responsibleIds} members={teamOptions} />
                {teamOptions.length === 0 && (
                  <p className="mt-1 text-[9px] text-muted">
                    Cadastre as pessoas em{' '}
                    <Link href="/settings/people" className="underline">
                      Configurações › Pessoas
                    </Link>
                    .
                  </p>
                )}
                </>
              )}
            </div>
            {g.pending_since && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border border-warning/50 bg-warning/5 px-3 py-1.5 sm:col-span-2 xl:col-span-1 xl:flex-nowrap">
                <p className="flex items-center gap-2 whitespace-nowrap text-[12px]">
                  <Hourglass className="h-4 w-4 shrink-0 text-warning-ink" />
                  <span>
                    <strong>Sem resposta</strong> {timeAgo(g.pending_since)}
                  </span>
                </p>
                {/* só quem pode alterar dados e tratar alertas do setor do grupo (o banco recusa os demais) */}
                {canAlertsHere !== false && canMarkAnswered && (
                  <ActionButton action={markGroupAnswered.bind(null, g.id)} success="Marcada como respondida">
                    <CheckCheck className="h-3.5 w-3.5" /> Marcar como respondida
                  </ActionButton>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {g.removed_at && (
        <Card className="mb-3 flex flex-col gap-2 border-critical/40 bg-critical/5 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-start gap-2 text-sm">
            <Trash2 className="mt-0.5 h-4 w-4 shrink-0 text-critical-ink" />
            <span>
              <strong>Grupo excluído do WhatsApp</strong> em {formatDateTime(g.removed_at, tz)}.{' '}
              {REMOVED_REASON_LABEL[g.removed_reason ?? ''] ?? ''}. O histórico abaixo fica disponível para consulta.
            </span>
          </p>
          {profile.role === 'admin' && <DeleteRemovedGroupButton groupId={g.id} name={g.name} />}
        </Card>
      )}

      {!g.pending_since && g.closed_at && (
        <Card className="mb-3 flex items-center gap-2 border-good/40 bg-good/5 px-3 py-2 text-sm">
          <Lock className="h-4 w-4 shrink-0 text-good-ink" />
          <span>
            <strong>Conversa encerrada</strong> {timeAgo(g.closed_at)} pela mensagem de fechamento. A próxima mensagem do
            cliente que pedir resposta inicia uma nova conversa (agradecimentos e mensagens configuradas para ignorar não
            reabrem).
          </span>
        </Card>
      )}

      {/* o aviso fica nos controles do grupo; aqui só para quem não vê os controles (grupo excluído ou perfil só leitura) */}
      {g.pending_since && (g.removed_at || viewer) && (
        <Card className="mb-3 flex flex-col gap-2 border-warning/50 bg-warning/5 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-center gap-2 text-sm">
            <Hourglass className="h-4 w-4 text-warning-ink" />
            <span>
              <strong>Sem resposta</strong> {timeAgo(g.pending_since)}
            </span>
          </p>
          {/* só quem pode alterar dados e tratar alertas do setor do grupo (o banco recusa os demais) */}
          {!viewer && canAlertsHere !== false && canMarkAnswered && (
            <ActionButton action={markGroupAnswered.bind(null, g.id)} success="Marcada como respondida">
              <CheckCheck className="h-3.5 w-3.5" /> Marcar como respondida
            </ActionButton>
          )}
        </Card>
      )}

      {/* coluna da esquerda com largura fixa: os nomes e números dos membros cabem inteiros. A partir do lg as duas
          janelas têm a mesma altura (o que sobra da tela) e rolam por dentro. */}
      <div className="grid gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-[20rem_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
        {/* no celular a conversa vem primeiro; os membros (recolhidos) e os arquivos ficam depois */}
        <div className="order-2 flex flex-col gap-4 lg:order-1 lg:h-full lg:min-h-0">
          <div id="membros" className="scroll-mt-20 lg:min-h-0 lg:flex-1">
            <GroupMembers members={(groupMembers ?? []) as GroupMember[]} total={g.participants_count} canPrivate={Boolean(canPrivate)} responsibleIds={responsibleIds} />
          </div>
          {/* arquivos do grupo: fechado é só uma linha embaixo dos membros; aberto, ocupa até metade da coluna e rola */}
          <div className="lg:flex lg:max-h-[55%] lg:min-h-0 lg:shrink-0 lg:flex-col">
            <GroupFiles groupId={g.id} timeZone={tz} />
          </div>
        </div>

        <Card dropZone className="order-1 min-w-0 lg:order-2 lg:flex lg:h-full lg:min-h-0 lg:flex-col">
          <CardHeader
            title="Conversa"
            // recuperar mensagens que não foram guardadas (0161, experimental): só administradores
            // e sincronizar com as cópias do grupo em outros números (0166): os dois só para administradores
            action={
              <div className="flex flex-wrap items-center justify-end gap-1">
                <ChatSearchButton />
                {!g.removed_at && !viewer && <HandoffButton groupId={g.id} sectors={(sectors ?? []) as { id: string; name: string }[]} groupSectorId={g.sector_id ?? null} />}
                {!g.removed_at && isAdminUser && <GroupCopiesSyncButton groupId={g.id} copies={copiesCount ?? 0} />}
                {/* recuperar mensagens antigas (experimental): só o administrador geral da plataforma */}
                {!g.removed_at && isAdminUser && profile.platform_admin && <HistoryRecoveryButton groupId={g.id} timeZone={tz} />}
              </div>
            }
          />
          {/* pendência da conversa por regras (0167): pendente empresa / pendente cliente */}
          <div className="mt-3 empty:hidden">
            <FollowupBar groupId={g.id} info={followupInfo} canEdit={!viewer && !handoff} canDismiss={canDismissPending && !handoff} timeZone={tz} messageAt={handoff ? handoff.created_at : followupMessageAt} />
          </div>
          <HandoffList sectors={(sectors ?? []) as { id: string; name: string }[]} handoffs={(handoffRows ?? []) as OpenHandoff[]} timeZone={tz} />
          <Conversation
            groupId={g.id}
            participantsCount={g.participants_count}
            canPrivate={Boolean(canPrivate)}
            contacts={(groupMembers ?? []) as { jid: string; lid?: string | null; phone: string | null; name: string | null; is_me?: boolean }[]}
            initial={(msgs ?? []) as Message[]}
            events={(groupEvents ?? []) as GroupEvent[]}
            timeZone={tz}
            slaSeconds={sla}
            pendingSince={g.pending_since}
            outgoing={(outgoing ?? []) as OutgoingMessage[]}
            reply={{
              enabled: Boolean(settings?.reply_enabled) && !replyBlocked,
              disabledReason: replyBlocked,
              signName: settings?.reply_sign_name ?? true,
              userName: profile.full_name || profile.email.split('@')[0],
              quickReplies: (quickReplies ?? []) as QuickReply[],
              groupName: g.name,
              closingShortcut: (closingCfg as { closing_shortcut?: string } | null)?.closing_shortcut ?? 'fechamento',
              canDeleteStickers: isAdminUser,
            }}
            demands={{
              manualEnabled: !viewer && (settings?.demand_manual_enabled ?? true) && canDemandsHere !== false,
              groupName: g.name,
              members: allTeam.filter((m) => m.active).map((m) => ({ id: m.id, name: m.name })),
              types: categories?.length ? categories.map((c) => c.name).filter(Boolean) : DEFAULT_DEMAND_TYPES,
            }}
          />
        </Card>
      </div>
    </div>
  );
}
