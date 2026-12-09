-- Central de notificações do app (todas as notificações, com ou sem push) e
-- novos tipos de evento. A fila de push passa a usar o mesmo tipo.

-- CreateEnum
CREATE TYPE "notification_kind" AS ENUM ('draft_turn', 'trade_received', 'trade_accepted', 'lineup_reminder', 'trade_rejected', 'draft_scheduled', 'draft_started', 'team_joined', 'team_removed', 'league_deleted');

-- AlterTable (escrito à mão: converte em vez de apagar a coluna, para não
-- perder o que já está na fila)
ALTER TABLE "push_outbox"
  ALTER COLUMN "kind" TYPE "notification_kind" USING "kind"::text::"notification_kind";

-- DropEnum
DROP TYPE "push_kind";

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "league_id" UUID,
    "kind" "notification_kind" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "url" TEXT,
    "data" JSONB NOT NULL DEFAULT '{}',
    "read_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notifications_user_id_created_at_idx" ON "notifications"("user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "notifications_league_id_idx" ON "notifications"("league_id");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_league_id_fkey" FOREIGN KEY ("league_id") REFERENCES "leagues"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- ===========================================================================
-- Escrito à mão: regras que o Prisma não expressa
-- ===========================================================================

-- Contador de não lidas do sino: só as não lidas entram no índice.
CREATE INDEX notifications_unread_idx ON public.notifications (user_id)
  WHERE read_at IS NULL;

-- Limpeza das antigas (PushDispatcher, uma vez por hora).
CREATE INDEX notifications_created_at_idx ON public.notifications (created_at);

ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_title_len CHECK (char_length(title) <= 100),
  ADD CONSTRAINT notifications_body_len CHECK (char_length(body) <= 300),
  ADD CONSTRAINT notifications_url_len CHECK (url IS NULL OR char_length(url) <= 300);

-- Só o NestJS (dono das tabelas) lê e grava: RLS ligada e nenhuma política.
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
