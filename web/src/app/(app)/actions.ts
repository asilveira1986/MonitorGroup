'use server';

import { revalidatePath } from 'next/cache';
import { canDoAction } from '@/lib/action-access';
import { requireAdmin, requireProfile } from '@/lib/auth';
import type { DetailsData } from '@/lib/indicators';
import { dbResult as fail, type ActionResult as Result } from '@/lib/action-result';
import { recalcCompanyGroups } from '@/lib/recalc-groups';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import type { OutgoingMessage } from '@/lib/types';


export async function markGroupAnswered(groupId: string): Promise<Result> {
  const me = await requireProfile();
  if (!canDoAction(me, 'mark_answered')) return { ok: false, error: 'Você não tem permissão para marcar como respondida. Peça a um administrador.' };
  const supabase = await createClient();
  const { error } = await supabase.rpc('mark_group_answered', { p_group_id: groupId });
  revalidatePath('/', 'layout');
  return fail(error);
}

export async function setGroupMonitored(groupId: string, monitored: boolean): Promise<Result> {
  // ligar ou desligar o monitoramento é só do administrador (o banco também confere, 0156)
  await requireAdmin();
  const supabase = await createClient();
  const { error } = await supabase.from('groups').update({ monitored }).eq('id', groupId);
  revalidatePath('/', 'layout');
  return fail(error);
}

/** SLA (tempo de resposta) do grupo: só do administrador (tela Grupos; o banco também confere, 0173). Vazio = o padrão da empresa. */
export async function setGroupSla(groupId: string, slaMinutes: number | null): Promise<Result> {
  await requireAdmin();
  if (slaMinutes !== null && (!Number.isFinite(slaMinutes) || slaMinutes < 0 || slaMinutes > 10080)) return { ok: false, error: 'Informe o SLA em minutos (até 10080, que são 7 dias).' };
  const supabase = await createClient();
  const { error } = await supabase
    .from('groups')
    .update({ sla_minutes: slaMinutes && slaMinutes > 0 ? slaMinutes : null })
    .eq('id', groupId);
  revalidatePath(`/groups/${groupId}`);
  revalidatePath('/groups');
  revalidatePath('/panel');
  return fail(error);
}

/** Mensagem sem remetente: marca à mão como de um atendente (ou do cliente, com null) e refaz o grupo (0078). */
export async function setMessageSender(messageId: string, teamMemberId: string | null): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('set_message_sender', { p_message_id: messageId, p_team_member_id: teamMemberId });
  revalidatePath('/', 'layout');
  return fail(error);
}

export async function markSenderAsTeam(senderJid: string, name: string, phone: string | null): Promise<Result> {
  const profile = await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('mark_sender_as_team', {
    p_sender_jid: senderJid,
    p_name: name,
    p_phone: phone ?? '',
  });
  // os grupos em que a pessoa já tinha respondido saem de "aguardando"
  if (!error) await recalcCompanyGroups(profile.company_id);
  revalidatePath('/', 'layout');
  return fail(error);
}

export async function updateAlertStatus(alertId: string, status: 'acknowledged' | 'resolved'): Promise<Result> {
  const profile = await requireProfile();
  const supabase = await createClient();
  const now = new Date().toISOString();
  const { error } = await supabase
    .from('alerts')
    .update(
      status === 'acknowledged'
        ? { status, acknowledged_by: profile.id, acknowledged_at: now }
        : { status, resolved_at: now, acknowledged_by: profile.id, acknowledged_at: now },
    )
    .eq('id', alertId);
  revalidatePath('/', 'layout');
  return fail(error);
}

export async function resolveAllAlerts(): Promise<Result> {
  const profile = await requireProfile();
  const supabase = await createClient();
  const now = new Date().toISOString();
  let query = supabase
    .from('alerts')
    .update({ status: 'resolved', resolved_at: now, acknowledged_by: profile.id, acknowledged_at: now })
    .neq('status', 'resolved');
  // fora do administrador, só os alertas que o setor pode tratar (e os sem grupo)
  if (profile.role !== 'admin') {
    const { data } = await supabase.rpc('my_permissions');
    const ids = ((data as { alert_groups?: string[] } | null)?.alert_groups ?? []).join(',');
    query = ids ? query.or(`group_id.is.null,group_id.in.(${ids})`) : query.is('group_id', null);
  }
  const { error } = await query;
  revalidatePath('/', 'layout');
  return fail(error);
}

