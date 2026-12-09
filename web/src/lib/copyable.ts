/**
 * Valores que o cliente manda para copiar (Pix e botões "copiar"): o texto da mensagem interativa traz linhas como
 * "Chave (CPF): 123…", "Copia e cola: 000201…" e "📋 Copiar código: 3419…" (montadas pelo worker, template.ts).
 */
export type Copyable = { label: string; value: string };

const LINE = /^(?:(Chave(?: \([^)]+\))?|Copia e cola)|📋 (.+?)): (\S.*)$/;

export function copyableValues(body: string | null | undefined): Copyable[] {
  const out: Copyable[] = [];
  for (const line of (body ?? '').split('\n')) {
    const m = LINE.exec(line.trim());
    if (!m) continue;
    const label = m[1] ?? m[2];
    const value = m[3].trim();
    if (value && !out.some((c) => c.value === value)) out.push({ label: label === 'Copia e cola' ? 'Copiar Pix copia e cola' : label.startsWith('Chave') ? 'Copiar chave Pix' : label, value });
  }
  return out;
}
