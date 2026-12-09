/**
 * Brasileirão de verdade (fora das ligas): classificação dos clubes,
 * jogos de uma rodada e quem mais pontuou nela pela tabela padrão.
 * Tudo sai das partidas e scouts já importados do provedor.
 */

export type MatchResult = 'V' | 'E' | 'D';

export interface FinishedMatch {
  homeClubId: string;
  awayClubId: string;
  homeScore: number;
  awayScore: number;
  /** Ordem dos jogos, para a sequência de resultados. */
  kickoffAt: Date | null;
  round: number;
}

export interface ClubInfo {
  id: string;
  shortName: string;
  badgeUrl: string | null;
}

export interface ClubStanding {
  position: number;
  clubId: string;
  shortName: string;
  badgeUrl: string | null;
  played: number;
  points: number;
  wins: number;
  draws: number;
  losses: number;
  goalsFor: number;
  goalsAgainst: number;
  goalDiff: number;
  /** Últimos 5 resultados, do mais antigo ao mais recente. */
  lastResults: MatchResult[];
}

export const LAST_RESULTS = 5;

/**
 * Tabela com os critérios do Brasileirão que dá para tirar dos placares:
 * pontos, vitórias, saldo de gols e gols marcados. Confronto direto e
 * cartões ficam de fora; o desempate final é a sigla, só para a ordem ser
 * estável.
 */
export function computeStandings(
  clubs: readonly ClubInfo[],
  matches: readonly FinishedMatch[],
): ClubStanding[] {
  const rows = new Map(
    clubs.map((c) => [
      c.id,
      {
        clubId: c.id,
        shortName: c.shortName,
        badgeUrl: c.badgeUrl,
        played: 0,
        points: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        goalsFor: 0,
        goalsAgainst: 0,
        goalDiff: 0,
        lastResults: [] as MatchResult[],
      },
    ]),
  );
  const ordered = [...matches].sort(
    (a, b) =>
      a.round - b.round ||
      (a.kickoffAt?.getTime() ?? 0) - (b.kickoffAt?.getTime() ?? 0),
  );
  for (const m of ordered) {
    const sides = [
      [m.homeClubId, m.homeScore, m.awayScore],
      [m.awayClubId, m.awayScore, m.homeScore],
    ] as const;
    for (const [clubId, scored, conceded] of sides) {
      const row = rows.get(clubId);
      if (!row) continue;
      const result: MatchResult =
        scored > conceded ? 'V' : scored === conceded ? 'E' : 'D';
      row.played++;
      row.goalsFor += scored;
      row.goalsAgainst += conceded;
      if (result === 'V') {
        row.wins++;
        row.points += 3;
      } else if (result === 'E') {
        row.draws++;
        row.points += 1;
      } else {
        row.losses++;
      }
      row.lastResults.push(result);
    }
  }
  return [...rows.values()]
    .map((r) => ({
      ...r,
      goalDiff: r.goalsFor - r.goalsAgainst,
      lastResults: r.lastResults.slice(-LAST_RESULTS),
    }))
    .sort(
      (a, b) =>
        b.points - a.points ||
        b.wins - a.wins ||
        b.goalDiff - a.goalDiff ||
        b.goalsFor - a.goalsFor ||
        a.shortName.localeCompare(b.shortName),
    )
    .map((r, i) => ({ position: i + 1, ...r }));
}

/**
 * Rodada mostrada por padrão: a última que já começou (em andamento ou
 * encerrada); antes da primeira, a 1.
 */
export function focusRound(
  rounds: readonly { number: number; status: string }[],
): number {
  const started = rounds
    .filter((r) => r.status !== 'scheduled')
    .map((r) => r.number);
  return started.length > 0 ? Math.max(...started) : 1;
}
