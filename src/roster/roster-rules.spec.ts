import {
  freeAgencyWindow,
  freeSlots,
  repairLineup,
  type RosterEntry,
  tradeShapeProblem,
} from './roster-rules.js';

const at = (iso: string) => new Date(iso);
const NOW = at('2026-06-10T15:00:00Z');

describe('freeAgencyWindow', () => {
  it('comissário fecha: fechada mesmo com a janela do calendário aberta', () => {
    expect(
      freeAgencyWindow({
        now: NOW,
        roundsInProgress: 0,
        next: { locksAt: at('2026-06-13T19:00:00Z') },
        lastOpensAt: null,
        mode: 'closed',
      }),
    ).toMatchObject({ open: false, reason: 'COMMISSIONER_CLOSED' });
  });

  it('comissário abre: não espera o horário fixo', () => {
    expect(
      freeAgencyWindow({
        now: NOW,
        roundsInProgress: 0,
        next: { locksAt: at('2026-06-13T19:00:00Z') },
        lastOpensAt: at('2026-06-11T13:00:00Z'),
        mode: 'open',
      }),
    ).toMatchObject({ open: true, reason: null });
  });

  it('comissário abre, mas rodada em andamento continua fechando', () => {
    expect(
      freeAgencyWindow({
        now: NOW,
        roundsInProgress: 1,
        next: { locksAt: at('2026-06-20T19:00:00Z') },
        lastOpensAt: null,
        mode: 'open',
      }),
    ).toMatchObject({ open: false, reason: 'ROUND_IN_PROGRESS' });
  });

  it('aberta antes da primeira rodada fechada (logo depois do draft)', () => {
    expect(
      freeAgencyWindow({
        now: NOW,
        roundsInProgress: 0,
        next: { locksAt: at('2026-06-13T19:00:00Z') },
        lastOpensAt: null,
      }),
    ).toEqual({
      open: true,
      reason: null,
      opensAt: null,
      closesAt: at('2026-06-13T19:00:00Z'),
    });
  });

  it('fechada com rodada travada ou ao vivo', () => {
    const w = freeAgencyWindow({
      now: NOW,
      roundsInProgress: 1,
      next: { locksAt: at('2026-06-20T19:00:00Z') },
      lastOpensAt: at('2026-06-01T13:00:00Z'),
    });
    expect(w.open).toBe(false);
    expect(w.reason).toBe('ROUND_IN_PROGRESS');
  });

  it('espera o horário fixo depois do fechamento', () => {
    const w = freeAgencyWindow({
      now: NOW,
      roundsInProgress: 0,
      next: { locksAt: at('2026-06-13T19:00:00Z') },
      lastOpensAt: at('2026-06-11T13:00:00Z'),
    });
    expect(w).toMatchObject({
      open: false,
      reason: 'NOT_OPEN_YET',
      opensAt: at('2026-06-11T13:00:00Z'),
    });
  });

  it('abre a partir de fa_opens_at e fecha na trava', () => {
    const base = {
      roundsInProgress: 0,
      next: { locksAt: at('2026-06-13T19:00:00Z') },
      lastOpensAt: at('2026-06-10T13:00:00Z'),
    };
    expect(freeAgencyWindow({ ...base, now: NOW }).open).toBe(true);
    expect(
      freeAgencyWindow({ ...base, now: at('2026-06-13T19:00:00Z') }).reason,
    ).toBe('NO_OPEN_ROUND');
  });

  it('fechada sem próxima rodada (fim da temporada)', () => {
    expect(
      freeAgencyWindow({
        now: NOW,
        roundsInProgress: 0,
        next: null,
        lastOpensAt: null,
      }).reason,
    ).toBe('NO_OPEN_ROUND');
  });

  it('rodada sem horário de trava (replay) fica aberta', () => {
    expect(
      freeAgencyWindow({
        now: NOW,
        roundsInProgress: 0,
        next: { locksAt: null },
        lastOpensAt: at('2026-06-10T14:59:00Z'),
      }).open,
    ).toBe(true);
  });
});

describe('freeSlots', () => {
  it('menores números livres até o tamanho do elenco', () => {
    expect(freeSlots([1, 2, 4], 15, 2)).toEqual([3, 5]);
    expect(freeSlots([], 15, 1)).toEqual([1]);
  });

  it('null quando não cabe', () => {
    const full = Array.from({ length: 15 }, (_, i) => i + 1);
    expect(freeSlots(full, 15, 1)).toBeNull();
    expect(freeSlots(full.slice(0, 14), 15, 2)).toBeNull();
    // Slot 16 existe no banco, mas a liga é de 15.
    expect(freeSlots(full.slice(0, 14), 15, 1)).toEqual([15]);
  });
});

