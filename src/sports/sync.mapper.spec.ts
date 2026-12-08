import { MatchStatus, PlayerStatus, Scout } from '../data/domain/enums.js';
import {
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
});
