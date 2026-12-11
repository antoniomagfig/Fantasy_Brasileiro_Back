-- Mercado global (free agency e aceite de trocas em todas as ligas),
-- controlado pelos admins da plataforma (ADMIN_USER_IDS, na API).
-- auto segue o calendário (abre no horário fixo depois do fechamento da
-- rodada e fecha na trava da seguinte); open abre sem esperar o horário
-- fixo; closed fecha até o admin mudar. Rodada em andamento fecha em
-- qualquer modo (regra na API).
CREATE TYPE "market_mode" AS ENUM ('auto', 'open', 'closed');

CREATE TABLE public.market_settings (
  "id" boolean PRIMARY KEY DEFAULT true CHECK ("id"),
  "mode" "market_mode" NOT NULL DEFAULT 'auto',
  "updated_by" uuid,
  "updated_at" timestamptz(6) NOT NULL DEFAULT now()
);
INSERT INTO public.market_settings ("id") VALUES (true);

-- Só o NestJS (dono das tabelas) lê e grava: RLS ligada e nenhuma política.
ALTER TABLE public.market_settings ENABLE ROW LEVEL SECURITY;

-- Aviso aos donos de time quando o admin abre ou fecha o mercado.
ALTER TYPE "notification_kind" ADD VALUE 'market_changed';
