/** O botão "Reenviar" só aparece para mensagens dos últimos 7 dias (mensagem mais antiga, reenviada, chegaria fora de hora). */
export const RESEND_DAYS = 7;

export function canResend(sentAt: string | null | undefined, now: number): boolean {
  if (!sentAt) return false;
  const at = Date.parse(sentAt);
  return Number.isFinite(at) && now - at <= RESEND_DAYS * 86_400_000;
}
