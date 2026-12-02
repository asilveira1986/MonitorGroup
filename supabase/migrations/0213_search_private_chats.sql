-- Pesquisa de conversas privadas pelo nome ou telefone, no banco: acha também as conversas que a tela não carregou (finalizadas,
-- mais antigas que as 300 abertas mais recentes) e ignora acento ("jose" acha "José") e o 9 do celular brasileiro.
-- Respeita as regras de leitura de private_chats (security invoker): cada pessoa só recebe o que já poderia ler.

create or replace function public.search_private_chats(p_term text, p_limit integer default 100)
returns setof public.private_chats
language sql stable security invoker set search_path = public
as $$
  with t as (
    select
      btrim(public.followup_norm(p_term)) as words,
      regexp_replace(coalesce(p_term, ''), '\D', '', 'g') as d
  ), k as (
    select words, d,
           -- o número digitado sem o 9 do celular (55 + DDD + 9 + 8 dígitos ou DDD + 9 + 8 dígitos)
           regexp_replace(d, '^(55)?(\d{2})9(\d{8})$', '\1\2\3') as d2
      from t
  )
  select c.*
    from public.private_chats c, k
   where (
           length(k.words) >= 2 and k.words ~ '[a-z]'   -- só números: vale a busca por telefone, abaixo
           and not exists (
             -- cada palavra digitada precisa aparecer no nome ou no telefone da conversa
             select 1 from unnest(string_to_array(k.words, ' ')) w
              where w <> '' and position(w in public.followup_norm(coalesce(c.name, '') || ' ' || coalesce(c.phone, ''))) = 0
           )
         )
      or (
           length(k.d) >= 3
           and (
             regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') like '%' || k.d || '%'
             or regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') like '%' || k.d2 || '%'
             or public.phone_key(c.phone) like '%' || k.d2 || '%'
           )
         )
   order by c.last_message_at desc nulls last
   limit least(greatest(coalesce(p_limit, 100), 1), 300)
$$;
revoke all on function public.search_private_chats(text, integer) from public, anon;
grant execute on function public.search_private_chats(text, integer) to authenticated;
