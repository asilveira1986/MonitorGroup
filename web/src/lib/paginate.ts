/**
 * O Supabase devolve no máximo 1000 linhas por consulta (max_rows): busca em páginas até vir uma
 * página incompleta. Para no primeiro erro, devolvendo o que já veio e a mensagem.
 */
export async function fetchAllPages<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  size = 1000,
  maxPages = 20,
): Promise<{ data: T[]; error: string | null }> {
  const out: T[] = [];
  for (let i = 0; i < maxPages; i++) {
    const { data, error } = await page(i * size, i * size + size - 1);
    if (error) return { data: out, error: error.message };
    out.push(...(data ?? []));
    if ((data ?? []).length < size) break;
  }
  return { data: out, error: null };
}
