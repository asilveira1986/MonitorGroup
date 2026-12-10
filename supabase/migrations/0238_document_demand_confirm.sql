-- =====================================================================
-- Demanda de documento só abre com confirmação. O worker deixa a proposta em messages.doc_ai->'demand_proposal'
-- (descrição, tipo, prazo, status 'pending'); a equipe vê uma tela com o que é o documento, o prazo e a ação e
-- confirma (cria a demanda, origem 'document') ou dispensa.
-- =====================================================================

create or replace function public.confirm_document_demand(
  p_message_id uuid,
  p_description text default null,
  p_promised_at timestamptz default null,
  p_actor text default null
) returns public.demands
language plpgsql security definer set search_path = public as $$
declare
  v_msg  public.messages%rowtype;
  v_prop jsonb;
  v_d    public.demands%rowtype;
begin
  if not public.can_manage_demands() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  select m.* into v_msg from public.messages m
   join public.groups g on g.id = m.group_id
   where m.id = p_message_id and g.company_id = public.current_company_id();
  if not found then raise exception 'Mensagem não encontrada'; end if;
  v_prop := v_msg.doc_ai -> 'demand_proposal';
  if v_prop is null then raise exception 'Este documento não tem demanda proposta'; end if;

  v_d := public.create_demand(
    v_msg.group_id,
    coalesce(nullif(trim(p_description), ''), v_prop ->> 'description'),
    p_message_id,
    v_prop ->> 'type',
    null,
    coalesce(p_promised_at, (v_prop ->> 'promised_at')::timestamptz),
    'document',
    coalesce(p_actor, 'Confirmada pela equipe (documento)')
  );
  update public.messages
     set doc_ai = jsonb_set(doc_ai, '{demand_proposal,status}', '"confirmed"')
   where id = p_message_id;
  return v_d;
end;
$$;

create or replace function public.dismiss_document_demand(p_message_id uuid)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.can_manage_demands() then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update public.messages m
     set doc_ai = jsonb_set(m.doc_ai, '{demand_proposal,status}', '"dismissed"')
   where m.id = p_message_id
     and m.doc_ai -> 'demand_proposal' is not null
     and exists (select 1 from public.groups g where g.id = m.group_id and g.company_id = public.current_company_id());
end;
$$;

revoke all on function public.confirm_document_demand(uuid, text, timestamptz, text) from public, anon;
revoke all on function public.dismiss_document_demand(uuid) from public, anon;
grant execute on function public.confirm_document_demand(uuid, text, timestamptz, text) to authenticated;
grant execute on function public.dismiss_document_demand(uuid) to authenticated;

notify pgrst, 'reload schema';