/** Exclusão definitiva de grupos que já saíram do WhatsApp (somente admin). */
export async function deleteRemovedGroups(groupIds: string[]): Promise<Result> {
  await requireAdmin();
  if (!groupIds.length) return { ok: false, error: 'Nenhum grupo selecionado.' };
  const supabase = await createClient();
  const { error } = await supabase.rpc('delete_removed_groups', { p_group_ids: groupIds });
  revalidatePath('/', 'layout');
  return fail(error);
}

/** Muda o setor do grupo (somente admin; o banco também confere). */
export async function setGroupSector(groupId: string, sectorId: string | null): Promise<Result> {
  await requireAdmin();
  const supabase = await createClient();
  const { error } = await supabase.from('groups').update({ sector_id: sectorId }).eq('id', groupId);
  revalidatePath('/', 'layout');
  return fail(error);
}

/** Meus alertas: liga/desliga os avisos (tela, voz e som) só para o usuário logado. */
export async function setMyAlertsOff(off: boolean): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('set_my_alerts_off', { p_off: off });
  revalidatePath('/', 'layout');
  return fail(error);
}

/** Editar (novo texto) ou apagar (para todos ou para mim) uma mensagem do número conectado: o worker faz no WhatsApp. */
export async function requestMessageAction(messageId: string, action: 'edit' | 'delete' | 'delete_me', body?: string): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('request_message_action', { p_message_id: messageId, p_action: action, p_body: body ?? null });
  return fail(error);
}

/** Responsáveis pelo grupo (somente admin): pessoas da equipe, ou nenhuma. */
export async function setGroupResponsibles(groupId: string, memberIds: string[]): Promise<Result> {
  await requireAdmin();
  const supabase = await createClient();
  const { error } = await supabase.from('groups').update({ responsible_member_ids: memberIds }).eq('id', groupId);
  revalidatePath('/', 'layout');
  return fail(error);
}

/** Dá baixa num arquivo recebido (ou em todos os arquivos sem visualização do grupo). */
export async function markMediaSeen(target: { messageId?: string; groupId?: string }): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('mark_media_seen', {
    p_message_id: target.messageId ?? null,
    p_group_id: target.groupId ?? null,
  });
  revalidatePath('/', 'layout');
  return fail(error);
}

/** Lista do que compõe o número de um indicador (respeita os mesmos filtros do dashboard). */
export async function getIndicatorDetails(
  key: string,
  filters: { from: string; to: string; groupId: string | null; memberId: string | null },
): Promise<{ ok: true; data: DetailsData } | { ok: false; error: string }> {
  await requireProfile();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('indicator_details', {
    p_key: key,
    p_from: filters.from,
    p_to: filters.to,
    p_group_id: filters.groupId,
    p_member_id: filters.memberId,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true, data: data as DetailsData };
}

// ---------------------------------------------------------------------
// Responder pelo painel (a fila é enviada pelo worker)
// ---------------------------------------------------------------------
type GroupAudio = { path: string; mime: string; size: number; voice: boolean };
/** Arquivo anexado numa resposta de grupo (0136): imagem, vídeo, áudio ou documento, com legenda opcional. */
/** Envia um contato (cartão do WhatsApp) no grupo (0182). */
export async function sendGroupContact(groupId: string, contact: { name: string; phone: string }, quotedMessageId: string | null = null): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('send_group_contact', {
    p_group_id: groupId,
    p_name: contact.name,
    p_phone: contact.phone,
    p_quoted_message_id: quotedMessageId,
  });
  if (error && /send_group_contact/.test(error.message)) return { ok: false, error: 'Falta aplicar o script do banco (item 0182).' };
  return fail(error);
}

export type GroupFile = { path: string; type: 'image' | 'video' | 'audio' | 'document'; mime: string; name: string; size: number };

