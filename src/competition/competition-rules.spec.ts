import type { Position } from '../draft/draft-rules.js';
import { FORMATIONS, type FormationCode } from '../sports/formations.js';
import {
  checkLineup,
  computeStandings,
  type FinishedMatchup,
  matchupWinner,
  nextFaOpening,
  playerPoints,
  roundRobin,
  type ScoredPlayer,
  seededDraw,
  teamScore,
} from './competition-rules.js';

/** Elenco de 18: 2 GOL, 4 ZAG, 3 LAT, 5 MEI, 4 ATA. */
const roster = (
  [
    ['g1', 'GOL'],
    ['g2', 'GOL'],
    ['z1', 'ZAG'],
    ['z2', 'ZAG'],
    ['z3', 'ZAG'],
    ['z4', 'ZAG'],
    ['l1', 'LAT'],
    ['l2', 'LAT'],
    ['l3', 'LAT'],
    ['m1', 'MEI'],
    ['m2', 'MEI'],
    ['m3', 'MEI'],
    ['m4', 'MEI'],
    ['m5', 'MEI'],
    ['a1', 'ATA'],
    ['a2', 'ATA'],
    ['a3', 'ATA'],
    ['a4', 'ATA'],
  ] as const
).map(([playerId, position]) => ({ playerId, position: position as Position }));

describe('checkLineup', () => {
  const s433 = [
    'g1',
    'z1',
    'z2',
    'l1',
    'l2',
    'm1',
    'm2',
    'm3',
    'a1',
    'a2',
    'a3',
  ];

  it('aceita 4-3-3 e manda o resto para o banco', () => {
    const r = checkLineup(roster, '4-3-3', s433);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.starters).toEqual(s433);
    expect(r.bench).toEqual(['g2', 'z3', 'z4', 'l3', 'm4', 'm5', 'a4']);
  });

  it('todas as formações do Cartola fecham com o elenco', () => {
    for (const f of Object.keys(FORMATIONS) as FormationCode[]) {
      const need = { ...FORMATIONS[f] } as Record<Position, number>;
      const starters = roster
        .filter((p) => need[p.position]-- > 0)
        .map((p) => p.playerId);
      expect(checkLineup(roster, f, starters).ok).toBe(true);
    }
  });

  it('formação errada, repetido e fora do elenco', () => {
    const wrong = checkLineup(roster, '3-5-2', s433);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) {
      expect(wrong.problems).toContainEqual({
        code: 'WRONG_POSITION_COUNT',
        position: 'LAT',
        expected: 0,
        got: 2,
      });
    }
    const dup = checkLineup(roster, '4-3-3', [...s433.slice(0, 10), 'g1']);
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.problems[0]!.code).toBe('DUPLICATE_PLAYER');
    const out = checkLineup(roster, '4-3-3', [...s433.slice(0, 10), 'x9']);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.problems[0]!.code).toBe('NOT_IN_ROSTER');
  });

  it('sem jogadores da posição, o buraco é aceito; buraco de propósito não', () => {
    const noGk = roster.filter((p) => p.position !== 'GOL');
    expect(checkLineup(noGk, '4-3-3', s433.slice(1)).ok).toBe(true);
    // Tem goleiro no elenco: não pode deixar o gol vazio.
    expect(checkLineup(roster, '4-3-3', s433.slice(1)).ok).toBe(false);
  });
});

