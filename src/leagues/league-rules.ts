import { randomInt } from 'node:crypto';

/** Regras da configuração da liga (especificação, seções Ligas e Competição). */

export const ROUNDS_PER_SEASON = 38;
export const MIN_TEAMS = 4;
export const MAX_TEAMS = 12;
export const DEFAULT_TEAMS = 10;
export const MIN_PICK_SECONDS = 15;
export const MAX_PICK_SECONDS = 60;
export const DEFAULT_PICK_SECONDS = 30;
/** Titulares em campo em toda formação. */
export const STARTERS = 11;
/**
 * Elenco = 11 titulares + 4 a 7 reservas, todos escolhidos no draft. O
 * comissário escolhe antes do draft; o mesmo número é o teto do elenco na
 * free agency (contratações sem limite por rodada).
 */
export const MIN_ROSTER_SIZE = 15;
export const MAX_ROSTER_SIZE = 18;
export const DEFAULT_ROSTER_SIZE = 18;
export const MIN_SCOUT_POINTS = -10;
export const MAX_SCOUT_POINTS = 10;

export type PlayoffFormat = 'semi' | 'quarters';

export interface LeagueSettings {
  size: number;
  startRound: number;
  playoffFormat: PlayoffFormat;
  pickSeconds: number;
  rosterSize: number;
}

/** Reservas no banco para um tamanho de elenco. */
export function benchSize(rosterSize: number): number {
  return rosterSize - STARTERS;
}

/** Fase de liga só ida: N-1 rodadas, ou N quando N é ímpar (folga). */
export function leaguePhaseRounds(size: number): number {
  return size % 2 === 0 ? size - 1 : size;
}

/** Semifinal e final = 2 rodadas; com quartas = 3. */
export function playoffRounds(format: PlayoffFormat): number {
  return format === 'quarters' ? 3 : 2;
}

/** Mesma conta da função league_total_rounds do banco. */
export function leagueTotalRounds(size: number, format: PlayoffFormat): number {
  return leaguePhaseRounds(size) + playoffRounds(format);
}

export function leagueEndRound(
  s: Pick<LeagueSettings, 'size' | 'startRound' | 'playoffFormat'>,
): number {
  return s.startRound + leagueTotalRounds(s.size, s.playoffFormat) - 1;
}

/** Última rodada em que a liga pode começar para terminar até a 38. */
export function latestStartRound(size: number, format: PlayoffFormat): number {
  return ROUNDS_PER_SEASON - leagueTotalRounds(size, format) + 1;
}

export type SettingsProblem =
  | 'PLAYOFF_FORMAT_NEEDS_8'
  | 'ROUNDS_DONT_FIT'
  | 'START_ROUND_PASSED'
  | 'NO_OPEN_ROUND';

/**
 * Confere as regras que cruzam campos. Os limites de cada campo (4 a 12
 * times, 15 a 60 s, elenco de 15 a 18) ficam no schema do corpo e no banco.
 * firstOpenRound = primeira rodada que ainda não travou (null = nenhuma).
 */
export function checkSettings(
  s: LeagueSettings,
  firstOpenRound: number | null,
): SettingsProblem | null {
  if (s.playoffFormat === 'quarters' && s.size < 8) {
    return 'PLAYOFF_FORMAT_NEEDS_8';
  }
  if (firstOpenRound === null) return 'NO_OPEN_ROUND';
  if (s.startRound < firstOpenRound) {
    return 'START_ROUND_PASSED';
  }
  if (leagueEndRound(s) > ROUNDS_PER_SEASON) return 'ROUNDS_DONT_FIT';
  return null;
}

/**
 * Rodada de início padrão: a primeira ainda aberta (S). Devolve null se a
 * liga não cabe mais na temporada.
 */
export function defaultStartRound(
  firstOpenRound: number | null,
  size: number,
  format: PlayoffFormat,
): number | null {
  if (firstOpenRound === null) return null;
  return firstOpenRound <= latestStartRound(size, format)
    ? firstOpenRound
    : null;
}

/**
 * Rodada em que a fase de liga começa se o draft começar agora: a marcada,
 * ou a primeira ainda aberta se a marcada já travou. Null = a liga não cabe
 * mais nas 38 rodadas com esse número de times (o draft não pode começar).
 */
export function startRoundIfDraftNow(
  startRound: number,
  firstOpenRound: number | null,
  teams: number,
  format: PlayoffFormat,
): number | null {
  if (firstOpenRound === null) return null;
  const start = Math.max(startRound, firstOpenRound);
  return start <= latestStartRound(teams, format) ? start : null;
}

/** Sem 0/O e 1/I, para ditar o código sem confusão. */
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const INVITE_CODE_LENGTH = 8;

export function generateInviteCode(length = INVITE_CODE_LENGTH): string {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += INVITE_ALPHABET[randomInt(INVITE_ALPHABET.length)];
  }
  return code;
}

/** Aceita o código com espaços, hífen ou minúsculas. */
export function normalizeInviteCode(raw: string): string {
  return raw.replace(/[\s-]/g, '').toUpperCase();
}

/** Pontos com no máximo 2 casas decimais, entre -10 e +10. */
export function isValidScoutPoints(points: number): boolean {
  return (
    Number.isFinite(points) &&
    points >= MIN_SCOUT_POINTS &&
    points <= MAX_SCOUT_POINTS &&
    Math.abs(points * 100 - Math.round(points * 100)) < 1e-6
  );
}

/** Confirmação da exclusão: ignora espaços nas pontas e maiúsculas. */
export function sameName(typed: string, name: string): boolean {
  const norm = (v: string) =>
    v.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
  return norm(typed) === norm(name);
}
