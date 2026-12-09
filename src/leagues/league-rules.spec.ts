import {
  checkSettings,
  defaultStartRound,
  generateInviteCode,
  isValidScoutPoints,
  latestStartRound,
  leagueEndRound,
  leagueTotalRounds,
  normalizeInviteCode,
} from './league-rules.js';

describe('rodadas da liga', () => {
  it.each([
    [4, 'semi', 5], // 3 + 2
    [5, 'semi', 7], // 5 (folga) + 2
    [10, 'semi', 11],
    [10, 'quarters', 12],
    [12, 'quarters', 14], // máximo da especificação
  ] as const)('%i times com %s = %i rodadas', (size, format, total) => {
    expect(leagueTotalRounds(size, format)).toBe(total);
  });

  it('última rodada de início para terminar na 38', () => {
    expect(latestStartRound(12, 'quarters')).toBe(25);
    expect(
      leagueEndRound({ size: 12, playoffFormat: 'quarters', startRound: 25 }),
    ).toBe(38);
  });
});

describe('checkSettings', () => {
  const base = {
    size: 10,
    startRound: 10,
    playoffFormat: 'semi' as const,
    pickSeconds: 30,
    faAddsPerRound: 3,
  };

  it('aceita a configuração padrão', () => {
    expect(checkSettings(base, 5)).toBeNull();
  });

  it('quartas só a partir de 8 times', () => {
    expect(
      checkSettings({ ...base, size: 7, playoffFormat: 'quarters' }, 1),
    ).toBe('PLAYOFF_FORMAT_NEEDS_8');
    expect(
      checkSettings({ ...base, size: 8, playoffFormat: 'quarters' }, 1),
    ).toBeNull();
  });

  it('não começa numa rodada que já travou', () => {
    expect(checkSettings({ ...base, startRound: 4 }, 5)).toBe(
      'START_ROUND_PASSED',
    );
  });

  it('sem nenhuma rodada aberta (temporada encerrada), explica isso', () => {
    expect(checkSettings(base, null)).toBe('NO_OPEN_ROUND');
  });

  it('a liga precisa caber nas 38 rodadas', () => {
    expect(checkSettings({ ...base, startRound: 28 }, 1)).toBeNull();
    expect(checkSettings({ ...base, startRound: 29 }, 1)).toBe(
      'ROUNDS_DONT_FIT',
    );
  });
});

describe('defaultStartRound', () => {
  it('usa a primeira rodada aberta', () => {
    expect(defaultStartRound(12, 10, 'semi')).toBe(12);
  });

  it('null quando a liga não cabe mais', () => {
    expect(defaultStartRound(30, 10, 'semi')).toBeNull();
    expect(defaultStartRound(null, 10, 'semi')).toBeNull();
  });
});

describe('código de convite', () => {
  it('gera 8 caracteres sem 0, O, 1 e I', () => {
    for (let i = 0; i < 200; i++) {
      expect(generateInviteCode()).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    }
  });

  it('normaliza o que o usuário digita', () => {
    expect(normalizeInviteCode(' abcd-efgh ')).toBe('ABCDEFGH');
  });
});

describe('isValidScoutPoints', () => {
  it.each([
    [8, true],
    [-0.3, true],
    [1.25, true],
    [10, true],
    [-10, true],
    [10.01, false],
    [1.234, false],
    [Number.NaN, false],
  ])('%d → %s', (points, ok) => {
    expect(isValidScoutPoints(points)).toBe(ok);
  });
});