describe('pontuação', () => {
  const table = new Map([
    ['GOAL', { points: 8, positions: ['GOL', 'ZAG', 'LAT', 'MEI', 'ATA'] }],
    ['CLEAN_SHEET', { points: 5, positions: ['GOL', 'ZAG', 'LAT'] }],
    [
      'FOUL_COMMITTED',
      { points: -0.3, positions: ['GOL', 'ZAG', 'LAT', 'MEI', 'ATA'] },
    ],
  ]);

  it('soma quantidade × valor e respeita a posição do scout', () => {
    const scouts = [
      { code: 'GOAL', qty: 1 },
      { code: 'CLEAN_SHEET', qty: 1 },
      { code: 'FOUL_COMMITTED', qty: 3 },
    ];
    expect(playerPoints(scouts, 'ZAG', table)).toBe(12.1);
    // SG não vale para meia.
    expect(playerPoints(scouts, 'MEI', table)).toBe(7.1);
    // Scout fora da tabela da liga é ignorado.
    expect(playerPoints([{ code: 'XYZ', qty: 2 }], 'ATA', table)).toBe(0);
  });

  const p = (
    playerId: string,
    position: Position,
    points: number,
    played = true,
  ): ScoredPlayer => ({ playerId, position, points, played });

  it('parcial não substitui; final troca pelo reserva da posição com mais pontos', () => {
    const starters = [
      p('a1', 'ATA', 5),
      p('a2', 'ATA', 0, false),
      p('z1', 'ZAG', 0, false),
    ];
    const bench = [
      p('b1', 'ATA', 3),
      p('b2', 'ATA', 7),
      p('b3', 'ATA', 9, false),
      p('b4', 'MEI', 10),
    ];
    expect(teamScore(starters, bench, false)).toEqual({ points: 5, subs: [] });
    // b3 fez "mais" mas não jogou; MEI não cobre ZAG; zagueiro sem reserva = 0.
    expect(teamScore(starters, bench, true)).toEqual({
      points: 12,
      subs: [{ out: 'a2', in: 'b2' }],
    });
  });

  it('cada reserva entra uma vez só', () => {
    const starters = [p('a1', 'ATA', 0, false), p('a2', 'ATA', 0, false)];
    const bench = [p('b1', 'ATA', 2), p('b2', 'ATA', 4)];
    expect(teamScore(starters, bench, true)).toEqual({
      points: 6,
      subs: [
        { out: 'a1', in: 'b2' },
        { out: 'a2', in: 'b1' },
      ],
    });
  });

  it('reserva com pontuação negativa ou zero não entra; titular fica com 0', () => {
    const starters = [
      p('a1', 'ATA', 0, false),
      p('a2', 'ATA', 0, false),
      p('m1', 'MEI', 0, false),
    ];
    const bench = [p('b1', 'ATA', -1.5), p('b2', 'ATA', 3), p('b3', 'MEI', 0)];
    expect(teamScore(starters, bench, true)).toEqual({
      points: 3,
      subs: [{ out: 'a1', in: 'b2' }],
    });
    // Só negativos no banco: ninguém entra.
    expect(
      teamScore([p('a1', 'ATA', 0, false)], [p('b1', 'ATA', -2)], true),
    ).toEqual({ points: 0, subs: [] });
  });

  it('vencedor: maior pontuação; empate e folga sem vencedor', () => {
    expect(
      matchupWinner({ teamId: 'a', points: 50 }, { teamId: 'b', points: 49.9 }),
    ).toBe('a');
    expect(
      matchupWinner({ teamId: 'a', points: 40 }, { teamId: 'b', points: 49.9 }),
    ).toBe('b');
    expect(
      matchupWinner({ teamId: 'a', points: 40 }, { teamId: 'b', points: 40 }),
    ).toBeNull();
    expect(matchupWinner({ teamId: 'a', points: 40 }, null)).toBeNull();
  });

  it('free agency abre às 10h de Brasília depois do fechamento', () => {
    // Domingo 21h de Brasília = segunda 00h UTC → segunda 10h BRT (13h UTC).
    expect(nextFaOpening(new Date('2026-11-30T00:00:00Z')).toISOString()).toBe(
      '2026-11-30T13:00:00.000Z',
    );
    // Segunda 9h BRT → mesmo dia 10h.
    expect(nextFaOpening(new Date('2026-11-30T12:00:00Z')).toISOString()).toBe(
      '2026-11-30T13:00:00.000Z',
    );
    // Segunda 10h BRT em ponto → terça.
    expect(nextFaOpening(new Date('2026-11-30T13:00:00Z')).toISOString()).toBe(
      '2026-12-01T13:00:00.000Z',
    );
  });
});

