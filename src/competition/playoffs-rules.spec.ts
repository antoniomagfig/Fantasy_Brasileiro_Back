import {
  firstStage,
  nextStage,
  playoffStages,
  playoffTeams,
  playoffWinner,
  rosterMoveProblem,
} from './playoffs-rules.js';

const ranking = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9', 't10'];
const pairs = (ms: ReturnType<typeof firstStage>) =>
  ms.map((m) => [m.slot, m.home.seed, m.away.seed]);

describe('mata-mata', () => {
  it('fases e times por formato', () => {
    expect(playoffStages('semi')).toEqual(['semi', 'final']);
    expect(playoffStages('quarters')).toEqual(['quarter', 'semi', 'final']);
    expect(playoffTeams('semi')).toBe(4);
    expect(playoffTeams('quarters')).toBe(8);
  });

  it('semi: 1x4 e 2x3, mandante é a melhor campanha', () => {
    const ms = firstStage('semi', ranking);
    expect(pairs(ms)).toEqual([
      [1, 1, 4],
      [2, 2, 3],
    ]);
    expect(ms.every((m) => m.stage === 'semi')).toBe(true);
    expect(ms[0]!.home.teamId).toBe('t1');
    expect(ms[0]!.away.teamId).toBe('t4');
  });

  it('liga de 4 times: todos no mata-mata', () => {
    const ms = firstStage('semi', ['a', 'b', 'c', 'd']);
    expect(ms.flatMap((m) => [m.home.teamId, m.away.teamId]).sort()).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  });

  it('quartas: 1x8, 4x5, 3x6, 2x7; 1 e 2 em lados opostos', () => {
    const qf = firstStage('quarters', ranking);
    expect(pairs(qf)).toEqual([
      [1, 1, 8],
      [2, 4, 5],
      [3, 3, 6],
      [4, 2, 7],
    ]);
    // Favoritos vencem: semis 1x4 e 2x3.
    const sf = nextStage(
      'quarter',
      qf.map((m) => ({ slot: m.slot, ...m.home })),
    );
    expect(pairs(sf)).toEqual([
      [1, 1, 4],
      [2, 2, 3],
    ]);
    expect(sf[0]!.stage).toBe('semi');
  });

  it('zebra: o seed pior vira visitante e a ordem dos slots se mantém', () => {
    const sf = nextStage('quarter', [
      { slot: 1, teamId: 't8', seed: 8 },
      { slot: 2, teamId: 't4', seed: 4 },
      { slot: 3, teamId: 't6', seed: 6 },
      { slot: 4, teamId: 't2', seed: 2 },
    ]);
    expect(pairs(sf)).toEqual([
      [1, 4, 8],
      [2, 2, 6],
    ]);
    const final = nextStage('semi', [
      { slot: 1, teamId: 't8', seed: 8 },
      { slot: 2, teamId: 't6', seed: 6 },
    ]);
    expect(final).toEqual([
      {
        stage: 'final',
        slot: 1,
        home: { teamId: 't6', seed: 6 },
        away: { teamId: 't8', seed: 8 },
      },
    ]);
  });

  it('não gera fase depois da final nem com chave incompleta', () => {
    expect(() => nextStage('final', [])).toThrow();
    expect(() =>
      nextStage('semi', [{ slot: 1, teamId: 'a', seed: 1 }]),
    ).toThrow();
    expect(() => firstStage('quarters', ranking.slice(0, 7))).toThrow();
  });

  it('vencedor: mais pontos; empate, melhor campanha', () => {
    const home = { teamId: 'a', seed: 1, points: 50 };
    const away = { teamId: 'b', seed: 4, points: 60 };
    expect(playoffWinner(home, away)).toBe('b');
    expect(playoffWinner(home, { ...away, points: 50 })).toBe('a');
    // Mesmo se o melhor seed estiver como visitante.
    expect(
      playoffWinner({ ...away, points: 50 }, { ...home, points: 50 }),
    ).toBe('a');
  });
});

describe('elenco por fase', () => {
  it('fase de liga: tudo liberado', () => {
    for (const move of ['add', 'drop', 'trade'] as const) {
      expect(rosterMoveProblem('regular', false, move)).toBeNull();
    }
  });

  it('mata-mata: ninguém troca; vivos dispensam e contratam', () => {
    expect(rosterMoveProblem('playoffs', false, 'trade')).toBe('TRADES_CLOSED');
    expect(rosterMoveProblem('playoffs', false, 'add')).toBeNull();
    expect(rosterMoveProblem('playoffs', false, 'drop')).toBeNull();
  });

  it('eliminado congelado; liga terminada não mexe', () => {
    for (const move of ['add', 'drop', 'trade'] as const) {
      expect(rosterMoveProblem('playoffs', true, move)).toBe('TEAM_ELIMINATED');
      expect(rosterMoveProblem('finished', false, move)).toBe(
        'LEAGUE_NOT_ACTIVE',
      );
    }
  });
});
