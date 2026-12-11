import { POSITIONS, type Position } from '../draft/draft-rules.js';
import { FORMATIONS, type FormationCode } from '../sports/formations.js';

/**
 * Regras puras de escalação, pontuação, substituição automática, tabela da
 * fase de liga e classificação. Os serviços chamam estas funções dentro das
 * transações; os testes unitários as exercitam isoladas.
 */

export const STARTERS = 11;
/** Vitória vale 3; empate e derrota, 0 (especificação). */
export const WIN_POINTS = 3;
/** Janela de correção de scouts depois do fechamento da rodada. */
export const SETTLE_AFTER_MS = 48 * 3_600_000;
/** Free agency abre às 10h de Brasília depois do fechamento (S do modelo). */
export const FA_OPENING_HOUR_BRT = 10;
/** Brasília não tem horário de verão desde 2019: UTC-3 fixo. */
const BRT_OFFSET_MS = -3 * 3_600_000;

// ---------------------------------------------------------------------------
// Escalação
// ---------------------------------------------------------------------------

export interface RosterPlayer {
  playerId: string;
  position: Position;
}

export type LineupProblem =
  | { code: 'DUPLICATE_PLAYER'; playerId: string }
  | { code: 'NOT_IN_ROSTER'; playerId: string }
  | {
      code: 'WRONG_POSITION_COUNT';
      position: Position;
      expected: number;
      got: number;
    };

export type LineupCheck =
  | { ok: true; starters: string[]; bench: string[] }
  | { ok: false; problems: LineupProblem[] };

/**
 * Confere a escalação contra o elenco e a formação. Cada posição precisa de
 * exatamente o que a formação pede; se o elenco não tem jogadores
 * suficientes da posição (depois de uma dispensa), todos os que tem entram
 * e o buraco pontua 0. Ninguém deixa buraco de propósito. O banco é o resto
 * do elenco, na ordem do elenco.
 */
export function checkLineup(
  roster: readonly RosterPlayer[],
  formation: FormationCode,
  starters: readonly string[],
): LineupCheck {
  const problems: LineupProblem[] = [];
  const byId = new Map(roster.map((p) => [p.playerId, p]));
  const seen = new Set<string>();
  const got = Object.fromEntries(POSITIONS.map((p) => [p, 0])) as Record<
    Position,
    number
  >;
  for (const id of starters) {
    if (seen.has(id)) {
      problems.push({ code: 'DUPLICATE_PLAYER', playerId: id });
      continue;
    }
    seen.add(id);
    const player = byId.get(id);
    if (!player) {
      problems.push({ code: 'NOT_IN_ROSTER', playerId: id });
      continue;
    }
    got[player.position]++;
  }
  if (problems.length === 0) {
    for (const position of POSITIONS) {
      const available = roster.filter((p) => p.position === position).length;
      const expected = Math.min(FORMATIONS[formation][position], available);
      if (got[position] !== expected) {
        problems.push({
          code: 'WRONG_POSITION_COUNT',
          position,
          expected,
          got: got[position],
        });
      }
    }
  }
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    starters: [...starters],
    bench: roster.filter((p) => !seen.has(p.playerId)).map((p) => p.playerId),
  };
}

export function describeLineupProblem(p: LineupProblem): string {
  switch (p.code) {
    case 'DUPLICATE_PLAYER':
      return `Jogador repetido: ${p.playerId}`;
    case 'NOT_IN_ROSTER':
      return `Jogador fora do elenco: ${p.playerId}`;
    case 'WRONG_POSITION_COUNT':
      return `${p.position}: a formação pede ${p.expected}, vieram ${p.got}`;
  }
}

// ---------------------------------------------------------------------------
// Pontuação
// ---------------------------------------------------------------------------

/** Arredonda para 2 casas, como o numeric(6,2) do banco. */
export const round2 = (n: number): number => Math.round(n * 100) / 100;

export interface ScoutLine {
  code: string;
  qty: number;
}

