-- Draft ao vivo: versão do estado para os eventos, índices e Realtime.

-- AlterTable
ALTER TABLE "drafts" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "draft_picks_team_id_pick_no_idx" ON "draft_picks"("team_id", "pick_no");

-- CreateIndex
CREATE INDEX "draft_queue_league_id_player_id_idx" ON "draft_queue"("league_id", "player_id");

-- ---------------------------------------------------------------------------
-- Realtime do draft.
-- O NestJS publica os eventos no canal privado draft:{league_id} com
-- realtime.send(payload, event, topic, private), na mesma transação da
-- escolha: se a transação desfaz, o evento também some. Quem escuta é
-- autorizado pela política de realtime.messages (can_read_topic).
--
-- No Supabase, realtime.send já existe e este bloco não faz nada. Fora dele
-- (CI, testes, banco sombra) cria uma imitação que só grava a mensagem.
-- ---------------------------------------------------------------------------
DO $compat$
BEGIN
  IF to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN
    CREATE FUNCTION realtime.send(
      payload jsonb, event text, topic text, private boolean DEFAULT true
    ) RETURNS void LANGUAGE sql AS $f$
      INSERT INTO realtime.messages (payload, event, topic, private, extension)
      VALUES (payload, event, topic, private, 'broadcast');
    $f$;
  END IF;
END;
$compat$;
