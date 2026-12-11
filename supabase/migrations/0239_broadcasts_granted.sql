-- =====================================================================
-- Disparos liberados por pessoa.
--
-- Por padrão os disparos (0150) continuam só do administrador da plataforma. Agora o administrador da empresa pode liberar
-- a tela Disparos para uma pessoa em Configurações › Pessoas (profiles.screen_access, 0192): can_use_broadcasts() vale para
-- o administrador da plataforma e para quem recebeu a liberação '/broadcasts'. Tudo que já usa essa função (campanhas,
-- públicos, opt-outs, gatilhos) passa a respeitar a liberação; o ritmo de envio (Configurações do disparo) segue só do
-- administrador da plataforma, pela tela.
-- =====================================================================

create or replace function public.can_use_broadcasts()
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_active_user() and (public.is_platform_admin() or public.has_screen_access('/broadcasts'))
$$;
revoke all on function public.can_use_broadcasts() from public, anon;
grant execute on function public.can_use_broadcasts() to authenticated;