/**
 * Pontos de um jogador numa rodada: soma de quantidade × valor da liga,
 * só nos scouts que valem para a posição dele (SG só GOL, ZAG e LAT).
 * O serviço faz a mesma conta em SQL; esta versão documenta e testa a regra.
 */
export function playerPoints(
  scouts: readonly ScoutLine[],
  position: Position,
  table: ReadonlyMap<string, { points: number; positions: readonly string[] }>,
): number {
  let total = 0;
  for (const s of scouts) {
    const rule = table.get(s.code);
    if (!rule || !rule.positions.includes(position)) continue;
    total += s.qty * rule.points;
  }
  return round2(total);
}

export interface ScoredPlayer {
  playerId: string;
  position: Position;
  points: number;
  played: boolean;
}

export interface Sub {
  out: string;
  in: string;
}

export interface TeamScore {
  points: number;
  subs: Sub[];
}

/**
 * Total do time na rodada. Com withSubs (rodada fechada), o titular que não
 * entrou em campo é trocado pelo reserva da mesma posição que entrou e fez
 * mais pontos; cada reserva entra uma vez só (S do modelo). Só entra
 * reserva com pontuação positiva: com 0 ou negativo ele fica no banco e o
 * titular conta o que fez (0, por não ter jogado). Empate de pontos entre
 * reservas: o de menor id, só para o resultado ser estável.
 */
export function teamScore(
  starters: readonly ScoredPlayer[],
  bench: readonly ScoredPlayer[],
  withSubs: boolean,
): TeamScore {
  const used = new Set<string>();
  const subs: Sub[] = [];
  let total = 0;
  for (const s of starters) {
    if (s.played || !withSubs) {
      total += s.points;
      continue;
    }
    const sub = bench
      .filter(
        (b) =>
          b.position === s.position &&
          b.played &&
          b.points > 0 &&
          !used.has(b.playerId),
      )
      .sort(
        (a, b) => b.points - a.points || a.playerId.localeCompare(b.playerId),
      )[0];
    if (sub) {
      used.add(sub.playerId);
      subs.push({ out: s.playerId, in: sub.playerId });
      total += sub.points;
    } else {
      total += s.points;
    }
  }
  return { points: round2(total), subs };
}

/** Vencedor de um confronto: null em empate ou folga. */
export function matchupWinner(
  home: { teamId: string; points: number },
  away: { teamId: string; points: number } | null,
): string | null {
  if (!away || home.points === away.points) return null;
  return home.points > away.points ? home.teamId : away.teamId;
}

/** Próximo horário de abertura da free agency depois do fechamento. */
export function nextFaOpening(closedAt: Date): Date {
  const local = new Date(closedAt.getTime() + BRT_OFFSET_MS);
  const opening = Date.UTC(
    local.getUTCFullYear(),
    local.getUTCMonth(),
    local.getUTCDate(),
    FA_OPENING_HOUR_BRT,
  );
  const sameDay = local.getTime() < opening;
  return new Date(opening - BRT_OFFSET_MS + (sameDay ? 0 : 86_400_000));
}

// ---------------------------------------------------------------------------
// Tabela da fase de liga
// ---------------------------------------------------------------------------

export interface Pairing {
  /** Índice da rodada da fase de liga, a partir de 0. */
  round: number;
  home: string;
  /** null = folga. */
  away: string | null;
}

/**
 * Todos contra todos, só ida, pelo método do círculo: o primeiro time fica
 * parado e os outros giram. Com N ímpar entra um fantasma, e quem o
 * enfrenta folga. Mando alterna a cada rodada para ninguém ficar sempre em
 * casa (o mando só muda o lado da tela).
 */
