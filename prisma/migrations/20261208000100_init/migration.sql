-- Fantasy Brasileirão: esquema inicial.
-- A primeira parte foi gerada pelo Prisma a partir de prisma/schema.prisma
-- (prisma migrate diff --from-empty). A segunda, no fim do arquivo, tem o que
-- o Prisma não expressa: checks, índices parciais, funções e triggers.

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "league_status" AS ENUM ('setup', 'drafting', 'regular', 'playoffs', 'finished');

-- CreateEnum
CREATE TYPE "playoff_format" AS ENUM ('semi', 'quarters');

-- CreateEnum
CREATE TYPE "round_status" AS ENUM ('scheduled', 'locked', 'live', 'closed', 'settled');

-- CreateEnum
CREATE TYPE "match_status" AS ENUM ('scheduled', 'live', 'finished', 'postponed');

-- CreateEnum
CREATE TYPE "player_position" AS ENUM ('GOL', 'ZAG', 'LAT', 'MEI', 'ATA');

-- CreateEnum
CREATE TYPE "player_status" AS ENUM ('active', 'doubtful', 'injured', 'suspended', 'left');

-- CreateEnum
CREATE TYPE "formation" AS ENUM ('3-4-3', '3-5-2', '4-3-3', '4-4-2', '4-5-1', '5-3-2', '5-4-1');

-- CreateEnum
CREATE TYPE "draft_status" AS ENUM ('scheduled', 'live', 'paused', 'done');

-- CreateEnum
CREATE TYPE "pick_source" AS ENUM ('user', 'auto');

-- CreateEnum
CREATE TYPE "acquisition_type" AS ENUM ('draft', 'free_agency', 'trade');

-- CreateEnum
CREATE TYPE "transaction_type" AS ENUM ('draft', 'add', 'drop', 'trade_in', 'trade_out', 'commissioner');

-- CreateEnum
CREATE TYPE "lineup_role" AS ENUM ('starter', 'bench');

-- CreateEnum
CREATE TYPE "score_status" AS ENUM ('partial', 'final');

-- CreateEnum
CREATE TYPE "matchup_stage" AS ENUM ('league', 'quarter', 'semi', 'final');

-- CreateEnum
CREATE TYPE "matchup_status" AS ENUM ('scheduled', 'live', 'final');

-- CreateEnum
CREATE TYPE "trade_status" AS ENUM ('pending', 'accepted', 'rejected', 'cancelled', 'invalidated', 'expired');

-- CreateEnum
CREATE TYPE "provider_entity" AS ENUM ('season', 'round', 'club', 'player', 'match');

-- CreateEnum
CREATE TYPE "push_platform" AS ENUM ('ios', 'android', 'web');

