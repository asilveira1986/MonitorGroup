-- =====================================================================
-- 0235: importar contatos mais rápido
--
-- A importação de 200 linhas por vez estourava o tempo do banco ("statement timeout"): para cada linha, o banco varria todas as
-- conversas privadas para acertar o nome do contato, sem índice. Agora:
--  * índices para achar a conversa pelo telefone e o contato pelo e-mail;
--  * o nome e as etiquetas das conversas são acertados uma vez por lote, e não a cada linha;
--  * a função tem prazo próprio maior.
-- =====================================================================

create index if not exists private_chats_company_phone_key_idx on public.private_chats (company_id, public.phone_key(phone)) where phone is not null;
create index if not exists contacts_company_email_idx on public.contacts (company_id, lower(email)) where email is not null;

create or replace function public.import_contacts_chunk(p_import_id uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public set statement_timeout = '120s' as $$
declare
  v_company uuid := public.current_company_id();
  v_imp public.contact_imports%rowtype;
  r jsonb;
  v_line int;
  v_name text;
  v_phone text;
  v_email text;
  v_org text;
  v_notes text;
  v_tags uuid[];
  v_tag text;
  v_tag_id uuid;
  k public.contacts%rowtype;
  v_new_tags uuid[];
  v_changed boolean;
  v_created int := 0;
  v_updated int := 0;
  v_unchanged int := 0;
  v_skipped int := 0;
  v_errors jsonb := '[]';
  v_touched uuid[] := '{}';
begin
  if not public.can_use_private_chats() then
    raise exception 'Os contatos não estão liberados para você nesta empresa.' using errcode = '42501';
  end if;
  select * into v_imp from public.contact_imports where id = p_import_id and company_id = v_company;
  if not found then
    raise exception 'Importação não encontrada.';
  end if;
  if jsonb_typeof(coalesce(p_rows, '[]')) <> 'array' then
    raise exception 'Linhas inválidas.';
  end if;

  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    v_line := coalesce((r ->> 'line')::int, 0);
    begin
      v_name := left(nullif(btrim(coalesce(r ->> 'name', '')), ''), 120);
      v_phone := public.br_phone(r ->> 'phone');
      v_email := nullif(lower(btrim(coalesce(r ->> 'email', ''))), '');
      if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
        v_email := null;
      end if;
      v_email := left(v_email, 200);
      v_org := left(nullif(btrim(coalesce(r ->> 'organization', '')), ''), 120);
      v_notes := left(nullif(btrim(coalesce(r ->> 'notes', '')), ''), 2000);

      if v_phone is not null and (length(v_phone) < 12 or length(v_phone) > 15) then
        v_skipped := v_skipped + 1;
        v_errors := v_errors || jsonb_build_object('line', v_line, 'reason', 'Telefone inválido: ' || coalesce(r ->> 'phone', ''));
        continue;
      end if;
      if v_phone is null and v_email is null then
        v_skipped := v_skipped + 1;
        v_errors := v_errors || jsonb_build_object('line', v_line, 'reason', 'Sem telefone nem e-mail');
        continue;
      end if;

      -- etiquetas pelo nome (as que não existem são criadas)
      v_tags := '{}';
      if jsonb_typeof(r -> 'tags') = 'array' then
        for v_tag in select btrim(t) from jsonb_array_elements_text(r -> 'tags') t loop
          continue when v_tag = '';
          select id into v_tag_id from public.customer_tags where company_id = v_company and lower(name) = lower(left(v_tag, 40));
          if v_tag_id is null then
            insert into public.customer_tags (company_id, name, color, created_by) values (v_company, left(v_tag, 40), 'blue', auth.uid())
            on conflict (company_id, name) do nothing;
            select id into v_tag_id from public.customer_tags where company_id = v_company and lower(name) = lower(left(v_tag, 40));
          end if;
          if v_tag_id is not null and not (v_tag_id = any(v_tags)) then
            v_tags := v_tags || v_tag_id;
          end if;
        end loop;
      end if;

      -- o contato que já existe: o mesmo telefone (com ou sem o 9) ou, sem telefone, o mesmo e-mail
      k := null;
      if v_phone is not null then
        select * into k from public.contacts where company_id = v_company and public.phone_key(phone) = public.phone_key(v_phone);
      else
        select * into k from public.contacts where company_id = v_company and lower(email) = v_email order by created_at limit 1;
      end if;

      if k.id is null then
        insert into public.contacts (company_id, name, phone, email, organization, notes, tags, instance_id, created_by)
        values (v_company, coalesce(v_name, v_phone, v_email), v_phone, v_email, v_org, v_notes, v_tags, v_imp.instance_id, auth.uid())
        returning * into k;
        v_created := v_created + 1;
        v_changed := true;
      else
        -- só completa o que faltava; o que já está cadastrado não é trocado
        v_new_tags := coalesce((select array_agg(distinct x) from unnest(k.tags || v_tags) x), '{}');
        v_changed := (nullif(btrim(coalesce(k.email, '')), '') is null and v_email is not null)
                  or (nullif(btrim(coalesce(k.organization, '')), '') is null and v_org is not null)
                  or (nullif(btrim(coalesce(k.notes, '')), '') is null and v_notes is not null)
                  or (k.phone is null and v_phone is not null)
                  or (k.instance_id is null and v_imp.instance_id is not null)
                  or (v_new_tags is distinct from coalesce(k.tags, '{}') and cardinality(v_new_tags) > cardinality(coalesce(k.tags, '{}')));
        if v_changed then
          update public.contacts c
             set email = coalesce(nullif(btrim(coalesce(c.email, '')), ''), v_email),
                 organization = coalesce(nullif(btrim(coalesce(c.organization, '')), ''), v_org),
                 notes = coalesce(nullif(btrim(coalesce(c.notes, '')), ''), v_notes),
                 phone = case when c.phone is null and v_phone is not null
                               and not exists (select 1 from public.contacts o where o.company_id = v_company and o.id <> c.id and public.phone_key(o.phone) = public.phone_key(v_phone))
                              then v_phone else c.phone end,
                 instance_id = coalesce(c.instance_id, v_imp.instance_id),
                 tags = v_new_tags,
                 updated_at = now()
           where c.id = k.id
          returning * into k;
          v_updated := v_updated + 1;
        else
          v_unchanged := v_unchanged + 1;
        end if;
      end if;

      if v_changed and k.phone is not null then
        v_touched := v_touched || k.id;
      end if;
    exception when others then
      v_skipped := v_skipped + 1;
      v_errors := v_errors || jsonb_build_object('line', v_line, 'reason', left(sqlerrm, 160));
    end;
  end loop;

  -- conversas com o mesmo número: o nome e as etiquetas do contato (uma passada só para o lote inteiro)
  if cardinality(v_touched) > 0 then
    update public.private_chats c
       set name = left(x.name, 120), tags = x.tags
      from public.contacts x
     where x.id = any(v_touched) and c.company_id = v_company and c.phone is not null
       and public.phone_key(c.phone) = public.phone_key(x.phone)
       and (c.name is distinct from left(x.name, 120) or c.tags is distinct from x.tags);
  end if;

  update public.contact_imports
     set processed = processed + jsonb_array_length(p_rows),
         created = created + v_created, updated = updated + v_updated,
         unchanged = unchanged + v_unchanged, skipped = skipped + v_skipped,
         errors = (select coalesce(jsonb_agg(e), '[]') from (select e from jsonb_array_elements(errors || v_errors) e limit 100) x)
   where id = p_import_id
  returning * into v_imp;
  return jsonb_build_object('processed', v_imp.processed, 'created', v_imp.created, 'updated', v_imp.updated,
                            'unchanged', v_imp.unchanged, 'skipped', v_imp.skipped);
end;
$$;

revoke all on function public.import_contacts_chunk(uuid, jsonb) from public, anon;
grant execute on function public.import_contacts_chunk(uuid, jsonb) to authenticated;

notify pgrst, 'reload schema';
