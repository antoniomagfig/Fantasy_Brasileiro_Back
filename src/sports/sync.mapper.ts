import {
  MatchStatus as DomainMatchStatus,
  PlayerStatus as DomainPlayerStatus,
  Scout,
  type ScoutLine,
} from '../data/domain/enums.js';
import type { MatchStatus, PlayerStatus } from '../generated/prisma/client.js';

/**
 * Conversão do formato interno do módulo de dados (src/data/domain) para as
 * tabelas. Nada aqui conhece um provedor específico.
 */

const PLAYER_STATUS: Record<DomainPlayerStatus, PlayerStatus> = {
  [DomainPlayerStatus.PROVAVEL]: 'active',
  [DomainPlayerStatus.DUVIDA]: 'doubtful',
  [DomainPlayerStatus.SUSPENSO]: 'suspended',
  [DomainPlayerStatus.CONTUNDIDO]: 'injured',
  // "Nulo" e sem informação: o jogador segue disponível.
  [DomainPlayerStatus.NULO]: 'active',
  [DomainPlayerStatus.DESCONHECIDO]: 'active',
};

const MATCH_STATUS: Record<DomainMatchStatus, MatchStatus> = {
  [DomainMatchStatus.SCHEDULED]: 'scheduled',
  [DomainMatchStatus.LIVE]: 'live',
  [DomainMatchStatus.FINISHED]: 'finished',
  // Adiada ou anulada: fica na rodada original e não pontua.
  [DomainMatchStatus.NOT_VALID]: 'postponed',
};

export const toPlayerStatus = (s: DomainPlayerStatus): PlayerStatus =>
  PLAYER_STATUS[s];

export const toMatchStatus = (s: DomainMatchStatus): MatchStatus =>
  MATCH_STATUS[s];

const SCOUT_CODES = new Set<string>(Object.values(Scout));

/** Linhas de scout com quantidade positiva; códigos fora do enum são ignorados. */
export function scoutRows(line: ScoutLine): { code: Scout; qty: number }[] {
  return Object.entries(line)
    .filter(
      (e): e is [Scout, number] =>
        SCOUT_CODES.has(e[0]) && typeof e[1] === 'number' && e[1] > 0,
    )
    .map(([code, qty]) => ({ code, qty }));
}

/**
 * Chave do provedor para entidades por temporada (clube e jogador): o mesmo
 * id do provedor se repete a cada ano, mas aqui cada temporada tem a sua
 * linha. Ex.: "2026/cartola:262".
 */
export const seasonScopedRef = (year: number, providerId: string): string =>
  `${year}/${providerId}`;

/**
 * Trava da rodada = início do primeiro jogo que vale (não adiado).
 * null se nenhum jogo tem horário.
 */
export function roundLocksAt(
  matches: { kickoffAt: Date | null; status: MatchStatus }[],
): Date | null {
  const times = matches
    .filter((m) => m.status !== 'postponed' && m.kickoffAt)
    .map((m) => m.kickoffAt!.getTime());
  return times.length ? new Date(Math.min(...times)) : null;
}
