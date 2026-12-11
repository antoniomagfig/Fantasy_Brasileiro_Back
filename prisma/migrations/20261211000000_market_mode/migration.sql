-- Controle do mercado pelo comissário (free agency e aceite de trocas).
-- auto segue o calendário (abre no horário fixo depois do fechamento da
-- rodada e fecha na trava da seguinte); open abre sem esperar o horário
-- fixo; closed fecha até o comissário mudar. Rodada em andamento fecha em
-- qualquer modo (regra na API).
CREATE TYPE "market_mode" AS ENUM ('auto', 'open', 'closed');
ALTER TABLE public.leagues
  ADD COLUMN "market_mode" "market_mode" NOT NULL DEFAULT 'auto';

-- Aviso aos donos de time quando o comissário abre ou fecha o mercado.
ALTER TYPE "notification_kind" ADD VALUE 'market_changed';