export function roundRobin(teamIds: readonly string[]): Pairing[] {
  const slots: (string | null)[] = [...teamIds];
  if (slots.length % 2 === 1) slots.push(null);
  const n = slots.length;
  const out: Pairing[] = [];
  for (let round = 0; round < n - 1; round++) {
    for (let i = 0; i < n / 2; i++) {
      let a = slots[i]!;
      let b = slots[n - 1 - i]!;
      const flip = i === 0 ? round % 2 === 1 : i % 2 === 1;
      if (flip) [a, b] = [b, a];
      if (a === null && b === null) continue;
      if (a === null) out.push({ round, home: b!, away: null });
      else if (b === null) out.push({ round, home: a, away: null });
      else out.push({ round, home: a, away: b });
    }
    // Gira todos menos o primeiro.
    slots.splice(1, 0, slots.pop()!);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Classificação
// ---------------------------------------------------------------------------

export interface FinishedMatchup {
  home: string;
  away: string | null;
  homePoints: number;
  awayPoints: number | null;
  winner: string | null;
}

export interface StandingRow {
  teamId: string;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  tablePoints: number;
  fantasyPoints: number;
  /** Posição no confronto direto entre os empatados; null sem empate. */
  h2hRank: number | null;
  position: number;
}

/** Número estável de 32 bits a partir da semente da liga e do time. */
export function seededDraw(seed: number, teamId: string): number {
  let h = (seed ^ 0x811c9dc5) >>> 0;
  for (let i = 0; i < teamId.length; i++) {
    h ^= teamId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Classificação da fase de liga a partir dos confrontos finais.
 * Critérios: pontos na tabela (3 por vitória), pontos fantasy somados nos
 * confrontos, confronto direto entre os empatados (vitórias entre eles) e,
 * por último, sorteio fixo pela semente da liga (S do modelo). A folga não
 * vale nada: não conta jogo, vitória nem pontos fantasy.
 */
export function computeStandings(
  teamIds: readonly string[],
  matchups: readonly FinishedMatchup[],
  seed: number,
): StandingRow[] {
  const rows = new Map<string, StandingRow>(
    teamIds.map((id) => [
      id,
      {
        teamId: id,
        played: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        tablePoints: 0,
        fantasyPoints: 0,
        h2hRank: null,
        position: 0,
      },
    ]),
  );
  for (const m of matchups) {
    if (m.away === null || m.awayPoints === null) continue;
    const home = rows.get(m.home);
    const away = rows.get(m.away);
    if (!home || !away) continue;
    home.played++;
    away.played++;
    home.fantasyPoints += m.homePoints;
    away.fantasyPoints += m.awayPoints;
    if (m.winner === null) {
      home.draws++;
      away.draws++;
    } else {
      const [w, l] = m.winner === m.home ? [home, away] : [away, home];
      w.wins++;
      l.losses++;
    }
  }
  for (const r of rows.values()) {
    r.tablePoints = r.wins * WIN_POINTS;
    r.fantasyPoints = round2(r.fantasyPoints);
  }

  const primary = (a: StandingRow, b: StandingRow) =>
    b.tablePoints - a.tablePoints || b.fantasyPoints - a.fantasyPoints;
  const sorted = [...rows.values()].sort(primary);

  // Grupos empatados nos dois primeiros critérios: confronto direto.
  const out: StandingRow[] = [];
  for (let i = 0; i < sorted.length;) {
    let j = i + 1;
    while (j < sorted.length && primary(sorted[i]!, sorted[j]!) === 0) j++;
    const group = sorted.slice(i, j);
    if (group.length > 1) {
      const ids = new Set(group.map((g) => g.teamId));
      const h2hWins = new Map(group.map((g) => [g.teamId, 0]));
      for (const m of matchups) {
        if (m.winner && m.away && ids.has(m.home) && ids.has(m.away)) {
          h2hWins.set(m.winner, h2hWins.get(m.winner)! + 1);
        }
      }
      group.sort(
        (a, b) =>
          h2hWins.get(b.teamId)! - h2hWins.get(a.teamId)! ||
          seededDraw(seed, a.teamId) - seededDraw(seed, b.teamId),
      );
      group.forEach((g, k) => (g.h2hRank = k + 1));
    }
    out.push(...group);
    i = j;
  }
  out.forEach((r, k) => (r.position = k + 1));
  return out;
}
