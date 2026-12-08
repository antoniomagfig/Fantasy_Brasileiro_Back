import type {
  Club,
  Match,
  Player,
  PlayerRoundStats,
  RoundStatus,
} from './domain/models.js';

/** Token de injeção do provedor ativo (escolhido por DATA_PROVIDER). */
export const FOOTBALL_DATA_PROVIDER = Symbol('FOOTBALL_DATA_PROVIDER');

/**
 * Contrato que todo provedor de dados implementa. Trocar de provedor
 * (Cartola, API-Football, Sportmonks...) é escrever outra classe que
 * cumpra esta interface e registrá-la no DataModule.
 */
export interface FootballDataProvider {
  readonly name: string;

  /** Temporada, rodada atual e quando ela trava. */
  getRoundStatus(): Promise<RoundStatus>;

  /** Clubes da Série A na temporada atual. */
  getClubs(): Promise<Club[]>;

  /** Jogadores disponíveis (sem técnicos). */
  getPlayers(): Promise<Player[]>;

  /** Partidas de uma rodada. */
  getMatches(round: number): Promise<Match[]>;

  /**
   * Scouts de cada jogador numa rodada. Rodada sem dados ainda
   * (não começou) devolve lista vazia.
   */
  getRoundStats(round: number): Promise<PlayerRoundStats[]>;
}

/** Erro de comunicação com o provedor (rede, timeout, HTTP != 2xx, formato). */
export class ProviderError extends Error {
  constructor(
    readonly provider: string,
    message: string,
    readonly status?: number,
  ) {
    super(`[${provider}] ${message}`);
    this.name = 'ProviderError';
  }
}
