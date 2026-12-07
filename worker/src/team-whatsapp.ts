import { db } from './db.js';
import { env } from './env.js';
import { logger } from './logger.js';
import { sendWhatsApp, sendWhatsAppToGroup } from './notify.js';

/**
 * Avisos no WhatsApp da equipe (0106): novo compromisso, lembretes da agenda, nova demanda para o
 * responsável e resumo diário dos grupos pendentes (0216). O banco monta o texto e põe na fila; aqui o worker envia pelo WhatsApp da empresa.
 */
const SEND_EVERY_MS = 10_000;
const REMINDERS_EVERY_MS = 60_000;

/** phone ou group_id: o aviso vai para um número ou, no resumo diário de pendências (0220), para um grupo; instance_id é o número de envio escolhido (0221) */
type Row = { id: string; company_id: string; phone: string | null; group_id: string | null; instance_id: string | null; body: string; link_path: string | null };

/** {link} vira o endereço da tela no painel (com APP_URL); sem APP_URL, some do texto. */
export function withLink(body: string, linkPath: string | null, appUrl: string): string {
  const link = appUrl && linkPath ? `${appUrl}${linkPath}` : '';
  return body.replaceAll('{link}', link).replace(/\n{3,}/g, '\n\n').trim();
}

let sending = false;

async function sendPending() {
  if (sending) return;
  sending = true;
  try {
    const { data, error } = await db.rpc('claim_team_whatsapp', { p_limit: 20 });
    if (error) {
      // banco sem o script 0106: nada a fazer
      if (!/claim_team_whatsapp/.test(error.message)) logger.warn({ err: error.message }, 'falha ao ler os avisos da equipe');
      return;
    }
    for (const row of (data ?? []) as Row[]) {
      try {
        const text = withLink(row.body, row.link_path, env.appUrl);
        if (row.group_id) await sendWhatsAppToGroup(row.company_id, row.group_id, text);
        else if (row.phone) await sendWhatsApp(row.company_id, row.phone, text, row.instance_id);
        else throw new Error('aviso sem número nem grupo');
        await db.from('team_whatsapp_queue').update({ status: 'sent', sent_at: new Date().toISOString(), error: null }).eq('id', row.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.warn({ err: message, id: row.id }, 'falha ao enviar aviso no WhatsApp da equipe');
        await db.from('team_whatsapp_queue').update({ status: 'failed', error: message }).eq('id', row.id);
      }
    }
  } finally {
    sending = false;
  }
}

async function queueReminders() {
  const { error } = await db.rpc('queue_team_whatsapp_reminders');
  if (error && !/queue_team_whatsapp_reminders/.test(error.message)) logger.warn({ err: error.message }, 'falha ao agendar os lembretes no WhatsApp');
  // resumo diário dos grupos pendentes (0216): a função só enfileira na janela do horário escolhido
  const daily = await db.rpc('queue_pending_daily');
  if (daily.error && !/queue_pending_daily/.test(daily.error.message)) logger.warn({ err: daily.error.message }, 'falha ao agendar o resumo diário de pendências');
}

export function startTeamWhatsApp() {
  setInterval(() => void sendPending(), SEND_EVERY_MS);
  setInterval(() => void queueReminders(), REMINDERS_EVERY_MS);
  void queueReminders();
}
