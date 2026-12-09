import type { PlayoffFormat } from '../leagues/league-rules.js';

/**
 * Regras puras do mata-mata (especificação, seção Competição):
 *
 * - Os 4 primeiros da classificação jogam semifinal (1x4 e 2x3) e final.
 *   Liga de 4 times = todos no mata-mata.
 * - Com quartas (só a partir de 8 times, escolha do comissário), os 8
 *   primeiros jogam 1x8, 4x5, 3x6 e 2x7; os vencedores de 1x8 e 4x5 se
 *   cruzam numa semi e os de 3x6 e 2x7 na outra. 1 e 2 só se encontram na
 *   final.
 * - Cada confronto é uma rodada só. Empate em pontos: avança a melhor
 *   campanha na fase de liga (menor posição, o "seed").
 * - O mandante é sempre o de melhor campanha (o mando só muda o lado da
 *   tela).
 */

export type PlayoffStage = 'quarter' | 'semi' | 'final';

export function playoffStages(format: PlayoffFormat): PlayoffStage[] {
  return format === 'quarters'
    ? ['quarter', 'semi', 'final']
    : ['semi', 'final'];
}

/** Quantos times vão ao mata-mata. */
export function playoffTeams(format: PlayoffFormat): 4 | 8 {
  return format === 'quarters' ? 8 : 4;
}

export interface Seeded {
  teamId: string;
  /** Posição na classificação da fase de liga (1 = melhor). */
  seed: number;
}

export interface BracketMatch {
  stage: PlayoffStage;
  /** 1..n dentro da fase; vencedores de 2k-1 e 2k vão ao slot k seguinte. */
  slot: number;
  home: Seeded;
  away: Seeded;
}

/** Pares de seeds da primeira fase, na ordem dos slots. */
const FIRST_STAGE_PAIRS: Record<PlayoffFormat, [number, number][]> = {
  semi: [
    [1, 4],
    [2, 3],
  ],
  quarters: [
    [1, 8],
    [4, 5],
    [3, 6],
    [2, 7],
  ],
};

const orient = (a: Seeded, b: Seeded): [Seeded, Seeded] =>
  a.seed <= b.seed ? [a, b] : [b, a];

/**
 * Primeira fase a partir da classificação (ids na ordem de posição).
 * Lança erro se a liga tem menos times que o formato pede: o banco e a
 * configuração já impedem isso.
 */
export function firstStage(
  format: PlayoffFormat,
  ranking: readonly string[],
): BracketMatch[] {
  const n = playoffTeams(format);
  if (ranking.length < n) {
    throw new Error(`Mata-mata ${format} precisa de ${n} times`);
  }
  const stage = playoffStages(format)[0]!;
  return FIRST_STAGE_PAIRS[format].map(([a, b], i) => {
    const [home, away] = orient(
      { teamId: ranking[a - 1]!, seed: a },
      { teamId: ranking[b - 1]!, seed: b },
    );
    return { stage, slot: i + 1, home, away };
  });
}

/** Fase seguinte a partir dos vencedores de cada slot da fase atual. */
export function nextStage(
  stage: PlayoffStage,
  winners: readonly (Seeded & { slot: number })[],
): BracketMatch[] {
  const next: PlayoffStage = stage === 'quarter' ? 'semi' : 'final';
  if (stage === 'final') throw new Error('A final não tem fase seguinte');
  const bySlot = new Map(winners.map((w) => [w.slot, w]));
  const out: BracketMatch[] = [];
  const games = stage === 'quarter' ? 4 : 2;
  if (winners.length !== games) {
    throw new Error(`Chave incompleta na fase ${stage}`);
  }
  for (let k = 1; k <= games / 2; k++) {
    const a = bySlot.get(2 * k - 1);
    const b = bySlot.get(2 * k);
    if (!a || !b) throw new Error(`Chave incompleta na fase ${stage}`);
    const [home, away] = orient(a, b);
    out.push({
      stage: next,
      slot: k,
      home: { teamId: home.teamId, seed: home.seed },
      away: { teamId: away.teamId, seed: away.seed },
    });
  }
  return out;
}

/** Vencedor no mata-mata: mais pontos; empate, a melhor campanha. */
export function playoffWinner(
  home: Seeded & { points: number },
  away: Seeded & { points: number },
): string {
  if (home.points !== away.points) {
    return home.points > away.points ? home.teamId : away.teamId;
  }
  return home.seed <= away.seed ? home.teamId : away.teamId;
}

export type RosterMove = 'add' | 'drop' | 'trade';

export type RosterMoveProblem =
  'LEAGUE_NOT_ACTIVE' | 'TRADES_CLOSED' | 'TEAM_ELIMINATED';

/**
 * Movimentos de elenco por fase da liga. Trocas só na fase de liga; no
 * mata-mata, quem está vivo dispensa e contrata, e o eliminado fica
 * congelado. A migração do mata-mata aplica a mesma regra no banco.
 */
export function rosterMoveProblem(
  leagueStatus: string,
  teamEliminated: boolean,
  move: RosterMove,
): RosterMoveProblem | null {
  if (leagueStatus !== 'regular' && leagueStatus !== 'playoffs') {
    return 'LEAGUE_NOT_ACTIVE';
  }
  if (teamEliminated) return 'TEAM_ELIMINATED';
  if (move === 'trade' && leagueStatus !== 'regular') return 'TRADES_CLOSED';
  return null;
}
