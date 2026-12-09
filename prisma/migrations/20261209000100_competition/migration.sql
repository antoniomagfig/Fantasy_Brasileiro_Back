-- Escalação, pontuação e confrontos da fase de liga.
-- As tabelas (lineup_slots, round_lineups, player_round_points,
-- team_round_scores, matchups, standings) já existem desde a migração
-- inicial, com RLS de leitura para os membros da liga. Aqui entram só as
-- colunas da classificação e as restrições que a lógica nova usa.

-- AlterTable
ALTER TABLE "standings" ADD COLUMN     "draws" SMALLINT NOT NULL DEFAULT 0,
ADD COLUMN     "losses" SMALLINT NOT NULL DEFAULT 0,
ADD COLUMN     "played" SMALLINT NOT NULL DEFAULT 0;

-- CreateIndex
CREATE UNIQUE INDEX "matchups_round_id_home_team_id_key" ON "matchups"("round_id", "home_team_id");

-- CreateIndex
CREATE UNIQUE INDEX "matchups_round_id_away_team_id_key" ON "matchups"("round_id", "away_team_id");


-- ===========================================================================
-- Escrito à mão: regras que o Prisma não expressa
-- ===========================================================================

-- Classificação coerente: jogos = vitórias + empates + derrotas.
ALTER TABLE public.standings
  ADD CONSTRAINT standings_non_negative CHECK (
    played >= 0 AND wins >= 0 AND draws >= 0 AND losses >= 0 AND table_points >= 0
  ),
  ADD CONSTRAINT standings_played_sum CHECK (played = wins + draws + losses);

-- Folga (away_team_id nulo) não tem pontos do visitante nem vencedor.
ALTER TABLE public.matchups
  ADD CONSTRAINT matchups_bye_shape CHECK (
    away_team_id IS NOT NULL OR (away_points IS NULL AND winner_team_id IS NULL)
  );

-- Substituições automáticas guardadas como lista [{out, in}].
ALTER TABLE public.team_round_scores
  ADD CONSTRAINT team_round_scores_subs_array CHECK (jsonb_typeof(subs) = 'array');

-- Um time não pode ser mandante num confronto e visitante em outro na
-- mesma rodada (os dois índices únicos acima cobrem o resto).
CREATE FUNCTION public.matchups_one_per_round() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.matchups m
     WHERE m.round_id = NEW.round_id AND m.id <> NEW.id
       AND (m.home_team_id IN (NEW.home_team_id, NEW.away_team_id)
            OR m.away_team_id IN (NEW.home_team_id, NEW.away_team_id))
  ) THEN
    RAISE EXCEPTION 'time com dois confrontos na mesma rodada'
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER matchups_one_per_round BEFORE INSERT OR UPDATE OF round_id, home_team_id, away_team_id
  ON public.matchups FOR EACH ROW EXECUTE FUNCTION public.matchups_one_per_round();

-- Job da trava e fechamento: rodadas em andamento.
CREATE INDEX rounds_in_progress_idx ON public.rounds (season_id, number)
  WHERE status IN ('locked', 'live');
