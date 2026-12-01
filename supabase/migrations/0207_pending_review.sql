-- "Sem resposta" (Aguardando resposta) no mesmo formato da pendência da conversa (0206): revisão e aprendizado.
--
--  * "Marcar como respondida" (mark_group_answered) passa a guardar o texto da mensagem que estava sem resposta
--    (followup_feedback, kind 'no_reply'), para aparecer na Revisão das pendências.
--  * A mesma frase curta marcada como respondida por duas pessoas diferentes entra sozinha em Mensagens a ignorar
--    (followup_learn conta os dois tipos de dispensa juntos).
--  * "Era pedido" na revisão devolve a mensagem ao "aguardando resposta" e remove a frase das ignoradas.

alter table public.followup_feedback drop constraint if exists followup_feedback_kind_check;
alter table public.followup_feedback
  add constraint followup_feedback_kind_check check (kind in ('not_pending', 'soft_courtesy', 'no_reply'));

create or replace function public.mark_group_answered(p_group_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare
  v_msg  public.messages;
  v_name text;
begin
  if not public.is_active_user() then
    raise exception 'not authorized';
  end if;
  -- a mensagem do cliente que estava sem resposta: o texto fica para a revisão e para o sistema aprender as cortesias
  select m.* into v_msg from public.groups g join public.messages m on m.id = g.pending_message_id
   where g.id = p_group_id and not m.from_team;
  if v_msg.id is not null and nullif(btrim(v_msg.body), '') is not null then
    select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1)) into v_name from public.profiles where id = auth.uid();
    insert into public.followup_feedback (company_id, group_id, message_id, kind, body, norm, created_by, created_by_name)
    values (v_msg.company_id, p_group_id, v_msg.id, 'no_reply', btrim(v_msg.body), public.followup_norm(v_msg.body), auth.uid(), v_name);
  end if;
  update public.groups set pending_since = null, pending_message_id = null, pending_count = 0
   where id = p_group_id;
  update public.alerts set status = 'resolved', resolved_at = now()
   where group_id = p_group_id and type = 'no_response' and status <> 'resolved';
end;
$$;
grant execute on function public.mark_group_answered(uuid) to authenticated;

-- aprende com os dois tipos de dispensa à mão
create or replace function public.followup_learn()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_people integer;
begin
  if new.kind not in ('not_pending', 'no_reply') or new.norm = '' then
    return new;
  end if;
  if cardinality(string_to_array(new.norm, ' ')) > 8 or length(new.norm) > 60 or coalesce(new.body, '') ~ '[?@]|[0-9]|https?:|www\.' then
    return new;
  end if;
  select count(distinct f.created_by) into v_people
    from public.followup_feedback f
   where f.company_id = new.company_id and f.kind in ('not_pending', 'no_reply') and f.norm = new.norm
     and f.reverted_at is null and f.created_at > now() - interval '60 days';
  if v_people >= 2 then
    update public.app_settings s
       set ignore_phrases = array_append(s.ignore_phrases, btrim(new.body))
     where s.company_id = new.company_id
       and not exists (select 1 from unnest(s.ignore_phrases) p where public.followup_norm(p) = new.norm)
       and not exists (select 1 from unnest(s.followup_not_courtesy) p where public.followup_norm(p) = new.norm);
    update public.followup_feedback set learned_at = now()
     where company_id = new.company_id and kind in ('not_pending', 'no_reply') and norm = new.norm and learned_at is null and reverted_at is null;
  end if;
  return new;
end;
$$;
revoke all on function public.followup_learn() from public, anon, authenticated;