export async function sendGroupMessage(
  groupId: string,
  body: string,
  quotedMessageId: string | null,
  closes = false,
  media: GroupAudio | GroupFile | null = null,
  /** pessoas marcadas com @ (identificadores do WhatsApp), 0147 */
  mentions: string[] = [],
  /** a pessoa confirmou que quer repetir a mesma mensagem (a trava do banco libera) */
  allowDuplicate = false,
): Promise<Result & { row?: OutgoingMessage | null; duplicate?: boolean }> {
  await requireProfile();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('send_group_message', {
    p_group_id: groupId,
    p_body: body,
    p_quoted_message_id: quotedMessageId,
    // resposta com \fechamento: encerra a conversa do grupo
    p_closes: closes,
    // áudio gravado no painel (0074); sem ele, o banco antigo segue aceitando o texto
    ...(media ? { p_media: media } : {}),
    // pessoas marcadas (0147); sem ninguém marcado, o banco antigo segue aceitando o envio
    ...(mentions.length ? { p_mentions: mentions } : {}),
    // só vai quando é preciso: antes do script 0211 a função não conhece este parâmetro
    ...(allowDuplicate ? { p_allow_duplicate: true } : {}),
  });
  if (error) return { ...fail(error), duplicate: /acabou de enviar esta mesma mensagem/.test(error.message) };
  // a linha criada na fila: a tela a mostra na hora e acompanha até sair (sem recarregar a página)
  return { ok: true, row: (data as OutgoingMessage | null) ?? null };
}

/**
 * Prepara o envio de um áudio no grupo: confere o grupo (com a sessão do usuário) e devolve um link
 * de upload direto para o Storage, na pasta do grupo. Quem pode responder confere o banco ao enviar.
 */
export async function prepareGroupAudioUpload(
  groupId: string,
  file: { ext: string; size: number },
): Promise<{ ok: true; data: { path: string; token: string } } | { ok: false; error: string }> {
  await requireProfile();
  if (file.size > 16 * 1024 * 1024) return { ok: false, error: 'O áudio passa de 16 MB.' };
  const supabase = await createClient();
  const { data: group } = await supabase.from('groups').select('id, company_id').eq('id', groupId).maybeSingle();
  if (!group) return { ok: false, error: 'Grupo não encontrado.' };
  const ext = file.ext.replace(/[^a-z0-9]/g, '').slice(0, 5) || 'webm';
  const path = `${group.company_id}/${group.id}/out-${crypto.randomUUID()}.${ext}`;
  const { data, error } = await createAdminClient().storage.from('media').createSignedUploadUrl(path);
  if (error || !data) return { ok: false, error: error?.message ?? 'Não foi possível preparar o envio do áudio.' };
  return { ok: true, data: { path, token: data.token } };
}

/**
 * Prepara o envio de um arquivo no grupo (0136): confere o grupo (com a sessão do usuário) e devolve um link
 * de upload direto para o Storage, na pasta do grupo (o arquivo não passa pelo servidor).
 */
export async function prepareGroupUpload(
  groupId: string,
  file: { name: string; mime: string; size: number },
): Promise<{ ok: true; data: { path: string; token: string } } | { ok: false; error: string }> {
  await requireProfile();
  if (file.size > 50 * 1024 * 1024) return { ok: false, error: 'O arquivo passa de 50 MB.' };
  const supabase = await createClient();
  const { data: group } = await supabase.from('groups').select('id, company_id').eq('id', groupId).maybeSingle();
  if (!group) return { ok: false, error: 'Grupo não encontrado.' };
  const ext =
    (file.name.includes('.') ? file.name.split('.').pop()! : (file.mime.split('/')[1] ?? 'bin')).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) || 'bin';
  const path = `${group.company_id}/${group.id}/out-${crypto.randomUUID()}.${ext}`;
  const { data, error } = await createAdminClient().storage.from('media').createSignedUploadUrl(path);
  if (error || !data) return { ok: false, error: error?.message ?? 'Não foi possível preparar o envio do arquivo.' };
  return { ok: true, data: { path, token: data.token } };
}

/**
 * "Reenviar" (0211): a mensagem do grupo que o WhatsApp recusou (messageId) ou o envio que nunca voltou do WhatsApp (outgoingId).
 * Devolve o id do novo envio, que a tela passa a acompanhar.
 */
export async function resendGroupMessage(target: { messageId?: string; outgoingId?: string }): Promise<Result & { id?: string }> {
  await requireProfile();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('resend_group_message', {
    p_message_id: target.messageId ?? null,
    p_outgoing_id: target.outgoingId ?? null,
  });
  if (error) return fail(error);
  return { ok: true, id: (data as string | null) ?? undefined };
}

export async function retryGroupMessage(id: string): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('retry_group_message', { p_id: id });
  return fail(error);
}

export async function discardGroupMessage(id: string): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('discard_group_message', { p_id: id });
  return fail(error);
}
