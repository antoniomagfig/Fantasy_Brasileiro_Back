import { FORMATIONS, type FormationCode } from '../sports/formations.js';
import {
  allowedPositions,
  canStillField,
  countPositions,
  draftRound,
  emptyCounts,
  formationFromEnum,
  formationToEnum,
  initialLineup,
  missingFor,
  type Position,
  POSITIONS,
  shuffle,
  slotForPick,
  totalPicks,
} from './draft-rules.js';

describe('ordem snake', () => {
  it('10 times: 1..10, depois 10..1', () => {
    const first = Array.from({ length: 10 }, (_, i) => slotForPick(i + 1, 10));
    const second = Array.from({ length: 10 }, (_, i) =>
      slotForPick(i + 11, 10),
    );
    expect(first).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(second).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(slotForPick(21, 10)).toBe(1);
  });

  it('cada time escolhe rosterSize vezes (15 a 18), uma por rodada', () => {
    for (const size of [15, 16, 17, 18]) {
      for (const n of [4, 7, 12]) {
        const perSlot = new Map<number, number[]>();
        for (let p = 1; p <= totalPicks(n, size); p++) {
          const slot = slotForPick(p, n);
          perSlot.set(slot, [...(perSlot.get(slot) ?? []), draftRound(p, n)]);
        }
        expect(perSlot.size).toBe(n);
        for (const rounds of perSlot.values()) {
          expect(rounds).toEqual(Array.from({ length: size }, (_, i) => i + 1));
        }
      }
    }
  });

  it('a virada dá duas escolhas seguidas ao mesmo time', () => {
    expect(slotForPick(4, 4)).toBe(4);
    expect(slotForPick(5, 4)).toBe(4);
    expect(slotForPick(8, 4)).toBe(1);
    expect(slotForPick(9, 4)).toBe(1);
  });
});

describe('sorteio', () => {
  it('é uma permutação e não muda a entrada', () => {
    const teams = ['a', 'b', 'c', 'd', 'e'];
    const out = shuffle(teams);
    expect([...out].sort()).toEqual(teams);
    expect(teams).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('usa o gerador recebido (Fisher-Yates)', () => {
    expect(shuffle([1, 2, 3, 4], () => 0)).toEqual([2, 3, 4, 1]);
  });

  it('todas as posições aparecem para o primeiro slot', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 400; i++) seen.add(shuffle(['a', 'b', 'c', 'd'])[0]!);
    expect(seen.size).toBe(4);
  });
});

describe('formação ainda possível', () => {
  it('conta o que falta para cada formação', () => {
    expect(missingFor('4-3-3', emptyCounts())).toBe(11);
    const c = countPositions(['GOL', 'ZAG', 'ZAG', 'ZAG']);
    expect(missingFor('3-4-3', c)).toBe(7);
    expect(missingFor('4-3-3', c)).toBe(8);
  });

  it('17 atacantes não deixam a 18ª escolha ser outro atacante', () => {
    const counts = { ...emptyCounts(), ATA: 17 };
    expect(canStillField(counts, 1)).toBe(false);
    expect(allowedPositions({ ...emptyCounts(), ATA: 10 }, 10)).toEqual([
      'GOL',
      'ZAG',
      'LAT',
      'MEI',
    ]);
  });

  it('sem goleiro, a última escolha tem de ser goleiro', () => {
    const counts = { ...emptyCounts(), ZAG: 5, LAT: 2, MEI: 5, ATA: 5 };
    expect(allowedPositions(counts, 17)).toEqual(['GOL']);
  });

  it('elenco completo não escolhe mais', () => {
    expect(allowedPositions({ ...emptyCounts(), MEI: 18 }, 18)).toEqual([]);
    expect(allowedPositions({ ...emptyCounts(), MEI: 15 }, 15, 15)).toEqual([]);
  });

  it('elenco de 15 tem menos folga: sem goleiro na 15ª, só goleiro', () => {
    const counts = { ...emptyCounts(), ZAG: 4, LAT: 2, MEI: 4, ATA: 4 };
    expect(allowedPositions(counts, 14, 15)).toEqual(['GOL']);
    // O mesmo elenco num draft de 18 ainda tem 4 escolhas de folga.
    expect(allowedPositions(counts, 14, 18)).toEqual(POSITIONS);
  });

  it('qualquer sequência aceita pela regra fecha uma formação', () => {
    // Escolhe posições ao acaso entre as permitidas, 500 elencos.
    for (let run = 0; run < 500; run++) {
      const size = 15 + (run % 4);
      const picked: Position[] = [];
      for (let i = 0; i < size; i++) {
        const allowed = allowedPositions(countPositions(picked), i, size);
        expect(allowed.length).toBeGreaterThan(0);
        picked.push(allowed[Math.floor(Math.random() * allowed.length)]!);
      }
      const counts = countPositions(picked);
      expect(
        (Object.keys(FORMATIONS) as FormationCode[]).some(
          (f) => missingFor(f, counts) === 0,
        ),
      ).toBe(true);
    }
  });
});

describe('escalação inicial', () => {
  const roster = (positions: Position[]) =>
    positions.map((position, i) => ({
      playerId: `p${i + 1}`,
      position,
      pickNo: i + 1,
    }));

  it('usa a formação do time quando dá e escala as primeiras escolhas', () => {
    const players = roster([
      'ATA', 'ATA', 'ATA', 'ATA', 'MEI', 'MEI', 'MEI', 'MEI', 'ZAG',
      'ZAG', 'ZAG', 'LAT', 'LAT', 'LAT', 'GOL', 'GOL', 'MEI', 'ZAG',
    ]); // prettier-ignore
    const lineup = initialLineup(players, '4-3-3')!;
    expect(lineup.formation).toBe('4-3-3');
    expect(lineup.starters).toHaveLength(11);
    expect(lineup.bench).toHaveLength(7);
    expect(lineup.starters).toContain('p1');
    expect(lineup.bench).toContain('p4'); // 4º atacante
    expect(lineup.starters).toContain('p15'); // 1º goleiro
    expect(lineup.bench).toContain('p16');
  });

  it('cai para outra formação quando a do time não fecha', () => {
    const players = roster([
      'GOL', 'ZAG', 'ZAG', 'ZAG', 'MEI', 'MEI', 'MEI', 'MEI', 'MEI',
      'ATA', 'ATA', 'ATA', 'ATA', 'MEI', 'ZAG', 'GOL', 'ATA', 'MEI',
    ]); // prettier-ignore
    const lineup = initialLineup(players, '4-3-3')!;
    expect(lineup.formation).toBe('3-4-3');
  });

  it('sem formação possível devolve null', () => {
    expect(initialLineup(roster(Array(18).fill('ATA')), '4-3-3')).toBeNull();
  });
});

describe('nomes do enum Formation', () => {
  it('ida e volta', () => {
    for (const f of Object.keys(FORMATIONS) as FormationCode[]) {
      expect(formationFromEnum(formationToEnum(f))).toBe(f);
    }
    expect(formationToEnum('4-3-3')).toBe('F433');
    expect(POSITIONS).toHaveLength(5);
  });
});