describe('roundRobin', () => {
  for (const n of [4, 5, 6, 7, 10, 11, 12]) {
    it(`${n} times: todos se enfrentam uma vez, um jogo por rodada`, () => {
      const teams = Array.from({ length: n }, (_, i) => `t${i}`);
      const pairings = roundRobin(teams);
      const rounds = n % 2 === 0 ? n - 1 : n;
      expect(new Set(pairings.map((p) => p.round)).size).toBe(rounds);

      const seen = new Set<string>();
      for (const p of pairings.filter((x) => x.away)) {
        const key = [p.home, p.away!]
          .sort((a, b) => a.localeCompare(b))
          .join('|');
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
      expect(seen.size).toBe((n * (n - 1)) / 2);

      for (let r = 0; r < rounds; r++) {
        const inRound = pairings
          .filter((p) => p.round === r)
          .flatMap((p) => (p.away ? [p.home, p.away] : [p.home]));
        expect(new Set(inRound).size).toBe(n);
        expect(inRound).toHaveLength(n);
      }

      const byes = pairings.filter((p) => !p.away).map((p) => p.home);
      if (n % 2 === 1) expect(new Set(byes).size).toBe(n);
      else expect(byes).toHaveLength(0);

      // Mando equilibrado: ninguém joga mais de metade + 1 em casa.
      for (const t of teams) {
        const home = pairings.filter((p) => p.away && p.home === t).length;
        expect(home).toBeLessThanOrEqual(Math.ceil((n - 1) / 2) + 1);
      }
    });
  }
});

describe('computeStandings', () => {
  const m = (
    home: string,
    away: string | null,
    hp: number,
    ap: number | null,
  ): FinishedMatchup => ({
    home,
    away,
    homePoints: hp,
    awayPoints: ap,
    winner: away === null || hp === ap ? null : hp > ap! ? home : away,
  });

  it('pontos, depois pontos fantasy; folga não conta', () => {
    const rows = computeStandings(
      ['a', 'b', 'c', 'd'],
      [m('a', 'b', 60, 50), m('c', 'd', 40, 40), m('a', null, 99, null)],
      1,
    );
    expect(rows.map((r) => r.teamId).slice(0, 2)).toEqual(['a', 'b']);
    const a = rows[0]!;
    expect(a).toMatchObject({
      played: 1,
      wins: 1,
      tablePoints: 3,
      fantasyPoints: 60,
      position: 1,
    });
    expect(rows[1]).toMatchObject({
      teamId: 'b',
      losses: 1,
      fantasyPoints: 50,
    });
    // c e d empatam em tudo e se enfrentaram empatando: decide o sorteio fixo.
    expect(rows[2]!.draws).toBe(1);
    expect(rows[2]!.h2hRank).toBe(1);
    expect(rows[3]!.h2hRank).toBe(2);
  });

  it('confronto direto desempata quem tem mesmos pontos e pontos fantasy', () => {
    // x e y: 1 vitória e 100 pontos cada; y venceu x.
    const rows = computeStandings(
      ['x', 'y', 'z', 'w'],
      [
        m('y', 'x', 50, 40),
        m('x', 'z', 60, 10),
        m('y', 'w', 50, 60),
        m('z', 'w', 0, 1),
      ],
      7,
    );
    const ids = rows.map((r) => r.teamId);
    expect(rows.find((r) => r.teamId === 'x')!.fantasyPoints).toBe(100);
    expect(rows.find((r) => r.teamId === 'y')!.fantasyPoints).toBe(100);
    expect(ids.indexOf('y')).toBeLessThan(ids.indexOf('x'));
    expect(rows.find((r) => r.teamId === 'y')!.h2hRank).toBe(1);
  });

  it('o sorteio fixo é estável para a mesma semente', () => {
    expect(seededDraw(1, 'abc')).toBe(seededDraw(1, 'abc'));
    expect(seededDraw(1, 'abc')).not.toBe(seededDraw(2, 'abc'));
  });
});