describe('repairLineup', () => {
  // 4-3-3: GOL 1, ZAG 2, LAT 2, MEI 3, ATA 3.
  const starters: RosterEntry[] = [
    { playerId: 'g1', position: 'GOL' },
    { playerId: 'z1', position: 'ZAG' },
    { playerId: 'z2', position: 'ZAG' },
    { playerId: 'l1', position: 'LAT' },
    { playerId: 'l2', position: 'LAT' },
    { playerId: 'm1', position: 'MEI' },
    { playerId: 'm2', position: 'MEI' },
    { playerId: 'm3', position: 'MEI' },
    { playerId: 'a1', position: 'ATA' },
    { playerId: 'a2', position: 'ATA' },
    { playerId: 'a3', position: 'ATA' },
  ];
  const bench: RosterEntry[] = [
    { playerId: 'g2', position: 'GOL' },
    { playerId: 'a4', position: 'ATA' },
    { playerId: 'a5', position: 'ATA' },
  ];
  const lineup = [
    ...starters.map((p) => ({
      playerId: p.playerId,
      role: 'starter' as const,
    })),
    ...bench.map((p) => ({ playerId: p.playerId, role: 'bench' as const })),
  ];
  const without = (id: string) =>
    [...starters, ...bench].filter((p) => p.playerId !== id);

  it('titular dispensado: o primeiro reserva da posição assume', () => {
    const out = repairLineup('4-3-3', without('a1'), lineup);
    expect(out.starters).toHaveLength(11);
    expect(out.starters).toContain('a4');
    expect(out.starters).not.toContain('a1');
    expect(out.bench).toEqual(['g2', 'a5']);
  });

  it('contratado da mesma posição assume antes do banco', () => {
    const roster = [
      ...without('a1'),
      { playerId: 'n1', position: 'ATA' as const },
    ];
    const out = repairLineup('4-3-3', roster, lineup, ['n1']);
    expect(out.starters).toContain('n1');
    expect(out.bench).toEqual(['g2', 'a4', 'a5']);
  });

  it('contratado de outra posição vai para o banco', () => {
    const roster = [
      ...starters,
      ...bench,
      { playerId: 'n1', position: 'MEI' as const },
    ];
    const out = repairLineup('4-3-3', roster, lineup, ['n1']);
    expect(out.starters).toEqual(starters.map((p) => p.playerId));
    expect(out.bench).toEqual(['n1', 'g2', 'a4', 'a5']);
  });

  it('sem reserva da posição fica o buraco', () => {
    const out = repairLineup('4-3-3', without('l1'), lineup);
    expect(out.starters).toHaveLength(10);
    expect(out.bench).toEqual(['g2', 'a4', 'a5']);
  });

  it('não mexe em quem já estava certo', () => {
    const out = repairLineup('4-3-3', [...starters, ...bench], lineup);
    expect(out.starters).toEqual(starters.map((p) => p.playerId));
    expect(out.bench).toEqual(bench.map((p) => p.playerId));
  });
});

describe('tradeShapeProblem', () => {
  const base = {
    give: ['a'],
    get: ['b'],
    proposerRosterCount: 18,
    receiverRosterCount: 18,
    rosterSize: 18,
  };

  it('1 por 1 com elencos cheios vale', () => {
    expect(tradeShapeProblem(base)).toBeNull();
  });

  it('cada lado precisa de alguém', () => {
    expect(tradeShapeProblem({ ...base, give: [] })).toBe('EMPTY_SIDE');
  });

  it('jogador repetido', () => {
    expect(tradeShapeProblem({ ...base, get: ['a'] })).toBe('DUPLICATE_PLAYER');
  });

  it('2 por 1 só se quem recebe dois tiver vaga', () => {
    expect(tradeShapeProblem({ ...base, get: ['b', 'c'] })).toBe(
      'PROPOSER_ROSTER_OVERFLOW',
    );
    expect(
      tradeShapeProblem({ ...base, get: ['b', 'c'], proposerRosterCount: 17 }),
    ).toBeNull();
    expect(
      tradeShapeProblem({
        ...base,
        give: ['a', 'c'],
        proposerRosterCount: 17,
      }),
    ).toBe('RECEIVER_ROSTER_OVERFLOW');
  });

  it('no máximo 5 por lado', () => {
    expect(
      tradeShapeProblem({
        ...base,
        give: ['1', '2', '3', '4', '5', '6'],
        get: ['b'],
      }),
    ).toBe('TOO_MANY_PLAYERS');
  });
});
