/**
 * Formato bruto da API não oficial do Cartola (api.cartola.globo.com).
 * Só os campos que usamos; a API devolve mais. Conferido em 08/12/2026.
 */

export type CartolaScout = Record<string, number>;

export interface CartolaClube {
  id: number;
  nome: string;
  abreviacao: string;
  slug: string;
  apelido?: string;
  nome_fantasia?: string;
  /** URLs do escudo por tamanho: "30x30", "45x45", "60x60". */
  escudos?: Record<string, string>;
}

export interface CartolaMercadoStatus {
  rodada_atual: number;
  /** 1 aberto, 2 fechado, 3 em atualização, 4 manutenção, 6 fim de temporada. */
  status_mercado: number;
  temporada: number;
  game_over: boolean;
  fechamento?: { timestamp?: number } | null;
}

export interface CartolaAtletaMercado {
  atleta_id: number;
  apelido: string;
  nome?: string;
  clube_id: number;
  posicao_id: number;
  status_id: number;
  jogos_num: number;
}

export interface CartolaAtletasMercado {
  clubes: Record<string, CartolaClube>;
  atletas: CartolaAtletaMercado[];
}

export interface CartolaPartida {
  partida_id: number;
  clube_casa_id: number;
  clube_visitante_id: number;
  placar_oficial_mandante: number | null;
  placar_oficial_visitante: number | null;
  /** Horário de Brasília, sem fuso: "2026-12-02 21:30:00". */
  partida_data: string;
  /** Unix em segundos. Preferido em relação a partida_data. */
  timestamp?: number | null;
  local?: string;
  /** "PRE_JOGO", "EM_ANDAMENTO", "ENCERRADA" ou vazio. */
  status_transmissao_tr?: string;
  /** false quando a partida foi adiada/anulada e não vale para a rodada. */
  valida: boolean;
}

export interface CartolaPartidas {
  partidas: CartolaPartida[];
  rodada: number;
}

export interface CartolaAtletaPontuado {
  scout: CartolaScout | null;
  apelido: string;
  pontuacao: number;
  posicao_id: number;
  clube_id: number;
  entrou_em_campo: boolean;
}

export interface CartolaAtletasPontuados {
  atletas: Record<string, CartolaAtletaPontuado>;
  rodada: number;
}
