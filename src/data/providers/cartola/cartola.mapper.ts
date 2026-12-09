import {
  MatchStatus,
  PlayerStatus,
  Position,
  Scout,
  type ScoutLine,
} from '../../domain/enums.js';
import type {
  Club,
  Match,
  Player,
  PlayerRoundStats,
  RoundStatus,
} from '../../domain/models.js';
import type {
  CartolaAtletaMercado,
  CartolaAtletaPontuado,
  CartolaClube,
  CartolaMercadoStatus,
  CartolaPartida,
  CartolaScout,
} from './cartola.types.js';

export const CARTOLA = 'cartola';

export const cartolaId = (id: number | string): string => `${CARTOLA}:${id}`;

/** posicao_id do Cartola. 6 é técnico, que não existe no nosso jogo. */
const POSITIONS: Record<number, Position> = {
  1: Position.GOL,
  2: Position.LAT,
  3: Position.ZAG,
  4: Position.MEI,
  5: Position.ATA,
};

const STATUSES: Record<number, PlayerStatus> = {
  2: PlayerStatus.DUVIDA,
  3: PlayerStatus.SUSPENSO,
  5: PlayerStatus.CONTUNDIDO,
  6: PlayerStatus.NULO,
  7: PlayerStatus.PROVAVEL,
};

/**
 * Códigos de scout do Cartola para o formato interno.
 * Sem equivalente: V (vitória, só técnico) e PI (passe incompleto, de
 * temporadas antigas). O Cartola não tem interceptação.
 */
export const CARTOLA_SCOUTS: Record<string, Scout> = {
  G: Scout.GOAL,
  A: Scout.ASSIST,
  SG: Scout.CLEAN_SHEET,
  DP: Scout.PENALTY_SAVE,
  DE: Scout.SAVE,
  DS: Scout.TACKLE,
  FD: Scout.SHOT_ON_TARGET,
  FF: Scout.SHOT_OFF_TARGET,
  FT: Scout.SHOT_ON_POST,
  FS: Scout.FOUL_DRAWN,
  PS: Scout.PENALTY_WON,
  GS: Scout.GOAL_CONCEDED,
  PP: Scout.PENALTY_MISSED,
  PC: Scout.PENALTY_CONCEDED,
  GC: Scout.OWN_GOAL,
  CA: Scout.YELLOW_CARD,
  CV: Scout.RED_CARD,
  FC: Scout.FOUL_COMMITTED,
  I: Scout.OFFSIDE,
};

export function mapPosition(posicaoId: number): Position | null {
  return POSITIONS[posicaoId] ?? null;
}

export function mapPlayerStatus(statusId: number): PlayerStatus {
  return STATUSES[statusId] ?? PlayerStatus.DESCONHECIDO;
}

export function mapScouts(raw: CartolaScout | null | undefined): {
  scouts: ScoutLine;
  unmapped: Record<string, number>;
} {
  const scouts: ScoutLine = {};
  const unmapped: Record<string, number> = {};
  for (const [code, value] of Object.entries(raw ?? {})) {
    if (typeof value !== 'number' || value === 0) continue;
    const scout = CARTOLA_SCOUTS[code];
    if (scout) scouts[scout] = (scouts[scout] ?? 0) + value;
    else unmapped[code] = value;
  }
  return { scouts, unmapped };
}

export function mapClub(c: CartolaClube): Club {
  return {
    id: cartolaId(c.id),
    // O Cartola hoje só devolve a sigla em "nome" (ex.: "FLA").
    name: c.nome,
    abbreviation: c.abreviacao,
    slug: c.slug,
    badgeUrl: biggestBadge(c.escudos),
  };
}

/** Escudo no maior tamanho ("60x60" > "45x45" > "30x30"). */
function biggestBadge(escudos: Record<string, string> | undefined) {
  const sizes = Object.entries(escudos ?? {})
    .map(([key, url]) => ({ px: Number.parseInt(key, 10), url }))
    .filter((e) => Number.isFinite(e.px) && /^https?:\/\//.test(e.url ?? ''))
    .sort((a, b) => b.px - a.px);
  return sizes[0]?.url ?? null;
}

/** Devolve null para técnicos e posições desconhecidas. */
export function mapPlayer(a: CartolaAtletaMercado): Player | null {
  const position = mapPosition(a.posicao_id);
  if (!position) return null;
  return {
    id: cartolaId(a.atleta_id),
    name: a.apelido,
    fullName: a.nome || undefined,
    clubId: cartolaId(a.clube_id),
    position,
    status: mapPlayerStatus(a.status_id),
    gamesPlayed: a.jogos_num ?? 0,
  };
}

/** "2026-12-02 21:30:00" em horário de Brasília (UTC-3, sem horário de verão). */
function brasiliaToIso(date: string): string {
  return new Date(`${date.replace(' ', 'T')}-03:00`).toISOString();
}

export function mapMatchStatus(p: CartolaPartida): MatchStatus {
  if (!p.valida) return MatchStatus.NOT_VALID;
  if (p.status_transmissao_tr === 'EM_ANDAMENTO') return MatchStatus.LIVE;
  if (p.status_transmissao_tr === 'ENCERRADA') return MatchStatus.FINISHED;
  if (p.status_transmissao_tr === 'PRE_JOGO') return MatchStatus.SCHEDULED;
  // Fora da rodada ativa o campo vem vazio: decide pelo placar oficial.
  return p.placar_oficial_mandante != null && p.placar_oficial_visitante != null
    ? MatchStatus.FINISHED
    : MatchStatus.SCHEDULED;
}

export function mapMatch(p: CartolaPartida, round: number): Match {
  return {
    id: cartolaId(p.partida_id),
    round,
    homeClubId: cartolaId(p.clube_casa_id),
    awayClubId: cartolaId(p.clube_visitante_id),
    homeScore: p.placar_oficial_mandante ?? null,
    awayScore: p.placar_oficial_visitante ?? null,
    kickoff: p.timestamp
      ? new Date(p.timestamp * 1000).toISOString()
      : brasiliaToIso(p.partida_data),
    status: mapMatchStatus(p),
    venue: p.local || undefined,
  };
}

/** Devolve null para técnicos. */
export function mapRoundStats(
  atletaId: string,
  a: CartolaAtletaPontuado,
  round: number,
): PlayerRoundStats | null {
  const position = mapPosition(a.posicao_id);
  if (!position) return null;
  const { scouts, unmapped } = mapScouts(a.scout);
  return {
    playerId: cartolaId(atletaId),
    clubId: cartolaId(a.clube_id),
    round,
    position,
    played: Boolean(a.entrou_em_campo),
    scouts,
    unmappedScouts: unmapped,
  };
}

export function mapRoundStatus(s: CartolaMercadoStatus): RoundStatus {
  const ts = s.fechamento?.timestamp;
  return {
    season: s.temporada,
    currentRound: s.rodada_atual,
    marketOpen: s.status_mercado === 1,
    locksAt: ts ? new Date(ts * 1000).toISOString() : null,
    seasonOver: Boolean(s.game_over),
  };
}
