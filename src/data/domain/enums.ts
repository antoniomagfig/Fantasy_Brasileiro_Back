/**
 * Formato interno do app. Os adaptadores de provedor convertem para cá;
 * nenhuma regra do jogo deve depender do formato de um provedor específico.
 */

/** Posições do fantasy (sem técnico na primeira versão). */
export enum Position {
  GOL = 'GOL',
  LAT = 'LAT',
  ZAG = 'ZAG',
  MEI = 'MEI',
  ATA = 'ATA',
}

/** Situação do jogador para a próxima rodada. */
export enum PlayerStatus {
  PROVAVEL = 'PROVAVEL',
  DUVIDA = 'DUVIDA',
  SUSPENSO = 'SUSPENSO',
  CONTUNDIDO = 'CONTUNDIDO',
  NULO = 'NULO',
  DESCONHECIDO = 'DESCONHECIDO',
}

export enum MatchStatus {
  /** Ainda não começou. */
  SCHEDULED = 'SCHEDULED',
  LIVE = 'LIVE',
  FINISHED = 'FINISHED',
  /** Adiada ou anulada: não vale para a rodada (jogo adiado não pontua). */
  NOT_VALID = 'NOT_VALID',
}

/**
 * Scouts internos, por jogador e por partida/rodada.
 * A pontuação de cada um fica na regra da liga, não aqui.
 */
export enum Scout {
  GOAL = 'GOAL',
  ASSIST = 'ASSIST',
  /** Jogo sem sofrer gol. */
  CLEAN_SHEET = 'CLEAN_SHEET',
  PENALTY_SAVE = 'PENALTY_SAVE',
  /** Defesa do goleiro (não inclui pênalti). */
  SAVE = 'SAVE',
  TACKLE = 'TACKLE',
  INTERCEPTION = 'INTERCEPTION',
  /** Finalização no alvo que foi defendida (gol não conta aqui). */
  SHOT_ON_TARGET = 'SHOT_ON_TARGET',
  SHOT_OFF_TARGET = 'SHOT_OFF_TARGET',
  SHOT_ON_POST = 'SHOT_ON_POST',
  FOUL_DRAWN = 'FOUL_DRAWN',
  PENALTY_WON = 'PENALTY_WON',
  GOAL_CONCEDED = 'GOAL_CONCEDED',
  PENALTY_MISSED = 'PENALTY_MISSED',
  PENALTY_CONCEDED = 'PENALTY_CONCEDED',
  OWN_GOAL = 'OWN_GOAL',
  YELLOW_CARD = 'YELLOW_CARD',
  RED_CARD = 'RED_CARD',
  FOUL_COMMITTED = 'FOUL_COMMITTED',
  OFFSIDE = 'OFFSIDE',
}

export type ScoutLine = Partial<Record<Scout, number>>;
