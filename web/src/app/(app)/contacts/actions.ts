'use server';

import { revalidatePath } from 'next/cache';
import { requireProfile } from '@/lib/auth';
import { friendlyDbError } from '@/lib/db-errors';
import type { ImportRow } from '@/lib/contact-import';
import { createClient } from '@/lib/supabase/server';

type Result<T = undefined> = { ok: true; data?: T } | { ok: false; error: string };

export type ContactInput = {
  name: string;
  phone: string;
  email: string;
  organization: string;
  notes: string;
  tags: string[];
};

/** Novo contato ou edição (0112). Contato só da agenda do WhatsApp: cria o cadastro dele no sistema. */
export async function saveContact(id: string | null, input: ContactInput): Promise<Result<{ id: string }>> {
  await requireProfile();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('save_contact', {
    p_id: id,
    p_name: input.name,
    p_phone: input.phone || null,
    p_email: input.email || null,
    p_organization: input.organization || null,
    p_notes: input.notes || null,
    p_tags: input.tags,
  });
  if (error) return { ok: false, error: friendlyDbError(error.message) };
  revalidatePath('/contacts');
  revalidatePath('/private');
  return { ok: true, data: { id: data as string } };
}

/** Exclui o cadastro do sistema (o contato da agenda do WhatsApp e as conversas continuam). */
export async function deleteContact(id: string): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('delete_contact', { p_id: id });
  if (error) return { ok: false, error: friendlyDbError(error.message) };
  revalidatePath('/contacts');
  return { ok: true };
}

/** Aniversário do contato (0153): usado pelo gatilho de aniversário dos disparos. Vazio apaga. */
export async function setContactBirthday(id: string, birthday: string | null): Promise<Result> {
  await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.rpc('set_contact_birthday', { p_id: id, p_birthday: birthday || null });
  if (error) return { ok: false, error: friendlyDbError(error.message) };
  revalidatePath('/contacts');
  return { ok: true };
}

export type ImportCounts = { processed: number; created: number; updated: number; unchanged: number; skipped: number };

/** Importação de planilha (0234): abre o registro com o número conectado escolhido e o total de linhas. */
export async function startContactImport(fileName: string, instanceId: string | null, total: number): Promise<Result<{ id: string }>> {
  await requireProfile();
  const { data, error } = await (await createClient()).rpc('start_contact_import', { p_file_name: fileName, p_instance_id: instanceId, p_total: total });
  if (error) return { ok: false, error: /start_contact_import/.test(error.message) ? 'Falta aplicar o script do banco (item 0234).' : friendlyDbError(error.message) };
  return { ok: true, data: { id: data as string } };
}

/** Um lote de linhas: o contato que já existe só é completado; o que não existe entra inteiro. */
export async function importContactsChunk(importId: string, rows: ImportRow[]): Promise<Result<ImportCounts>> {
  await requireProfile();
  const { data, error } = await (await createClient()).rpc('import_contacts_chunk', { p_import_id: importId, p_rows: rows });
  if (error) return { ok: false, error: friendlyDbError(error.message) };
  return { ok: true, data: data as ImportCounts };
}

export async function finishContactImport(importId: string, failed: boolean, message?: string): Promise<Result> {
  await requireProfile();
  const { error } = await (await createClient()).rpc('finish_contact_import', { p_import_id: importId, p_status: failed ? 'failed' : 'done', p_error: message ?? null });
  if (error) return { ok: false, error: friendlyDbError(error.message) };
  revalidatePath('/contacts');
  revalidatePath('/private');
  return { ok: true };
}
