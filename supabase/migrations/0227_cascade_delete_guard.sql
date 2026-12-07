-- =====================================================================
-- Excluir uma conexão de WhatsApp (ou um grupo) dava "Seu setor não tem permissão para responder neste grupo."
--
-- A exclusão apaga em cascata os grupos da conexão e, deles, as mensagens enviadas, demandas e alertas. A trava
-- guard_group_write() (0027/0093) dessas tabelas confere a permissão no grupo, mas o grupo já foi apagado naquele
-- momento: has_group_permission() não o encontra e a trava recusa, desfazendo a exclusão inteira. Agora, numa
-- exclusão cujo grupo já não existe (cascata), a trava deixa passar; o resto da função é o mesmo da 0093.
-- =====================================================================

create or replace function public.guard_group_write()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_group uuid;
  v_perm  text := tg_argv[0];
begin
  if not public.acting_user() then
    return coalesce(new, old);  -- worker / chave de serviço
  end if;
  -- avisos automáticos do sistema ao cliente (demanda registrada/concluída, 0093): não dependem da
  -- permissão de quem registrou ou entregou
  if current_setting('app.system_notice', true) = 'on' then
    return coalesce(new, old);
  end if;

  if not public.can_write() then
    raise exception 'Seu perfil é somente para ver os painéis.' using errcode = '42501';
  end if;

  if tg_table_name = 'groups' then
    -- só administradores mudam o setor do grupo
    if tg_op = 'UPDATE' and new.sector_id is distinct from old.sector_id and not public.is_admin() then
      raise exception 'Só administradores mudam o setor de um grupo.' using errcode = '42501';
    end if;
    v_group := coalesce(new.id, old.id);
  else
    v_group := coalesce(new.group_id, old.group_id);
  end if;

  -- alerta sem grupo: qualquer usuário que pode alterar dados trata
  if v_group is null then
    return coalesce(new, old);
  end if;

  -- exclusão em cascata (0227): ao excluir uma conexão de WhatsApp ou um grupo, o banco apaga o grupo e depois as
  -- mensagens, demandas e alertas dele; quando chega aqui o grupo já não existe e a conferência de permissão falhava
  -- ("Seu setor não tem permissão para responder neste grupo."). A exclusão do grupo já foi autorizada: deixa passar.
  if tg_op = 'DELETE' and not exists (select 1 from public.groups where id = v_group) then
    return old;
  end if;

  -- o responsável marca a própria demanda como entregue, mesmo fora do setor (0063);
  -- só a entrega: responsável, prazo, descrição e tipo continuam iguais
  -- (os campos da demanda só são lidos em gravações de demandas: as outras tabelas não os têm)
  if tg_table_name = 'demands' and tg_op = 'UPDATE' then
    if new.status = 'entregue' and old.status is distinct from 'entregue'
       and new.assignee_id is not distinct from old.assignee_id
       and new.promised_at is not distinct from old.promised_at
       and new.description is not distinct from old.description
       and new.type is not distinct from old.type
       and new.assignee_id = any(public.my_team_member_ids()) then
      return new;
    end if;
  end if;

  if not public.has_group_permission(v_group, v_perm) then
    raise exception '%', case v_perm
      when 'reply' then 'Seu setor não tem permissão para responder neste grupo.'
      when 'demands' then 'Seu setor não tem permissão para gerenciar demandas deste grupo.'
      when 'alerts' then 'Seu setor não tem permissão para tratar alertas deste grupo.'
      else 'Este grupo não pertence ao seu setor.' end
      using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

notify pgrst, 'reload schema';
