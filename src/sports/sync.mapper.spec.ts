import { MatchStatus, PlayerStatus, Scout } from '../data/domain/enums.js';
import {
  roundLocksAt,
  scoutRows,
  seasonScopedRef,
  toMatchStatus,
  toPlayerStatus,
} from './sync.mapper.js';

describe('sync.mapper', () => {
  it('converte status do jogador', () => {
    expect(toPlayerStatus(PlayerStatus.DUVIDA)).toBe('doubtful');
    expect(toPlayerStatus(PlayerStatus.CONTUNDIDO)).toBe('injured');
    expect(toPlayerStatus(PlayerStatus.NULO)).toBe('active');
  });

  it('partida inválida vira adiada', () => {
    expect(toMatchStatus(MatchStatus.NOT_VALID)).toBe('postponed');
    expect(toMatchStatus(MatchStatus.FINISHED)).toBe('finished');
  });

  it('scoutRows descarta zero e código desconhecido', () => {
    expect(
      scoutRows({
        [Scout.GOAL]: 2,
        [Scout.TACKLE]: 0,
        ...({ XX: 3 } as object),
      }),
    ).toEqual([{ code: Scout.GOAL, qty: 2 }]);
  });

  it('referência por temporada', () => {
    expect(seasonScopedRef(2026, 'cartola:262')).toBe('2026/cartola:262');
  });

  it('trava = primeiro jogo que vale', () => {
    const d = (iso: string) => new Date(iso);
    expect(
      roundLocksAt([
        { kickoffAt: d('2026-12-02T20:00:00Z'), status: 'postponed' },
        { kickoffAt: d('2026-12-02T22:00:00Z'), status: 'scheduled' },
        { kickoffAt: d('2026-12-03T00:30:00Z'), status: 'scheduled' },
        { kickoffAt: null, status: 'scheduled' },
      ]),
    ).toEqual(d('2026-12-02T22:00:00Z'));
    expect(roundLocksAt([])).toBeNull();
  });
});
