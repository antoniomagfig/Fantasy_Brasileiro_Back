import { computeStandings, focusRound } from './brasileirao.js';

const clubs = [
  { id: 'a', shortName: 'AAA', badgeUrl: null },
  { id: 'b', shortName: 'BBB', badgeUrl: null },
  { id: 'c', shortName: 'CCC', badgeUrl: null },
];
const m = (
  round: number,
  home: string,
  away: string,
  hs: number,
  as: number,
) => ({
  round,
  homeClubId: home,
  awayClubId: away,
  homeScore: hs,
  awayScore: as,
  kickoffAt: null,
});

describe('computeStandings', () => {
  it('conta pontos, saldo e a sequência; clube sem jogo aparece zerado', () => {
    const table = computeStandings(clubs, [m(1, 'a', 'b', 2, 0)]);
    expect(table.map((r) => r.clubId)).toEqual(['a', 'c', 'b']);
    expect(table[0]).toMatchObject({
      position: 1,
      played: 1,
      points: 3,
      wins: 1,
      goalsFor: 2,
      goalDiff: 2,
      lastResults: ['V'],
    });
    expect(table[1]).toMatchObject({ played: 0, points: 0, lastResults: [] });
    expect(table[2]).toMatchObject({ losses: 1, goalDiff: -2 });
  });

  it('desempata por vitórias, saldo e gols marcados', () => {
    // a: 1V 1D (3 pts); b: 3E (3 pts) -> a na frente pelas vitórias.
    const table = computeStandings(clubs, [
      m(1, 'a', 'c', 1, 0),
      m(2, 'c', 'a', 3, 0),
      m(1, 'b', 'c', 1, 1),
      m(2, 'b', 'c', 0, 0),
      m(3, 'b', 'c', 2, 2),
    ]);
    expect(table.map((r) => r.clubId)).toEqual(['c', 'a', 'b']);
    expect(table[1]!.points).toBe(table[2]!.points);
  });

  it('guarda só os últimos 5 resultados, em ordem de rodada', () => {
    const games = [6, 5, 4, 3, 2, 1].map((r) =>
      r === 1 ? m(r, 'a', 'b', 0, 1) : m(r, 'a', 'b', 1, 0),
    );
    const a = computeStandings(clubs, games).find((r) => r.clubId === 'a')!;
    expect(a.lastResults).toEqual(['V', 'V', 'V', 'V', 'V']);
    expect(a.played).toBe(6);
  });
});

describe('focusRound', () => {
  it('última rodada começada; antes do início, a 1', () => {
    expect(
      focusRound([
        { number: 1, status: 'settled' },
        { number: 2, status: 'live' },
        { number: 3, status: 'scheduled' },
      ]),
    ).toBe(2);
    expect(focusRound([{ number: 1, status: 'scheduled' }])).toBe(1);
  });
});
