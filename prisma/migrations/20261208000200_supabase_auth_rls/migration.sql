-- Integração com o Supabase: perfil ligado ao Auth, RLS e Realtime.
--
-- O app (papel authenticated) só lê. Toda escrita passa pelo NestJS, que
-- conecta direto no Postgres e ignora a RLS; por isso o NestJS confere dono
-- do time e comissário em cada rota.

-- ---------------------------------------------------------------------------
-- Compatibilidade fora do Supabase.
-- No Supabase, auth.users, auth.uid(), realtime.messages e os papéis anon,
-- authenticated e service_role já existem, e este bloco não faz nada. Num
-- Postgres comum (banco sombra do `prisma migrate dev`, testes, CI) ele cria
-- imitações mínimas para as migrações aplicarem.
-- ---------------------------------------------------------------------------
DO $compat$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN NOINHERIT BYPASSRLS;
  END IF;

  IF to_regclass('auth.users') IS NULL THEN
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE TABLE auth.users (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      email text,
      raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    -- Igual ao Supabase: lê o sub das claims do JWT da requisição.
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
      SELECT nullif(coalesce(
        current_setting('request.jwt.claim.sub', true),
        current_setting('request.jwt.claims', true)::jsonb ->> 'sub'
      ), '')::uuid;
    $f$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
  END IF;

  IF to_regclass('realtime.messages') IS NULL THEN
    CREATE SCHEMA IF NOT EXISTS realtime;
    CREATE TABLE realtime.messages (
      id bigserial PRIMARY KEY,
      topic text NOT NULL,
      extension text NOT NULL DEFAULT 'broadcast',
      payload jsonb,
      event text,
      private boolean DEFAULT true,
      inserted_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS $f$
      SELECT nullif(current_setting('realtime.topic', true), '');
    $f$;
    GRANT USAGE ON SCHEMA realtime TO anon, authenticated, service_role;
    GRANT EXECUTE ON FUNCTION realtime.topic() TO anon, authenticated, service_role;
    GRANT SELECT ON realtime.messages TO authenticated;
  END IF;

  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
END;
$compat$;

-- ---------------------------------------------------------------------------
-- Perfil ligado ao Supabase Auth
-- ---------------------------------------------------------------------------

-- Sem FK de profiles.id para auth.users: o Prisma não aceita FK entre
-- schemas sem gerenciar o schema auth (erro P4002 no migrate dev). O vínculo
-- fica com dois triggers: cria o perfil no cadastro e apaga na exclusão.

-- Cria o perfil no cadastro.
CREATE FUNCTION public.handle_new_user() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name)
  VALUES (
    NEW.id,
    left(coalesce(
      nullif(trim(NEW.raw_user_meta_data ->> 'display_name'), ''),
      nullif(trim(NEW.raw_user_meta_data ->> 'name'), ''),
      nullif(split_part(coalesce(NEW.email, ''), '@', 1), ''),
      'Jogador'
    ), 40)
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

-- Apaga o perfil quando a conta é excluída no Supabase Auth: tokens somem,
-- times ficam sem dono (abandonados). Comissário de liga não pode ser
-- apagado (FK restrict em leagues), então a exclusão da conta falha até a
-- liga ter outro comissário.
CREATE FUNCTION public.handle_deleted_user() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.profiles WHERE id = OLD.id;
  RETURN OLD;
END;
$$;
CREATE TRIGGER on_auth_user_deleted AFTER DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_deleted_user();
REVOKE EXECUTE ON FUNCTION public.handle_deleted_user() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Funções auxiliares. security definer para consultar teams sem passar pela
-- RLS de teams (que usa estas mesmas funções), evitando recursão.
-- ---------------------------------------------------------------------------

create function public.is_league_member(p_league_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.teams t
    where t.league_id = p_league_id and t.owner_id = (select auth.uid())
  ) or exists (
    select 1 from public.leagues l
    where l.id = p_league_id and l.commissioner_id = (select auth.uid())
  );
$$;

create function public.is_team_owner(p_team_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.teams t
    where t.id = p_team_id and t.owner_id = (select auth.uid())
  );
$$;

-- O usuário divide alguma liga com este perfil?
create function public.shares_league_with(p_profile_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.teams mine
    join public.teams theirs on theirs.league_id = mine.league_id
    where mine.owner_id = (select auth.uid()) and theirs.owner_id = p_profile_id
  ) or exists (
    select 1
    from public.leagues l
    join public.teams t on t.league_id = l.id
    where (l.commissioner_id = (select auth.uid()) and t.owner_id = p_profile_id)
       or (l.commissioner_id = p_profile_id and t.owner_id = (select auth.uid()))
  );
$$;

-- Canais privados do Realtime: draft:{league}, league:{league},
-- live:{league}:{round} para membros; team:{team} só para o dono.
create function public.can_read_topic(p_topic text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_kind text := split_part(p_topic, ':', 1);
  v_id text := split_part(p_topic, ':', 2);
begin
  if v_id !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return false;
  end if;
  if v_kind in ('draft', 'league', 'live') then
    return public.is_league_member(v_id::uuid);
  elsif v_kind = 'team' then
    return public.is_team_owner(v_id::uuid);
  end if;
  return false;
end;
$$;

revoke execute on function public.is_league_member(uuid) from public, anon;
revoke execute on function public.is_team_owner(uuid) from public, anon;
revoke execute on function public.shares_league_with(uuid) from public, anon;
revoke execute on function public.can_read_topic(text) from public, anon;
grant execute on function public.is_league_member(uuid) to authenticated, service_role;
grant execute on function public.is_team_owner(uuid) to authenticated, service_role;
grant execute on function public.shares_league_with(uuid) to authenticated, service_role;
grant execute on function public.can_read_topic(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Privilégios: o Supabase dá tudo a anon e authenticated por padrão.
-- Aqui o app só lê, e anon não lê nada.
-- ---------------------------------------------------------------------------

revoke all on all tables in schema public from anon;
revoke insert, update, delete, truncate, references, trigger
  on all tables in schema public from authenticated;
grant select on all tables in schema public to authenticated;

-- ---------------------------------------------------------------------------
-- RLS em todas as tabelas
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.push_tokens enable row level security;
alter table public.idempotency_keys enable row level security;
alter table public.seasons enable row level security;
alter table public.rounds enable row level security;
alter table public.clubs enable row level security;
alter table public.players enable row level security;
alter table public.matches enable row level security;
alter table public.scout_types enable row level security;
alter table public.player_match_appearances enable row level security;
alter table public.player_match_scouts enable row level security;
alter table public.provider_refs enable row level security;
alter table public.leagues enable row level security;
alter table public.league_scoring enable row level security;
alter table public.teams enable row level security;
alter table public.drafts enable row level security;
alter table public.draft_picks enable row level security;
alter table public.draft_queue enable row level security;
alter table public.roster_slots enable row level security;
alter table public.player_blocks enable row level security;
alter table public.trades enable row level security;
alter table public.trade_items enable row level security;
alter table public.roster_transactions enable row level security;
alter table public.lineup_slots enable row level security;
alter table public.round_lineups enable row level security;
alter table public.player_round_points enable row level security;
alter table public.team_round_scores enable row level security;
alter table public.matchups enable row level security;
alter table public.standings enable row level security;

-- provider_refs e idempotency_keys: RLS ligada e nenhuma política = ninguém lê.

-- Dados esportivos: qualquer usuário logado.
create policy "logado lê" on public.seasons for select to authenticated using (true);
create policy "logado lê" on public.rounds for select to authenticated using (true);
create policy "logado lê" on public.clubs for select to authenticated using (true);
create policy "logado lê" on public.players for select to authenticated using (true);
create policy "logado lê" on public.matches for select to authenticated using (true);
create policy "logado lê" on public.scout_types for select to authenticated using (true);
create policy "logado lê" on public.player_match_appearances for select to authenticated using (true);
create policy "logado lê" on public.player_match_scouts for select to authenticated using (true);

-- Perfis: o próprio e os de quem divide liga.
create policy "próprio ou colega de liga" on public.profiles for select to authenticated
  using (id = (select auth.uid()) or public.shares_league_with(id));

create policy "só os próprios" on public.push_tokens for select to authenticated
  using (user_id = (select auth.uid()));

-- Tabelas da liga: membros.
create policy "membros da liga" on public.leagues for select to authenticated
  using (public.is_league_member(id));
create policy "membros da liga" on public.league_scoring for select to authenticated
  using (public.is_league_member(league_id));
create policy "membros da liga" on public.teams for select to authenticated
  using (public.is_league_member(league_id));
create policy "membros da liga" on public.drafts for select to authenticated
  using (public.is_league_member(league_id));
create policy "membros da liga" on public.draft_picks for select to authenticated
  using (public.is_league_member(league_id));
create policy "membros da liga" on public.roster_slots for select to authenticated
  using (public.is_league_member(league_id));
create policy "membros da liga" on public.player_blocks for select to authenticated
  using (public.is_league_member(league_id));
create policy "membros da liga" on public.roster_transactions for select to authenticated
  using (public.is_league_member(league_id));
-- A escalação é pública dentro da liga (S).
create policy "membros da liga" on public.lineup_slots for select to authenticated
  using (public.is_league_member(league_id));
create policy "membros da liga" on public.round_lineups for select to authenticated
  using (public.is_league_member(league_id));
create policy "membros da liga" on public.player_round_points for select to authenticated
  using (public.is_league_member(league_id));
create policy "membros da liga" on public.team_round_scores for select to authenticated
  using (public.is_league_member(league_id));
create policy "membros da liga" on public.matchups for select to authenticated
  using (public.is_league_member(league_id));
create policy "membros da liga" on public.standings for select to authenticated
  using (public.is_league_member(league_id));

-- Fila do draft: só o dono do time.
create policy "dono do time" on public.draft_queue for select to authenticated
  using (public.is_team_owner(team_id));

-- Trocas: os dois times enquanto pendente; a liga toda depois de aceita (S).
create policy "envolvidos ou aceita" on public.trades for select to authenticated
  using (
    public.is_league_member(league_id)
    and (
      status = 'accepted'
      or public.is_team_owner(proposer_team_id)
      or public.is_team_owner(receiver_team_id)
    )
  );
-- A subconsulta passa pela RLS de trades.
create policy "segue a troca" on public.trade_items for select to authenticated
  using (exists (select 1 from public.trades t where t.id = trade_id));

-- ---------------------------------------------------------------------------
-- Realtime: canais privados autorizados por RLS em realtime.messages.
-- O cliente só escuta (select); quem publica é o banco, via trigger.
-- ---------------------------------------------------------------------------

create policy "fantasy: membros escutam a liga" on realtime.messages
  for select to authenticated
  using (public.can_read_topic((select realtime.topic())));
