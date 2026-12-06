/** números digitados (um por linha, vírgula ou ponto e vírgula): só dígitos, com 55 no Brasil, sem repetidos */
export function parsePhones(text: string): { ok: true; list: string[] } | { ok: false; bad: string } {
  const list: string[] = [];
  for (const raw of text.split(/[\n,;]+/).map((x) => x.trim()).filter(Boolean)) {
    let d = raw.replace(/\D/g, '');
    if (d.length === 10 || d.length === 11) d = `55${d}`;
    if (d.length < 12 || d.length > 15) return { ok: false, bad: raw };
    if (!list.includes(d)) list.push(d);
  }
  return { ok: true, list };
}
