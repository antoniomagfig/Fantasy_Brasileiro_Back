-- Mata-mata: chaveamento nos confrontos, campeão na liga e regras de
-- elenco por fase. Os confrontos do mata-mata usam a tabela matchups com
-- stage quarter/semi/final (enum já existe desde a migração inicial).

-- AlterTable
ALTER TABLE "leagues" ADD COLUMN     "champion_team_id" UUID,
ADD COLUMN     "finished_at" TIMESTAMPTZ(6);

-- AlterTable
ALTER TABLE "matchups" ADD COLUMN     "away_seed" SMALLINT,
ADD COLUMN     "bracket_slot" SMALLINT,
ADD COLUMN     "home_seed" SMALLINT;

-- AddForeignKey
ALTER TABLE "leagues" ADD CONSTRAINT "leagues_champion_team_id_fkey" FOREIGN KEY ("champion_team_id") REFERENCES "teams"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ===========================================================================
-- Escrito à mão: regras que o Prisma não expressa
-- ===========================================================================

-- Fase de liga sem seed nem chave; mata-mata sempre com os dois lados,
-- seeds e posição na chave, e o mandante é a melhor campanha.
ALTER TABLE public.matchups
  ADD CONSTRAINT matchups_playoff_shape CHECK (
    (stage = 'league' AND home_seed IS NULL AND away_seed IS NULL AND bracket_slot IS NULL)
    OR (stage <> 'league' AND away_team_id IS NOT NULL
        AND home_seed >= 1 AND away_seed > home_seed AND bracket_slot >= 1)
  );

-- Uma posição na chave por fase.
CREATE UNIQUE INDEX matchups_bracket_slot_key ON public.matchups (league_id, stage, bracket_slot)
  WHERE stage <> 'league';

-- Campeão só em liga terminada, com a data do fim.
ALTER TABLE public.leagues
  ADD CONSTRAINT leagues_champion_when_finished CHECK (
    champion_team_id IS NULL OR (status = 'finished' AND finished_at IS NOT NULL)
  );

-- Campeão é um time da própria liga.
CREATE FUNCTION public.leagues_champion_in_league() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.champion_team_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.teams t
     WHERE t.id = NEW.champion_team_id AND t.league_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'campeão não é time da liga' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER leagues_champion_in_league BEFORE INSERT OR UPDATE OF champion_team_id
  ON public.leagues FOR EACH ROW EXECUTE FUNCTION public.leagues_champion_in_league();

-- Elenco por fase (especificação): trocas só na fase de liga; no mata-mata
-- quem está vivo dispensa e contrata; eliminado fica congelado; liga
-- terminada não mexe. A API confere antes (rosterMoveProblem); isto é a
-- última defesa. ERRCODE 55000 (estado não permite) vira 409 na API.
CREATE FUNCTION public.roster_moves_by_phase() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_status public.league_status;
  v_eliminated timestamptz;
BEGIN
  IF NEW.type NOT IN ('add', 'drop', 'trade_in', 'trade_out') THEN
    RETURN NEW;
  END IF;
  SELECT l.status, t.eliminated_at INTO v_status, v_eliminated
    FROM public.teams t JOIN public.leagues l ON l.id = t.league_id
   WHERE t.id = NEW.team_id;
  IF v_status NOT IN ('regular', 'playoffs') THEN
    RAISE EXCEPTION 'liga fora de andamento: elenco não muda'
      USING ERRCODE = '55000';
  END IF;
  IF v_eliminated IS NOT NULL THEN
    RAISE EXCEPTION 'time eliminado está congelado' USING ERRCODE = '55000';
  END IF;
  IF NEW.type IN ('trade_in', 'trade_out') AND v_status <> 'regular' THEN
    RAISE EXCEPTION 'trocas só na fase de liga' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER roster_moves_by_phase BEFORE INSERT ON public.roster_transactions
  FOR EACH ROW EXECUTE FUNCTION public.roster_moves_by_phase();

-- Proposta nova ou aceite de troca só na fase de liga.
CREATE FUNCTION public.trades_only_in_league_phase() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.status = 'pending')
     OR (TG_OP = 'UPDATE' AND NEW.status = 'accepted' AND OLD.status <> 'accepted') THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.leagues l
       WHERE l.id = NEW.league_id AND l.status = 'regular'
    ) THEN
      RAISE EXCEPTION 'trocas só na fase de liga' USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trades_only_in_league_phase BEFORE INSERT OR UPDATE OF status
  ON public.trades FOR EACH ROW EXECUTE FUNCTION public.trades_only_in_league_phase();
