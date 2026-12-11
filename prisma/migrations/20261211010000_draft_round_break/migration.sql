-- Pausa entre rodadas do draft (configurável por liga), motivo da pausa e
-- início do cronômetro da vez (depois do anúncio da escolha anterior).

-- AlterTable
ALTER TABLE "leagues" ADD COLUMN "draft_round_break" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "drafts" ADD COLUMN "pause_reason" TEXT,
                     ADD COLUMN "clock_starts_at" TIMESTAMPTZ(6);
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_pause_reason_check"
  CHECK ("pause_reason" IN ('commissioner', 'no_players', 'round_break'));
