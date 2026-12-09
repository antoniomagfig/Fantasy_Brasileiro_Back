-- Free agency e trocas: bloqueio de 24 h por time (só quem dispensou fica
-- sem poder recontratar) e invalidação automática de propostas de troca
-- quando um jogador oferecido sai do elenco.

-- Nenhuma rota gravava bloqueios até aqui; os antigos não têm time.
DELETE FROM "player_blocks";

-- DropIndex
DROP INDEX "player_blocks_league_id_player_id_key";

-- AlterTable
ALTER TABLE "player_blocks" ADD COLUMN     "team_id" UUID NOT NULL;

-- CreateIndex
CREATE INDEX "player_blocks_league_id_idx" ON "player_blocks"("league_id");

-- CreateIndex
CREATE UNIQUE INDEX "player_blocks_team_id_player_id_key" ON "player_blocks"("team_id", "player_id");

-- AddForeignKey
ALTER TABLE "player_blocks" ADD CONSTRAINT "player_blocks_team_id_league_id_fkey" FOREIGN KEY ("team_id", "league_id") REFERENCES "teams"("id", "league_id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ===========================================================================
-- Escrito à mão: regras que o Prisma não expressa
-- ===========================================================================

-- O limite de contratações por rodada saiu (fa_adds_per_round caiu na
-- migração anterior): o índice que contava as contratações não serve mais.
DROP INDEX IF EXISTS public.roster_transactions_adds_idx;

-- Toda saída de jogador de um elenco (dispensa, troca, comissário) invalida
-- as propostas pendentes que o oferecem por aquele time, na mesma transação.
-- A troca sendo aceita já está 'accepted' quando os jogadores saem.
CREATE FUNCTION public.invalidate_trades_on_roster_exit() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.trades t
     SET status = 'invalidated', responded_at = now()
   WHERE t.status = 'pending'
     AND EXISTS (
       SELECT 1 FROM public.trade_items i  -- índice (league_id, player_id)
        WHERE i.trade_id = t.id
          AND i.league_id = OLD.league_id
          AND i.player_id = OLD.player_id
          AND i.from_team_id = OLD.team_id
     );
  RETURN OLD;
END;
$$;
CREATE TRIGGER roster_slots_invalidate_trades AFTER DELETE ON public.roster_slots
  FOR EACH ROW EXECUTE FUNCTION public.invalidate_trades_on_roster_exit();

-- Item de troca: o time de origem é um dos dois lados da proposta.
CREATE FUNCTION public.trade_items_from_side() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.trades t
     WHERE t.id = NEW.trade_id AND t.league_id = NEW.league_id
       AND NEW.from_team_id IN (t.proposer_team_id, t.receiver_team_id)
  ) THEN
    RAISE EXCEPTION 'item de troca de time fora da proposta' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trade_items_from_side BEFORE INSERT OR UPDATE ON public.trade_items
  FOR EACH ROW EXECUTE FUNCTION public.trade_items_from_side();