-- CreateTable
CREATE TABLE "profiles" (
    "id" UUID NOT NULL,
    "display_name" TEXT NOT NULL,
    "avatar_url" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "push_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "expo_token" TEXT NOT NULL,
    "platform" "push_platform" NOT NULL,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "response_status" SMALLINT NOT NULL,
    "response" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seasons" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "year" SMALLINT NOT NULL,
    "provider" TEXT NOT NULL,
    "is_current" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seasons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rounds" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "season_id" UUID NOT NULL,
    "number" SMALLINT NOT NULL,
    "status" "round_status" NOT NULL DEFAULT 'scheduled',
    "locks_at" TIMESTAMPTZ(6),
    "closed_at" TIMESTAMPTZ(6),
    "fa_opens_at" TIMESTAMPTZ(6),
    "settles_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rounds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clubs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "season_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "short_name" TEXT NOT NULL,
    "slug" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clubs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "players" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "season_id" UUID NOT NULL,
    "club_id" UUID,
    "name" TEXT NOT NULL,
    "full_name" TEXT,
    "position" "player_position" NOT NULL,
    "status" "player_status" NOT NULL DEFAULT 'active',
    "games_played" SMALLINT NOT NULL DEFAULT 0,
    "prev_season_points" DECIMAL(7,2) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "players_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "matches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "season_id" UUID NOT NULL,
    "round_id" UUID NOT NULL,
    "home_club_id" UUID NOT NULL,
    "away_club_id" UUID NOT NULL,
    "kickoff_at" TIMESTAMPTZ(6),
    "status" "match_status" NOT NULL DEFAULT 'scheduled',
    "home_score" SMALLINT,
    "away_score" SMALLINT,
    "venue" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "matches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scout_types" (
    "code" TEXT NOT NULL,
    "short_code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "default_points" DECIMAL(5,2) NOT NULL,
    "positions" "player_position"[],
    "sort_order" SMALLINT NOT NULL DEFAULT 0,

    CONSTRAINT "scout_types_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "player_match_appearances" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "match_id" UUID NOT NULL,
    "player_id" UUID NOT NULL,
    "club_id" UUID,
    "played" BOOLEAN NOT NULL,
    "minutes" SMALLINT,
    "unmapped_scouts" JSONB NOT NULL DEFAULT '{}',
    "source_updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "player_match_appearances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "player_match_scouts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "match_id" UUID NOT NULL,
    "player_id" UUID NOT NULL,
    "scout_code" TEXT NOT NULL,
    "qty" SMALLINT NOT NULL,
    "source_updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "player_match_scouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_refs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "entity" "provider_entity" NOT NULL,
    "internal_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_refs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "leagues" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" TEXT NOT NULL,
    "season_id" UUID NOT NULL,
    "commissioner_id" UUID NOT NULL,
    "status" "league_status" NOT NULL DEFAULT 'setup',
    "size" SMALLINT NOT NULL DEFAULT 10,
    "start_round" SMALLINT NOT NULL,
    "playoff_format" "playoff_format" NOT NULL DEFAULT 'semi',
    "pick_seconds" SMALLINT NOT NULL DEFAULT 30,
    "fa_adds_per_round" SMALLINT NOT NULL DEFAULT 3,
    "invite_code" TEXT NOT NULL,
    "tiebreak_seed" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "leagues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "league_scoring" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "scout_code" TEXT NOT NULL,
    "points" DECIMAL(5,2) NOT NULL,

    CONSTRAINT "league_scoring_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "teams" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "owner_id" UUID,
    "name" TEXT NOT NULL,
    "draft_slot" SMALLINT,
    "auto_draft" BOOLEAN NOT NULL DEFAULT false,
    "formation" "formation" NOT NULL DEFAULT '4-3-3',
    "eliminated_at" TIMESTAMPTZ(6),
    "lineup_version" INTEGER NOT NULL DEFAULT 0,
    "handover_code" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "teams_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drafts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "status" "draft_status" NOT NULL DEFAULT 'scheduled',
    "scheduled_at" TIMESTAMPTZ(6),
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),
    "current_pick_no" INTEGER NOT NULL DEFAULT 1,
    "pick_deadline" TIMESTAMPTZ(6),
    "paused_remaining_ms" INTEGER,
    "total_picks" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "drafts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "draft_picks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "draft_id" UUID NOT NULL,
    "league_id" UUID NOT NULL,
    "pick_no" INTEGER NOT NULL,
    "round" SMALLINT NOT NULL,
    "team_id" UUID NOT NULL,
    "player_id" UUID NOT NULL,
    "made_by" "pick_source" NOT NULL,
    "picked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "draft_picks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "draft_queue" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "player_id" UUID NOT NULL,
    "rank" SMALLINT NOT NULL,

    CONSTRAINT "draft_queue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roster_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "player_id" UUID NOT NULL,
    "slot_no" SMALLINT NOT NULL,
    "acquired_via" "acquisition_type" NOT NULL,
    "acquired_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roster_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "player_blocks" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "player_id" UUID NOT NULL,
    "blocked_until" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "player_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roster_transactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "player_id" UUID NOT NULL,
    "type" "transaction_type" NOT NULL,
    "round_id" UUID,
    "trade_id" UUID,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roster_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lineup_slots" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "player_id" UUID NOT NULL,
    "role" "lineup_role" NOT NULL,

    CONSTRAINT "lineup_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "round_lineups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "round_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "player_id" UUID NOT NULL,
    "role" "lineup_role" NOT NULL,
    "position" "player_position" NOT NULL,
    "formation" "formation" NOT NULL,
    "subbed_in_for" UUID,

    CONSTRAINT "round_lineups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "player_round_points" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "round_id" UUID NOT NULL,
    "player_id" UUID NOT NULL,
    "points" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "played" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "player_round_points_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "team_round_scores" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "round_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "points" DECIMAL(7,2) NOT NULL DEFAULT 0,
    "status" "score_status" NOT NULL DEFAULT 'partial',
    "subs" JSONB NOT NULL DEFAULT '[]',
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "team_round_scores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "matchups" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "round_id" UUID NOT NULL,
    "stage" "matchup_stage" NOT NULL,
    "home_team_id" UUID NOT NULL,
    "away_team_id" UUID,
    "home_points" DECIMAL(7,2),
    "away_points" DECIMAL(7,2),
    "winner_team_id" UUID,
    "status" "matchup_status" NOT NULL DEFAULT 'scheduled',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "matchups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "standings" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "team_id" UUID NOT NULL,
    "wins" SMALLINT NOT NULL DEFAULT 0,
    "table_points" SMALLINT NOT NULL DEFAULT 0,
    "fantasy_points" DECIMAL(8,2) NOT NULL DEFAULT 0,
    "h2h_rank" SMALLINT,
    "position" SMALLINT,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "standings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trades" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "league_id" UUID NOT NULL,
    "proposer_team_id" UUID NOT NULL,
    "receiver_team_id" UUID NOT NULL,
    "status" "trade_status" NOT NULL DEFAULT 'pending',
    "message" TEXT,
    "responded_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trades_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trade_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "trade_id" UUID NOT NULL,
    "league_id" UUID NOT NULL,
    "player_id" UUID NOT NULL,
    "from_team_id" UUID NOT NULL,

    CONSTRAINT "trade_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "push_tokens_expo_token_key" ON "push_tokens"("expo_token");

-- CreateIndex
CREATE INDEX "push_tokens_user_id_idx" ON "push_tokens"("user_id");

-- CreateIndex
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_user_id_key_endpoint_key" ON "idempotency_keys"("user_id", "key", "endpoint");

-- CreateIndex
CREATE UNIQUE INDEX "seasons_year_key" ON "seasons"("year");

-- CreateIndex
CREATE UNIQUE INDEX "rounds_season_id_number_key" ON "rounds"("season_id", "number");

-- CreateIndex
CREATE INDEX "clubs_season_id_idx" ON "clubs"("season_id");

-- CreateIndex
CREATE INDEX "players_season_id_position_idx" ON "players"("season_id", "position");

-- CreateIndex
CREATE INDEX "players_club_id_idx" ON "players"("club_id");

-- CreateIndex
CREATE INDEX "players_season_id_prev_season_points_idx" ON "players"("season_id", "prev_season_points" DESC);

-- CreateIndex
CREATE INDEX "matches_round_id_idx" ON "matches"("round_id");

-- CreateIndex
CREATE INDEX "matches_home_club_id_idx" ON "matches"("home_club_id");

-- CreateIndex
CREATE INDEX "matches_away_club_id_idx" ON "matches"("away_club_id");

-- CreateIndex
CREATE UNIQUE INDEX "scout_types_short_code_key" ON "scout_types"("short_code");

-- CreateIndex
CREATE INDEX "player_match_appearances_player_id_idx" ON "player_match_appearances"("player_id");

-- CreateIndex
CREATE UNIQUE INDEX "player_match_appearances_match_id_player_id_key" ON "player_match_appearances"("match_id", "player_id");

-- CreateIndex
CREATE INDEX "player_match_scouts_player_id_idx" ON "player_match_scouts"("player_id");

-- CreateIndex
CREATE UNIQUE INDEX "player_match_scouts_match_id_player_id_scout_code_key" ON "player_match_scouts"("match_id", "player_id", "scout_code");

-- CreateIndex
CREATE UNIQUE INDEX "provider_refs_provider_entity_external_id_key" ON "provider_refs"("provider", "entity", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "provider_refs_provider_entity_internal_id_key" ON "provider_refs"("provider", "entity", "internal_id");

-- CreateIndex
CREATE UNIQUE INDEX "leagues_invite_code_key" ON "leagues"("invite_code");

-- CreateIndex
CREATE INDEX "leagues_commissioner_id_idx" ON "leagues"("commissioner_id");

-- CreateIndex
CREATE INDEX "leagues_season_id_idx" ON "leagues"("season_id");

-- CreateIndex
CREATE UNIQUE INDEX "league_scoring_league_id_scout_code_key" ON "league_scoring"("league_id", "scout_code");

-- CreateIndex
CREATE UNIQUE INDEX "teams_handover_code_key" ON "teams"("handover_code");

-- CreateIndex
CREATE INDEX "teams_owner_id_league_id_idx" ON "teams"("owner_id", "league_id");

-- CreateIndex
CREATE UNIQUE INDEX "teams_id_league_id_key" ON "teams"("id", "league_id");

-- CreateIndex
CREATE UNIQUE INDEX "teams_league_id_owner_id_key" ON "teams"("league_id", "owner_id");

-- CreateIndex
CREATE UNIQUE INDEX "teams_league_id_draft_slot_key" ON "teams"("league_id", "draft_slot");

-- CreateIndex
CREATE UNIQUE INDEX "drafts_league_id_key" ON "drafts"("league_id");

-- CreateIndex
CREATE INDEX "draft_picks_league_id_idx" ON "draft_picks"("league_id");

-- CreateIndex
CREATE UNIQUE INDEX "draft_picks_draft_id_pick_no_key" ON "draft_picks"("draft_id", "pick_no");

-- CreateIndex
CREATE UNIQUE INDEX "draft_picks_draft_id_player_id_key" ON "draft_picks"("draft_id", "player_id");

-- CreateIndex
CREATE UNIQUE INDEX "draft_queue_team_id_player_id_key" ON "draft_queue"("team_id", "player_id");

-- CreateIndex
CREATE UNIQUE INDEX "draft_queue_team_id_rank_key" ON "draft_queue"("team_id", "rank");

-- CreateIndex
CREATE UNIQUE INDEX "roster_slots_league_id_player_id_key" ON "roster_slots"("league_id", "player_id");

-- CreateIndex
CREATE UNIQUE INDEX "roster_slots_team_id_slot_no_key" ON "roster_slots"("team_id", "slot_no");

-- CreateIndex
CREATE UNIQUE INDEX "roster_slots_team_id_player_id_key" ON "roster_slots"("team_id", "player_id");

-- CreateIndex
CREATE UNIQUE INDEX "player_blocks_league_id_player_id_key" ON "player_blocks"("league_id", "player_id");

-- CreateIndex
CREATE INDEX "roster_transactions_league_id_created_at_idx" ON "roster_transactions"("league_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "lineup_slots_league_id_idx" ON "lineup_slots"("league_id");

-- CreateIndex
CREATE UNIQUE INDEX "lineup_slots_team_id_player_id_key" ON "lineup_slots"("team_id", "player_id");

-- CreateIndex
CREATE INDEX "round_lineups_league_id_round_id_idx" ON "round_lineups"("league_id", "round_id");

-- CreateIndex
CREATE UNIQUE INDEX "round_lineups_round_id_team_id_player_id_key" ON "round_lineups"("round_id", "team_id", "player_id");

-- CreateIndex
CREATE UNIQUE INDEX "player_round_points_league_id_round_id_player_id_key" ON "player_round_points"("league_id", "round_id", "player_id");

-- CreateIndex
CREATE INDEX "team_round_scores_league_id_round_id_idx" ON "team_round_scores"("league_id", "round_id");

-- CreateIndex
CREATE UNIQUE INDEX "team_round_scores_team_id_round_id_key" ON "team_round_scores"("team_id", "round_id");

-- CreateIndex
CREATE INDEX "matchups_league_id_round_id_idx" ON "matchups"("league_id", "round_id");

-- CreateIndex
CREATE UNIQUE INDEX "standings_team_id_key" ON "standings"("team_id");

-- CreateIndex
CREATE INDEX "standings_league_id_position_idx" ON "standings"("league_id", "position");

-- CreateIndex
CREATE INDEX "trades_league_id_status_idx" ON "trades"("league_id", "status");

-- CreateIndex
CREATE INDEX "trade_items_league_id_player_id_idx" ON "trade_items"("league_id", "player_id");

-- CreateIndex
CREATE UNIQUE INDEX "trade_items_trade_id_player_id_key" ON "trade_items"("trade_id", "player_id");

-- AddForeignKey
ALTER TABLE "push_tokens" ADD CONSTRAINT "push_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rounds" ADD CONSTRAINT "rounds_season_id_fkey" FOREIGN KEY ("season_id") REFERENCES "seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clubs" ADD CONSTRAINT "clubs_season_id_fkey" FOREIGN KEY ("season_id") REFERENCES "seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "players" ADD CONSTRAINT "players_season_id_fkey" FOREIGN KEY ("season_id") REFERENCES "seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "players" ADD CONSTRAINT "players_club_id_fkey" FOREIGN KEY ("club_id") REFERENCES "clubs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matches" ADD CONSTRAINT "matches_season_id_fkey" FOREIGN KEY ("season_id") REFERENCES "seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matches" ADD CONSTRAINT "matches_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "rounds"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matches" ADD CONSTRAINT "matches_home_club_id_fkey" FOREIGN KEY ("home_club_id") REFERENCES "clubs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matches" ADD CONSTRAINT "matches_away_club_id_fkey" FOREIGN KEY ("away_club_id") REFERENCES "clubs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "player_match_appearances" ADD CONSTRAINT "player_match_appearances_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "player_match_appearances" ADD CONSTRAINT "player_match_appearances_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "player_match_appearances" ADD CONSTRAINT "player_match_appearances_club_id_fkey" FOREIGN KEY ("club_id") REFERENCES "clubs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "player_match_scouts" ADD CONSTRAINT "player_match_scouts_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "player_match_scouts" ADD CONSTRAINT "player_match_scouts_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "player_match_scouts" ADD CONSTRAINT "player_match_scouts_scout_code_fkey" FOREIGN KEY ("scout_code") REFERENCES "scout_types"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leagues" ADD CONSTRAINT "leagues_season_id_fkey" FOREIGN KEY ("season_id") REFERENCES "seasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leagues" ADD CONSTRAINT "leagues_commissioner_id_fkey" FOREIGN KEY ("commissioner_id") REFERENCES "profiles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_scoring" ADD CONSTRAINT "league_scoring_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "league_scoring" ADD CONSTRAINT "league_scoring_scout_code_fkey" FOREIGN KEY ("scout_code") REFERENCES "scout_types"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams" ADD CONSTRAINT "teams_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams" ADD CONSTRAINT "teams_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "draft_picks" ADD CONSTRAINT "draft_picks_draft_id_fkey" FOREIGN KEY ("draft_id") REFERENCES "drafts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "draft_picks" ADD CONSTRAINT "draft_picks_team_id_league_id_fkey" FOREIGN KEY ("team_id", "league_id") REFERENCES "teams"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "draft_picks" ADD CONSTRAINT "draft_picks_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "draft_queue" ADD CONSTRAINT "draft_queue_team_id_league_id_fkey" FOREIGN KEY ("team_id", "league_id") REFERENCES "teams"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "draft_queue" ADD CONSTRAINT "draft_queue_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_slots" ADD CONSTRAINT "roster_slots_team_id_league_id_fkey" FOREIGN KEY ("team_id", "league_id") REFERENCES "teams"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_slots" ADD CONSTRAINT "roster_slots_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "player_blocks" ADD CONSTRAINT "player_blocks_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "player_blocks" ADD CONSTRAINT "player_blocks_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_transactions" ADD CONSTRAINT "roster_transactions_team_id_league_id_fkey" FOREIGN KEY ("team_id", "league_id") REFERENCES "teams"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_transactions" ADD CONSTRAINT "roster_transactions_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_transactions" ADD CONSTRAINT "roster_transactions_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "rounds"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_transactions" ADD CONSTRAINT "roster_transactions_trade_id_fkey" FOREIGN KEY ("trade_id") REFERENCES "trades"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_transactions" ADD CONSTRAINT "roster_transactions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "profiles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lineup_slots" ADD CONSTRAINT "lineup_slots_team_id_league_id_fkey" FOREIGN KEY ("team_id", "league_id") REFERENCES "teams"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lineup_slots" ADD CONSTRAINT "lineup_slots_team_id_player_id_fkey" FOREIGN KEY ("team_id", "player_id") REFERENCES "roster_slots"("team_id", "player_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "round_lineups" ADD CONSTRAINT "round_lineups_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "rounds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "round_lineups" ADD CONSTRAINT "round_lineups_team_id_league_id_fkey" FOREIGN KEY ("team_id", "league_id") REFERENCES "teams"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "round_lineups" ADD CONSTRAINT "round_lineups_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "round_lineups" ADD CONSTRAINT "round_lineups_subbed_in_for_fkey" FOREIGN KEY ("subbed_in_for") REFERENCES "players"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "player_round_points" ADD CONSTRAINT "player_round_points_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "player_round_points" ADD CONSTRAINT "player_round_points_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "rounds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "player_round_points" ADD CONSTRAINT "player_round_points_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_round_scores" ADD CONSTRAINT "team_round_scores_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "rounds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_round_scores" ADD CONSTRAINT "team_round_scores_team_id_league_id_fkey" FOREIGN KEY ("team_id", "league_id") REFERENCES "teams"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matchups" ADD CONSTRAINT "matchups_round_id_fkey" FOREIGN KEY ("round_id") REFERENCES "rounds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matchups" ADD CONSTRAINT "matchups_home_team_id_league_id_fkey" FOREIGN KEY ("home_team_id", "league_id") REFERENCES "teams"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "matchups" ADD CONSTRAINT "matchups_away_team_id_league_id_fkey" FOREIGN KEY ("away_team_id", "league_id") REFERENCES "teams"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "standings" ADD CONSTRAINT "standings_team_id_league_id_fkey" FOREIGN KEY ("team_id", "league_id") REFERENCES "teams"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trades" ADD CONSTRAINT "trades_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trades" ADD CONSTRAINT "trades_proposer_team_id_league_id_fkey" FOREIGN KEY ("proposer_team_id", "league_id") REFERENCES "teams"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trades" ADD CONSTRAINT "trades_receiver_team_id_league_id_fkey" FOREIGN KEY ("receiver_team_id", "league_id") REFERENCES "teams"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_items" ADD CONSTRAINT "trade_items_trade_id_fkey" FOREIGN KEY ("trade_id") REFERENCES "trades"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_items" ADD CONSTRAINT "trade_items_player_id_fkey" FOREIGN KEY ("player_id") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trade_items" ADD CONSTRAINT "trade_items_from_team_id_league_id_fkey" FOREIGN KEY ("from_team_id", "league_id") REFERENCES "teams"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ===========================================================================
-- Escrito à mão: regras que o Prisma não expressa
-- ===========================================================================

-- Rodadas que uma liga ocupa: fase de liga só ida (N-1, ou N com folga
-- quando N é ímpar) mais o mata-mata (2 rodadas com semifinal, 3 com
-- quartas). Mesma conta de src/leagues/league-rules.ts.
CREATE FUNCTION public.league_total_rounds(p_size smallint, p_format public.playoff_format)
RETURNS smallint LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT (CASE WHEN p_size % 2 = 0 THEN p_size - 1 ELSE p_size END
          + CASE WHEN p_format = 'quarters' THEN 3 ELSE 2 END)::smallint;
$$;

-- Checks ---------------------------------------------------------------------

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_display_name_len CHECK (char_length(display_name) BETWEEN 1 AND 40),
  ADD CONSTRAINT profiles_avatar_url_len CHECK (avatar_url IS NULL OR char_length(avatar_url) <= 500);

ALTER TABLE public.push_tokens
  ADD CONSTRAINT push_tokens_expo_token_len CHECK (char_length(expo_token) <= 200);

ALTER TABLE public.idempotency_keys
  ADD CONSTRAINT idempotency_keys_key_len CHECK (char_length(key) BETWEEN 1 AND 100);

ALTER TABLE public.seasons
  ADD CONSTRAINT seasons_year_range CHECK (year BETWEEN 2000 AND 2100);

ALTER TABLE public.rounds
  ADD CONSTRAINT rounds_number_range CHECK (number BETWEEN 1 AND 38);

ALTER TABLE public.matches
  ADD CONSTRAINT matches_distinct_clubs CHECK (home_club_id <> away_club_id),
  ADD CONSTRAINT matches_scores_non_negative CHECK (home_score >= 0 AND away_score >= 0);

ALTER TABLE public.scout_types
  ADD CONSTRAINT scout_types_code_format CHECK (code ~ '^[A-Z_]+$'),
  ADD CONSTRAINT scout_types_default_points_range CHECK (default_points BETWEEN -10 AND 10);

ALTER TABLE public.player_match_appearances
  ADD CONSTRAINT player_match_appearances_minutes_range CHECK (minutes BETWEEN 0 AND 150);

ALTER TABLE public.player_match_scouts
  ADD CONSTRAINT player_match_scouts_qty_positive CHECK (qty > 0);

ALTER TABLE public.leagues
  ADD CONSTRAINT leagues_name_len CHECK (char_length(name) BETWEEN 3 AND 40),
  ADD CONSTRAINT leagues_size_range CHECK (size BETWEEN 4 AND 12),
  ADD CONSTRAINT leagues_start_round_range CHECK (start_round BETWEEN 1 AND 38),
  ADD CONSTRAINT leagues_pick_seconds_range CHECK (pick_seconds BETWEEN 15 AND 60),
  ADD CONSTRAINT leagues_fa_adds_range CHECK (fa_adds_per_round BETWEEN 0 AND 10),
  ADD CONSTRAINT leagues_invite_code_format CHECK (invite_code ~ '^[A-Z0-9]{6,12}$'),
  -- Quartas de final só a partir de 8 times.
  ADD CONSTRAINT leagues_quarters_need_8 CHECK (playoff_format = 'semi' OR size >= 8),
  -- A liga inteira (fase de liga e mata-mata) cabe nas 38 rodadas.
  ADD CONSTRAINT leagues_fits_season CHECK (
    start_round + public.league_total_rounds(size, playoff_format) - 1 <= 38
  );

ALTER TABLE public.league_scoring
  ADD CONSTRAINT league_scoring_points_range CHECK (points BETWEEN -10 AND 10);

ALTER TABLE public.teams
  ADD CONSTRAINT teams_name_len CHECK (char_length(name) BETWEEN 1 AND 30),
  ADD CONSTRAINT teams_draft_slot_range CHECK (draft_slot BETWEEN 1 AND 12),
  ADD CONSTRAINT teams_handover_code_format CHECK (handover_code ~ '^[A-Z0-9]{6,12}$');

ALTER TABLE public.drafts
  ADD CONSTRAINT drafts_total_picks_range CHECK (total_picks BETWEEN 72 AND 216),
  ADD CONSTRAINT drafts_current_pick_range CHECK (current_pick_no BETWEEN 1 AND total_picks + 1),
  ADD CONSTRAINT drafts_paused_remaining_non_negative CHECK (paused_remaining_ms >= 0);

ALTER TABLE public.draft_picks
  ADD CONSTRAINT draft_picks_pick_no_positive CHECK (pick_no >= 1),
  ADD CONSTRAINT draft_picks_round_range CHECK (round BETWEEN 1 AND 18);

ALTER TABLE public.draft_queue
  ADD CONSTRAINT draft_queue_rank_positive CHECK (rank >= 1);

-- No máximo 18 por time: slot_no de 1 a 18 com (team_id, slot_no) único.
ALTER TABLE public.roster_slots
  ADD CONSTRAINT roster_slots_slot_no_range CHECK (slot_no BETWEEN 1 AND 18);

ALTER TABLE public.trades
  ADD CONSTRAINT trades_distinct_teams CHECK (proposer_team_id <> receiver_team_id),
  ADD CONSTRAINT trades_message_len CHECK (char_length(message) <= 280);

ALTER TABLE public.matchups
  ADD CONSTRAINT matchups_distinct_teams CHECK (away_team_id IS NULL OR home_team_id <> away_team_id),
  ADD CONSTRAINT matchups_winner_is_player CHECK (
    winner_team_id IS NULL OR winner_team_id = home_team_id OR winner_team_id = away_team_id
  );

-- Índices parciais -----------------------------------------------------------

-- Só uma temporada atual.
CREATE UNIQUE INDEX seasons_one_current_idx ON public.seasons (is_current) WHERE is_current;
-- Job da trava: rodadas ainda abertas por horário.
CREATE INDEX rounds_open_locks_at_idx ON public.rounds (locks_at) WHERE status = 'scheduled';
-- Relógio do draft e início agendado.
CREATE INDEX drafts_live_deadline_idx ON public.drafts (pick_deadline) WHERE status = 'live';
CREATE INDEX drafts_scheduled_at_idx ON public.drafts (scheduled_at) WHERE status = 'scheduled';
-- Limite de contratações por rodada.
CREATE INDEX roster_transactions_adds_idx ON public.roster_transactions (team_id, round_id) WHERE type = 'add';
-- Propostas pendentes de cada time.
CREATE INDEX trades_proposer_pending_idx ON public.trades (proposer_team_id) WHERE status = 'pending';
CREATE INDEX trades_receiver_pending_idx ON public.trades (receiver_team_id) WHERE status = 'pending';

-- Triggers -------------------------------------------------------------------

-- updated_at também em updates feitos por SQL (o @updatedAt do Prisma só
-- vale para o cliente).
CREATE FUNCTION public.set_updated_at() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER seasons_updated_at BEFORE UPDATE ON public.seasons FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER rounds_updated_at BEFORE UPDATE ON public.rounds FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER clubs_updated_at BEFORE UPDATE ON public.clubs FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER players_updated_at BEFORE UPDATE ON public.players FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER matches_updated_at BEFORE UPDATE ON public.matches FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER leagues_updated_at BEFORE UPDATE ON public.leagues FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER teams_updated_at BEFORE UPDATE ON public.teams FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER drafts_updated_at BEFORE UPDATE ON public.drafts FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER player_round_points_updated_at BEFORE UPDATE ON public.player_round_points FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER team_round_scores_updated_at BEFORE UPDATE ON public.team_round_scores FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER matchups_updated_at BEFORE UPDATE ON public.matchups FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER standings_updated_at BEFORE UPDATE ON public.standings FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER trades_updated_at BEFORE UPDATE ON public.trades FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Histórico de transações imutável (some só junto com a liga).
CREATE FUNCTION public.forbid_update() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION '% é imutável', TG_TABLE_NAME USING ERRCODE = 'P0001';
END;
$$;
CREATE TRIGGER roster_transactions_immutable BEFORE UPDATE ON public.roster_transactions
  FOR EACH ROW EXECUTE FUNCTION public.forbid_update();
