-- Notificações push pela Expo: fila (outbox) gravada na transação do evento
-- e marca do lembrete de escalação por rodada.

-- CreateEnum
CREATE TYPE "push_kind" AS ENUM ('draft_turn', 'trade_received', 'trade_accepted', 'lineup_reminder');

-- AlterTable
ALTER TABLE "rounds" ADD COLUMN     "lineup_reminder_at" TIMESTAMPTZ(6);

-- CreateTable
CREATE TABLE "push_outbox" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "kind" "push_kind" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "claimed_at" TIMESTAMPTZ(6),
    "attempts" SMALLINT NOT NULL DEFAULT 0,
    "sent_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "push_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "push_outbox_user_id_idx" ON "push_outbox"("user_id");

-- CreateIndex
CREATE INDEX "push_outbox_created_at_idx" ON "push_outbox"("created_at");

-- AddForeignKey
ALTER TABLE "push_outbox" ADD CONSTRAINT "push_outbox_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "profiles"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- ===========================================================================
-- Escrito à mão: regras que o Prisma não expressa
-- ===========================================================================

-- O envio procura o que falta mandar; enviadas ficam fora do índice.
CREATE INDEX push_outbox_pending_idx ON public.push_outbox (created_at)
  WHERE sent_at IS NULL;

ALTER TABLE public.push_outbox
  ADD CONSTRAINT push_outbox_title_len CHECK (char_length(title) <= 100),
  ADD CONSTRAINT push_outbox_body_len CHECK (char_length(body) <= 300);

-- Só o NestJS (dono das tabelas) lê e grava: RLS ligada e nenhuma política.
ALTER TABLE public.push_outbox ENABLE ROW LEVEL SECURITY;
