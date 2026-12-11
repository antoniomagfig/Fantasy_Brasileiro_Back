import { randomInt } from 'node:crypto';
import { MAX_ROSTER_SIZE } from '../leagues/league-rules.js';
import { FORMATIONS, type FormationCode } from '../sports/formations.js';

/**
 * Regras puras do draft (sem banco): ordem snake, sorteio, formação ainda
 * possível e escalação inicial. O serviço usa estas funções dentro das
 * transações; os testes unitários as exercitam isoladas.
 */

export const POSITIONS = ['GOL', 'ZAG', 'LAT', 'MEI', 'ATA'] as const;
export type Position = (typeof POSITIONS)[number];
export type PositionCounts = Record<Position, number>;

/** Tolerância a favor do usuário para a latência da rede (S do modelo). */
export const PICK_GRACE_MS = 1_000;
/**
 * Prazo da vez de um time em modo automático (ou abandonado). Somado à
 * tolerância e ao anúncio da escolha anterior, ele escolhe cerca de 4 s
 * depois da escolha anterior.
 */
export const AUTO_TEAM_PICK_MS = 0;
/**
 * Anúncio da escolha: depois de cada escolha, a vez seguinte só começa a
 * contar depois deste tempo, para a sala mostrar quem foi escolhido. Com
 * times automáticos em sequência, dá uma escolha a cada 4 ou 5 s.
 */
export const PICK_ANNOUNCE_MS = 3_000;
/** Ao retomar, a vez ganha pelo menos este tempo (S). */
export const MIN_RESUME_MS = 5_000;
/** Automáticas seguidas por tempo esgotado que ligam o modo automático. */
export const AUTO_PICKS_TO_AUTODRAFT = 2;
/** Tamanho máximo da fila de preferência (S). */
export const MAX_QUEUE = 200;

export const emptyCounts = (): PositionCounts => ({
  GOL: 0,
  ZAG: 0,
  LAT: 0,
  MEI: 0,
  ATA: 0,
});

export function countPositions(positions: Iterable<Position>): PositionCounts {
  const counts = emptyCounts();
  for (const p of positions) counts[p]++;
  return counts;
}

/** Rodada do draft (1 ao tamanho do elenco) de uma escolha. */
export function draftRound(pickNo: number, teams: number): number {
  return Math.ceil(pickNo / teams);
}

/**
 * Snake: na rodada ímpar a ordem vai do slot 1 ao N; na par, volta do N ao 1.
 * Devolve o draft_slot (1 a N) que escolhe em pickNo.
 */
export function slotForPick(pickNo: number, teams: number): number {
  const round = draftRound(pickNo, teams);
  const index = (pickNo - 1) % teams;
  return round % 2 === 1 ? index + 1 : teams - index;
}

export function totalPicks(teams: number, rosterSize: number): number {
  return teams * rosterSize;
}

/** Fisher-Yates com o gerador criptográfico: ordem do draft sorteada. */
export function shuffle<T>(items: readonly T[], rand = randomInt): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Quantos jogadores faltam para montar a formação com o elenco atual. */
export function missingFor(
  formation: FormationCode,
  counts: PositionCounts,
): number {
  const need = FORMATIONS[formation];
  let missing = 0;
  for (const p of POSITIONS) missing += Math.max(0, need[p] - counts[p]);
  return missing;
}

/**
 * O elenco ainda consegue montar ao menos uma formação válida com as
 * escolhas que faltam? Regra "o draft não pode travar a formação".
 */
export function canStillField(
  counts: PositionCounts,
  picksLeft: number,
): boolean {
  return (Object.keys(FORMATIONS) as FormationCode[]).some(
    (f) => missingFor(f, counts) <= picksLeft,
  );
}

/**
 * Posições que o time pode escolher agora sem travar a formação.
 * picksMade = escolhas que o time já fez (antes desta).
 */
export function allowedPositions(
  counts: PositionCounts,
  picksMade: number,
  rosterSize = MAX_ROSTER_SIZE,
): Position[] {
  const picksLeftAfter = rosterSize - picksMade - 1;
  if (picksLeftAfter < 0) return [];
  return POSITIONS.filter((p) =>
    canStillField({ ...counts, [p]: counts[p] + 1 }, picksLeftAfter),
  );
}

export interface DraftedPlayer {
  playerId: string;
  position: Position;
  pickNo: number;
}

export interface InitialLineup {
  formation: FormationCode;
  starters: string[];
  bench: string[];
}

/**
 * Escalação inicial no fim do draft, para o time já começar escalado: a
 * formação atual do time se der, senão a primeira que der; titulares são
 * as escolhas mais altas de cada posição. (S)
 */
export function initialLineup(
  players: DraftedPlayer[],
  preferred: FormationCode,
): InitialLineup | null {
  const counts = countPositions(players.map((p) => p.position));
  const order = [
    preferred,
    ...(Object.keys(FORMATIONS) as FormationCode[]).filter(
      (f) => f !== preferred,
    ),
  ];
  const formation = order.find((f) => missingFor(f, counts) === 0);
  if (!formation) return null;
  const need = { ...FORMATIONS[formation] } as PositionCounts;
  const starters: string[] = [];
  const bench: string[] = [];
  for (const p of [...players].sort((a, b) => a.pickNo - b.pickNo)) {
    if (need[p.position] > 0) {
      need[p.position]--;
      starters.push(p.playerId);
    } else {
      bench.push(p.playerId);
    }
  }
  return { formation, starters, bench };
}

/** '4-3-3' <-> 'F433', o nome do enum Formation no Prisma. */
export const formationToEnum = (f: FormationCode) =>
  `F${f.replace(/-/g, '')}` as `F${string}`;
export const formationFromEnum = (f: string): FormationCode =>
  `${f[1]}-${f[2]}-${f[3]}` as FormationCode;
