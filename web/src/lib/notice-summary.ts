/**
 * Uma linha com o aviso que está salvo, para o cartão recolhido (Configurações › Avisos automáticos):
 * "Desligado · às 12:00, 18:00 · 📋 Demanda registrada (nº {numero}) {demanda} …". Texto de uma linha só;
 * sem texto salvo mostra o padrão, marcado como tal.
 */
export function noticeSummary({
  enabled,
  template,
  defaultText,
  times,
}: {
  enabled: boolean;
  template: string | null | undefined;
  defaultText: string;
  times?: string[];
}): string {
  const saved = (template ?? '').trim();
  const text = (saved || defaultText).replace(/\s+/g, ' ').trim();
  const parts: string[] = [];
  if (!enabled) parts.push('Desligado');
  if (times?.length) parts.push(`às ${times.map((t) => t.slice(0, 5)).join(', ')}`);
  parts.push(saved ? text : `texto padrão: ${text}`);
  return parts.join(' · ');
}
