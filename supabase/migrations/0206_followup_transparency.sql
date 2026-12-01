-- Pendência da conversa: motivo à vista, regras versionadas e aprendizado com a equipe.
--
--  * groups.followup_why: a frase que explica por que a conversa está pendente (qual regra decidiu).
--  * groups.followup_rules_version: versão das regras com que a pendência foi calculada; o worker recalcula sozinho
--    as conversas calculadas com uma versão mais antiga (sem precisar mexer nas Configurações).
--  * followup_feedback: o que a equipe corrigiu à mão ("Não está pendente") e o que a regra de resposta curta tratou como
--    cortesia, para revisar. A mesma mensagem dispensada à mão por duas pessoas diferentes entra sozinha em "Mensagens a
--    ignorar" (app_settings.ignore_phrases); pode ser desfeita em "Era pedido".
--  * app_settings.followup_not_courtesy: frases que nunca contam como cortesia (aprendidas em "Era pedido").

alter table public.groups
  add column if not exists followup_why text,
  add column if not exists followup_rules_version integer;
alter table public.app_settings add column if not exists followup_not_courtesy text[] not null default '{}';

-- texto comparável: minúsculas, sem acento, só letras e números separados por um espaço
create or replace function public.followup_norm(p_text text)
returns text language sql immutable as $$
  select btrim(regexp_replace(regexp_replace(
    translate(lower(coalesce(p_text, '')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'),
    '[^a-z0-9]+', ' ', 'g'), '\s+', ' ', 'g'))
$$;

create table if not exists public.followup_feedback (
  id              bigserial primary key,
  company_id      uuid not null default public.current_company_id() references public.companies(id) on delete cascade,
  group_id        uuid references public.groups(id) on delete cascade,
  message_id      uuid references public.messages(id) on delete set null,
  kind            text not null check (kind in ('not_pending', 'soft_courtesy')),
  body            text,
  norm            text not null,
  created_by      uuid default auth.uid(),
  created_by_name text,
  learned_at      timestamptz,
  reverted_at     timestamptz,
  created_at      timestamptz not null default now()
);
create unique index if not exists followup_feedback_soft_uidx on public.followup_feedback (message_id) where kind = 'soft_courtesy';
create index if not exists followup_feedback_company_idx on public.followup_feedback (company_id, created_at desc);
alter table public.followup_feedback enable row level security;
drop policy if exists followup_feedback_read on public.followup_feedback;
create policy followup_feedback_read on public.followup_feedback for select
  using (company_id = (select public.current_company_id()) and (select public.is_admin()));

create or replace function public.dismiss_group_followup(p_group_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_name text;
  v_msg public.messages;
begin
  if not public.can_write() then
    raise exception 'Seu perfil é somente para ver os painéis.' using errcode = '42501';
  end if;
  if not (p_group_id = any(public.visible_group_ids())) then
    raise exception 'Grupo não encontrado.' using errcode = 'P0002';
  end if;
  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();
  -- a mensagem que estava marcada como pendente: guarda o texto para a revisão e para o sistema aprender as cortesias (0206)
  select m.* into v_msg from public.groups g join public.messages m on m.id = g.followup_message_id where g.id = p_group_id and not m.from_team;
  if v_msg.id is not null and nullif(btrim(v_msg.body), '') is not null then
    insert into public.followup_feedback (company_id, group_id, message_id, kind, body, norm, created_by, created_by_name)
    values (v_msg.company_id, p_group_id, v_msg.id, 'not_pending', btrim(v_msg.body), public.followup_norm(v_msg.body), auth.uid(), v_name);
  end if;
  -- no log, uma linha clara em vez de "alterou o grupo: followup_..."
  perform set_config('app.activity_skip', 'on', true);
  update public.groups
     set followup_status = 'resolved', followup_kind = 'manual',
         followup_reason = 'Marcado como sem pendência', followup_excerpt = null, followup_trigger = null,
         followup_message_id = null, followup_since = null, followup_due_at = null,
         followup_actor = v_name, followup_updated_at = now(),
         followup_dismissed_at = now(), followup_dismissed_by = v_name
   where id = p_group_id;
  perform set_config('app.activity_skip', 'off', true);
  insert into public.activity_log (company_id, user_id, user_email, user_name, category, action, entity, entity_id, summary)
  select g.company_id, p.id, p.email, v_name, 'atendimento', 'alterou', 'groups', g.id::text,
         'Marcou a conversa do grupo ' || g.name || ' como sem pendência'
    from public.groups g, public.profiles p
   where g.id = p_group_id and p.id = auth.uid();
end;
$$;


-- aprende: a mesma frase curta dispensada à mão por duas pessoas diferentes passa a ser ignorada (Mensagens a ignorar)
create or replace function public.followup_learn()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_people integer;
begin
  if new.kind <> 'not_pending' or new.norm = '' then
    return new;
  end if;
  -- só frases curtas e sem sinal de pergunta, número ou endereço: o que dá para tratar como cortesia sem risco
  if cardinality(string_to_array(new.norm, ' ')) > 8 or length(new.norm) > 60 or coalesce(new.body, '') ~ '[?@]|[0-9]|https?:|www\.' then
    return new;
  end if;
  select count(distinct f.created_by) into v_people
    from public.followup_feedback f
   where f.company_id = new.company_id and f.kind = 'not_pending' and f.norm = new.norm
     and f.reverted_at is null and f.created_at > now() - interval '60 days';
  if v_people >= 2 then
    update public.app_settings s
       set ignore_phrases = array_append(s.ignore_phrases, btrim(new.body))
     where s.company_id = new.company_id
       and not exists (select 1 from unnest(s.ignore_phrases) p where public.followup_norm(p) = new.norm)
       and not exists (select 1 from unnest(s.followup_not_courtesy) p where public.followup_norm(p) = new.norm);
    update public.followup_feedback set learned_at = now()
     where company_id = new.company_id and kind = 'not_pending' and norm = new.norm and learned_at is null and reverted_at is null;
  end if;
  return new;
end;
$$;
revoke all on function public.followup_learn() from public, anon, authenticated;
drop trigger if exists followup_feedback_learn on public.followup_feedback;
create trigger followup_feedback_learn after insert on public.followup_feedback
  for each row execute function public.followup_learn();

-- revisão (só administradores): o que a equipe dispensou à mão e o que a regra curta tratou como cortesia
create or replace function public.followup_review(p_days integer default 14)
returns table (id bigint, kind text, group_id uuid, group_name text, body text, created_at timestamptz, by_name text, learned_at timestamptz, reverted_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Só administradores veem a revisão.' using errcode = '42501';
  end if;
  return query
  select f.id, f.kind, f.group_id, g.name, f.body, f.created_at, f.created_by_name, f.learned_at, f.reverted_at
    from public.followup_feedback f
    left join public.groups g on g.id = f.group_id
   where f.company_id = public.current_company_id() and f.created_at >= now() - make_interval(days => greatest(p_days, 1))
   order by f.created_at desc
   limit 300;
end;
$$;
revoke all on function public.followup_review(integer) from public, anon;
grant execute on function public.followup_review(integer) to authenticated;

-- "Era pedido": a mensagem não era cortesia. A frase deixa de ser ignorada, passa a valer como pedido e a conversa é recalculada
create or replace function public.followup_mark_request(p_feedback_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare
  f public.followup_feedback;
begin
  if not public.is_admin() then
    raise exception 'Só administradores corrigem a regra.' using errcode = '42501';
  end if;
  select * into f from public.followup_feedback where id = p_feedback_id and company_id = public.current_company_id();
  if not found then
    raise exception 'Registro não encontrado.';
  end if;
  update public.followup_feedback set reverted_at = now()
   where company_id = f.company_id and norm = f.norm and reverted_at is null;
  update public.app_settings s
     set ignore_phrases = coalesce((select array_agg(p) from unnest(s.ignore_phrases) p where public.followup_norm(p) <> f.norm), '{}'),
         followup_not_courtesy = case when exists (select 1 from unnest(s.followup_not_courtesy) p where public.followup_norm(p) = f.norm)
                                      then s.followup_not_courtesy else array_append(s.followup_not_courtesy, btrim(f.body)) end
   where s.company_id = f.company_id;
  if f.group_id is not null then
    -- a mensagem volta a pedir resposta no "aguardando resposta" (a regra de cortesia a tinha liberado) e o grupo é recalculado
    if f.message_id is not null then
      update public.messages set opens_pending = true where id = f.message_id and not from_team;
      begin
        perform public.rebuild_group_state(f.group_id, '1970-01-01T00:00:00Z');
      exception when undefined_function then
        null;
      end;
    end if;
    perform set_config('app.activity_skip', 'on', true);
    update public.groups set followup_updated_at = null where id = f.group_id;
    perform set_config('app.activity_skip', 'off', true);
  end if;
end;
$$;
revoke all on function public.followup_mark_request(bigint) from public, anon;
grant execute on function public.followup_mark_request(bigint) to authenticated;
