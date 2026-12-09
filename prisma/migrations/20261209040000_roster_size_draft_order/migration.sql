-- Tamanho do elenco configurável (15 a 18), fim do limite de contratações
-- por rodada (free agents ilimitados), sorteio da ordem do draft antes do
-- início, "Estou pronto" na sala de espera e escudo dos clubes.

-- AlterTable
ALTER TABLE "leagues" DROP COLUMN "fa_adds_per_round",
ADD COLUMN     "roster_size" SMALLINT NOT NULL DEFAULT 18;

-- AlterTable
ALTER TABLE "clubs" ADD COLUMN     "badge_url" TEXT;

-- AlterTable
ALTER TABLE "drafts" ADD COLUMN     "order_drawn_at" TIMESTAMPTZ(6);

-- AlterTable
ALTER TABLE "teams" ADD COLUMN     "draft_ready_at" TIMESTAMPTZ(6);


-- ===========================================================================
-- Escrito à mão: regras que o Prisma não expressa
-- ===========================================================================

-- 11 titulares + 4 a 7 reservas.
ALTER TABLE public.leagues
  ADD CONSTRAINT leagues_roster_size_range CHECK (roster_size BETWEEN 15 AND 18);

-- Draft de 4 a 12 times com 15 a 18 escolhas cada: 60 a 216.
ALTER TABLE public.drafts DROP CONSTRAINT drafts_total_picks_range;
ALTER TABLE public.drafts
  ADD CONSTRAINT drafts_total_picks_range CHECK (total_picks BETWEEN 60 AND 216);

-- Ligas que já sortearam a ordem (draft em andamento ou terminado) ficam
-- marcadas como sorteadas no início do draft.
UPDATE public.drafts
   SET order_drawn_at = started_at
 WHERE started_at IS NOT NULL AND order_drawn_at IS NULL;

-- O elenco nunca passa do tamanho da liga: slot_no vai de 1 a roster_size
-- e (team_id, slot_no) já é único. O check fixo de 1 a 18 continua como
-- teto absoluto.
CREATE FUNCTION public.roster_slot_within_size() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE
  v_size smallint;
BEGIN
  SELECT roster_size INTO v_size FROM public.leagues WHERE id = NEW.league_id;
  IF NEW.slot_no > v_size THEN
    RAISE EXCEPTION 'elenco cheio: a liga permite % jogadores', v_size
      USING ERRCODE = 'check_violation',
            CONSTRAINT = 'roster_slots_within_league_size';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER roster_slot_within_size
  BEFORE INSERT OR UPDATE OF slot_no, league_id ON public.roster_slots
  FOR EACH ROW EXECUTE FUNCTION public.roster_slot_within_size();

-- O tamanho do elenco só muda antes do draft (a API confere; o banco também).
CREATE FUNCTION public.league_roster_size_frozen() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.roster_size <> OLD.roster_size AND OLD.status <> 'setup' THEN
    RAISE EXCEPTION 'o tamanho do elenco só muda antes do draft'
      USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER league_roster_size_frozen
  BEFORE UPDATE OF roster_size ON public.leagues
  FOR EACH ROW EXECUTE FUNCTION public.league_roster_size_frozen();

-- Presença ("quem está online" na sala do draft): o cliente dá track() no
-- canal privado draft:{league_id}, e o Realtime exige política de INSERT.
-- Só presença: broadcast continua saindo só do banco (realtime.send).
create policy "fantasy: membros marcam presença" on realtime.messages
  for insert to authenticated
  with check (
    realtime.messages.extension = 'presence'
    and public.can_read_topic((select realtime.topic()))
  );
