-- =====================================================================
-- 0234: importar lista de contatos (planilha) e filtro por número conectado
--
--  * contacts.instance_id: a qual número conectado o contato pertence (vem da importação, ou fica vazio).
--  * contact_imports: cada importação com o andamento e o resultado (status, totais, linhas com erro).
--  * start_contact_import / import_contacts_chunk / finish_contact_import: a tela lê a planilha e manda
--    em lotes; para cada linha, o contato que já existe (mesmo telefone, com ou sem o 9; sem telefone,
--    o mesmo e-mail) só recebe o que faltava (e-mail, empresa, observações, etiquetas, número) e o que não
--    existe entra completo.
--  * contact_directory traz os números a que cada contato pertence ('instances'), para o filtro da tela.
-- =====================================================================

alter table public.contacts add column if not exists instance_id uuid references public.whatsapp_instances(id) on delete set null;

create table if not exists public.contact_imports (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies(id) on delete cascade,
  instance_id uuid references public.whatsapp_instances(id) on delete set null,
  file_name   text,
  status      text not null default 'processing' check (status in ('processing', 'done', 'failed')),
  total       int not null default 0,
  processed   int not null default 0,
  created     int not null default 0,
  updated     int not null default 0,
  unchanged   int not null default 0,
  skipped     int not null default 0,
  errors      jsonb not null default '[]',
  error       text,
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists contact_imports_company_idx on public.contact_imports (company_id, created_at desc);
alter table public.contact_imports enable row level security;
drop policy if exists contact_imports_read on public.contact_imports;
create policy contact_imports_read on public.contact_imports for select
  using ((select public.can_use_private_chats()) and company_id = (select public.current_company_id()));
revoke all on public.contact_imports from anon;
grant select on public.contact_imports to authenticated;
grant select, insert, update, delete on public.contact_imports to service_role;

create or replace function public.start_contact_import(p_file_name text, p_instance_id uuid, p_total int)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_id uuid;
begin
  if not public.can_use_private_chats() then
    raise exception 'Os contatos não estão liberados para você nesta empresa.' using errcode = '42501';
  end if;
  if p_instance_id is not null and not exists (select 1 from public.whatsapp_instances i where i.id = p_instance_id and i.company_id = v_company) then
    raise exception 'Número conectado não encontrado.';
  end if;
  insert into public.contact_imports (company_id, instance_id, file_name, total, created_by)
  values (v_company, p_instance_id, left(nullif(btrim(coalesce(p_file_name, '')), ''), 200), greatest(coalesce(p_total, 0), 0), auth.uid())
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.start_contact_import(text, uuid, int) from public, anon;
grant execute on function public.start_contact_import(text, uuid, int) to authenticated;

create or replace function public.import_contacts_chunk(p_import_id uuid, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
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

      -- conversas com o mesmo número: o nome e as etiquetas do contato
      if v_changed and k.phone is not null then
        update public.private_chats c
           set name = left(k.name, 120), tags = k.tags
         where c.company_id = v_company and public.phone_key(c.phone) = public.phone_key(k.phone)
           and (c.name is distinct from left(k.name, 120) or c.tags is distinct from k.tags);
      end if;
    exception when others then
      v_skipped := v_skipped + 1;
      v_errors := v_errors || jsonb_build_object('line', v_line, 'reason', left(sqlerrm, 160));
    end;
  end loop;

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

create or replace function public.finish_contact_import(p_import_id uuid, p_status text default 'done', p_error text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.can_use_private_chats() then
    raise exception 'Os contatos não estão liberados para você nesta empresa.' using errcode = '42501';
  end if;
  update public.contact_imports
     set status = case when p_status = 'failed' then 'failed' else 'done' end,
         error = left(p_error, 300), finished_at = now()
   where id = p_import_id and company_id = public.current_company_id();
end;
$$;
revoke all on function public.finish_contact_import(uuid, text, text) from public, anon;
grant execute on function public.finish_contact_import(uuid, text, text) to authenticated;

-- ------------------------------------------------ a lista, agora com os números a que cada contato pertence
create or replace function public.contact_directory(p_search text default null, p_limit int default 5000)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_company uuid := public.current_company_id();
  v_term text := nullif(btrim(coalesce(p_search, '')), '');
  v_digits text := nullif(regexp_replace(coalesce(p_search, ''), '\D', '', 'g'), '');
  v_out jsonb;
begin
  if not public.can_use_private_chats() then
    return '[]'::jsonb;
  end if;
  with src as (
    -- cadastrados no sistema (o nome do sistema vale primeiro)
    select coalesce(k.phone || '@s.whatsapp.net', 'contact:' || k.id) as jid, k.phone, k.name, null::text as notify,
           'sistema'::text as origem, 0 as prio, k.id as contact_id, null::uuid as chat_id,
           k.email, k.organization, k.notes, k.tags, k.instance_id
      from public.contacts k
     where k.company_id = v_company
    union all
    -- agenda do WhatsApp (nome salvo = prioridade 1)
    select w.jid, w.phone, w.name, w.notify, 'agenda', case when w.name is not null then 1 else 4 end,
           null, null, null, null, null, null, w.instance_id
      from public.wa_contacts w
     where w.company_id = v_company
       and w.jid not like '%@g.us' and w.jid not like '%@broadcast' and w.jid not like '%@newsletter'
    union all
    -- conversas privadas (números digitados no sistema e quem escreveu no privado)
    select c.jid, c.phone, c.name, null, 'conversa', case when c.name is not null then 2 else 5 end,
           null, c.id, null, null, null, c.tags, c.instance_id
      from public.private_chats c
     where c.company_id = v_company
    union all
    -- pessoas da equipe com WhatsApp
    select t.phone || '@s.whatsapp.net', t.phone, t.name, null, 'equipe', 3, null, null, null, null, null, null, null
      from public.team_members t
     where t.company_id = v_company and t.active and t.phone is not null
    union all
    -- membros dos grupos: só completam o nome usado no WhatsApp (não entram sozinhos na lista)
    select gp.jid, gp.phone, null, nullif(btrim(gp.name), ''), 'membro', 6, null, null, null, null, null, null, null
      from public.group_participants gp
     where gp.company_id = v_company and nullif(btrim(gp.name), '') is not null
       and gp.name !~ '^[0-9 +()-]+$'
  ), keyed as (
    select s.*, coalesce('p' || public.phone_key(s.phone), 'j' || s.jid) as k,
           exists (select 1 from public.contact_avatars a
                    where a.company_id = v_company and a.jid = s.jid and a.path is not null) as has_photo
      from src s
  ), merged as (
    select k,
           (array_agg(name order by prio) filter (where name is not null))[1] as name,
           (array_agg(notify order by prio) filter (where notify is not null))[1] as notify,
           (array_agg(phone order by prio) filter (where phone is not null))[1] as phone,
           -- para abrir a conversa: a que já existe, senão pelo número, senão o identificador
           coalesce((array_agg(jid) filter (where origem = 'conversa'))[1],
                    (array_agg(jid) filter (where jid like '%@s.whatsapp.net'))[1],
                    (array_agg(jid) filter (where origem <> 'membro'))[1]) as jid,
           -- a foto de perfil guardada pelo worker (de qualquer identificador da pessoa)
           (array_agg(jid order by prio) filter (where has_photo))[1] as photo_jid,
           (array_agg(contact_id) filter (where contact_id is not null))[1] as contact_id,
           (array_agg(chat_id) filter (where chat_id is not null))[1] as chat_id,
           (array_agg(email) filter (where email is not null))[1] as email,
           (array_agg(organization) filter (where organization is not null))[1] as organization,
           (array_agg(notes) filter (where notes is not null))[1] as notes,
           -- etiquetas: as do cadastro; sem cadastro, as da conversa
           coalesce((array_agg(to_jsonb(tags) order by prio) filter (where tags is not null and tags <> '{}'))[1], '[]'::jsonb) as tags,
           bool_or(origem = 'agenda' and name is not null) as na_agenda,
           bool_or(origem = 'conversa') as tem_conversa,
           bool_or(origem = 'equipe') as equipe,
           -- números conectados a que este contato pertence (cadastro, agenda ou conversa)
           coalesce(to_jsonb(array_agg(distinct instance_id) filter (where instance_id is not null)), '[]'::jsonb) as instances,
           bool_or(origem <> 'membro') as listed
      from keyed group by k
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'jid', jid, 'phone', phone, 'name', name, 'notify', notify,
           'saved', na_agenda, 'chat', tem_conversa, 'team', equipe,
           'id', contact_id, 'chat_id', chat_id, 'email', email, 'organization', organization, 'notes', notes,
           'tags', tags, 'photo', photo_jid, 'instances', instances)
           order by (name is null and notify is null), lower(coalesce(name, notify, phone, jid))), '[]'::jsonb)
    into v_out
    from (
      select * from merged m
       where m.listed and (v_term is null
              or m.name ilike '%' || v_term || '%' or m.notify ilike '%' || v_term || '%'
              or m.email ilike '%' || v_term || '%' or m.organization ilike '%' || v_term || '%'
              or (v_digits is not null and length(v_digits) >= 3 and m.phone like '%' || v_digits || '%'))
       order by (m.name is null and m.notify is null), lower(coalesce(m.name, m.notify, m.phone, m.jid))
       limit greatest(1, least(coalesce(p_limit, 5000), 20000))
    ) x;
  return v_out;
end;
$$;
grant execute on function public.contact_directory(text, int) to authenticated;

notify pgrst, 'reload schema';
