import {
  MatchStatus,
  PlayerStatus,
  Position,
  Scout,
} from '../../domain/enums.js';
import { cartolaFixture } from '../../../../test/fixtures/cartola/index.js';
import {
  mapClub,
  CARTOLA_SCOUTS,
  mapMatch,
  mapPlayer,
  mapRoundStats,
  mapRoundStatus,
  mapScouts,
} from './cartola.mapper.js';
import type {
  CartolaAtletasMercado,
  CartolaAtletasPontuados,
  CartolaMercadoStatus,
  CartolaPartidas,
} from './cartola.types.js';

describe('cartola.mapper', () => {
  describe('mapClub', () => {
    const base = { id: 262, nome: 'FLA', abreviacao: 'FLA', slug: 'flamengo' };

    it('escudo no maior tamanho disponível', () => {
      expect(
        mapClub({
          ...base,
          escudos: {
            '30x30': 'https://x/30.png',
            '60x60': 'https://x/60.png',
            '45x45': 'https://x/45.png',
          },
        }).badgeUrl,
      ).toBe('https://x/60.png');
    });

    it('sem escudo (ou URL inválida): null', () => {
      expect(mapClub(base).badgeUrl).toBeNull();
      expect(
        mapClub({ ...base, escudos: { '60x60': '' } }).badgeUrl,
      ).toBeNull();
    });
  });

  describe('mapScouts', () => {
    it('converte os códigos do Cartola para o formato interno', () => {
      expect(mapScouts({ CA: 1, DS: 1, FC: 3, FD: 1 })).toEqual({
        scouts: {
          [Scout.YELLOW_CARD]: 1,
          [Scout.TACKLE]: 1,
          [Scout.FOUL_COMMITTED]: 3,
          [Scout.SHOT_ON_TARGET]: 1,
        },
        unmapped: {},
      });
    });

    it('separa códigos sem equivalente e ignora zeros e null', () => {
      expect(mapScouts({ G: 1, PI: 4, V: 1, A: 0 })).toEqual({
        scouts: { [Scout.GOAL]: 1 },
        unmapped: { PI: 4, V: 1 },
      });
      expect(mapScouts(null)).toEqual({ scouts: {}, unmapped: {} });
    });

    it('cobre todos os códigos de jogador vistos na API real', () => {
      // Códigos vistos em /atletas/pontuados/38 de 2026 (exceto V, de técnico),
      // mais CV, DP e PP, que existem mas não apareceram naquela rodada.
      const seen = 'CA,DS,FC,FD,DE,FS,GS,A,SG,I,FF,G,PC,FT,GC,PS,CV,DP,PP';
      for (const code of seen.split(',')) {
        expect(CARTOLA_SCOUTS[code], code).toBeDefined();
      }
    });
  });

  describe('mapPlayer', () => {
    const { atletas } =
      cartolaFixture<CartolaAtletasMercado>('atletas-mercado');

    it('converte posição, status e ids', () => {
      const alan = atletas.find((a) => a.atleta_id === 39656)!;
      expect(mapPlayer(alan)).toEqual({
        id: 'cartola:39656',
        name: 'Alan Franco',
        fullName: 'Alan Steven Franco Palma',
        clubId: 'cartola:282',
        position: Position.MEI,
        status: PlayerStatus.DUVIDA,
        gamesPlayed: 12,
      });
    });

    it('descarta técnico', () => {
      const tecnico = atletas.find((a) => a.posicao_id === 6)!;
      expect(mapPlayer(tecnico)).toBeNull();
    });

    it('status desconhecido vira DESCONHECIDO', () => {
      expect(mapPlayer({ ...atletas[0], status_id: 99 })?.status).toBe(
        PlayerStatus.DESCONHECIDO,
      );
    });
  });

  describe('mapMatch', () => {
    const { partidas } = cartolaFixture<CartolaPartidas>('partidas-38');

    it('converte placar, data (UTC) e status', () => {
      expect(mapMatch(partidas[0], 38)).toEqual({
        id: 'cartola:346245',
        round: 38,
        homeClubId: 'cartola:262',
        awayClubId: 'cartola:315',
        homeScore: 3,
        awayScore: 0,
        kickoff: '2026-12-03T00:30:00.000Z',
        status: MatchStatus.FINISHED,
        venue: 'Maracanã',
      });
    });

    it('reconhece jogo ao vivo, agendado e adiado', () => {
      expect(partidas.map((p) => mapMatch(p, 38).status)).toEqual([
        MatchStatus.FINISHED,
        MatchStatus.LIVE,
        MatchStatus.SCHEDULED,
        MatchStatus.NOT_VALID,
      ]);
    });

    it('sem status de transmissão, decide pelo placar', () => {
      const base = { ...partidas[0], status_transmissao_tr: '' };
      expect(mapMatch(base, 38).status).toBe(MatchStatus.FINISHED);
      expect(
        mapMatch(
          {
            ...base,
            placar_oficial_mandante: null,
            placar_oficial_visitante: null,
          },
          38,
        ).status,
      ).toBe(MatchStatus.SCHEDULED);
    });

    it('sem timestamp, lê partida_data como horário de Brasília', () => {
      const p = { ...partidas[0], timestamp: null };
      expect(mapMatch(p, 38).kickoff).toBe('2026-12-03T00:30:00.000Z');
    });
  });

  describe('mapRoundStats', () => {
    const { atletas } = cartolaFixture<CartolaAtletasPontuados>(
      'atletas-pontuados-38',
    );

    it('converte scouts do goleiro', () => {
      expect(mapRoundStats('90001', atletas['90001'], 38)).toEqual({
        playerId: 'cartola:90001',
        clubId: 'cartola:262',
        round: 38,
        position: Position.GOL,
        played: true,
        scouts: {
          [Scout.SAVE]: 2,
          [Scout.FOUL_DRAWN]: 1,
          [Scout.GOAL_CONCEDED]: 2,
        },
        unmappedScouts: {},
      });
    });

    it('jogador que não entrou tem played=false e scouts vazios', () => {
      expect(mapRoundStats('90007', atletas['90007'], 38)).toMatchObject({
        played: false,
        scouts: {},
      });
    });

    it('descarta técnico', () => {
      expect(mapRoundStats('90005', atletas['90005'], 38)).toBeNull();
    });
  });

  describe('mapRoundStatus', () => {
    it('fim de temporada', () => {
      const raw = cartolaFixture<CartolaMercadoStatus>('mercado-status');
      expect(mapRoundStatus(raw)).toEqual({
        season: 2026,
        currentRound: 38,
        marketOpen: false,
        locksAt: '2026-12-03T00:29:00.000Z',
        seasonOver: true,
      });
    });

    it('mercado aberto', () => {
      const raw = cartolaFixture<CartolaMercadoStatus>('mercado-status-aberto');
      expect(mapRoundStatus(raw)).toMatchObject({
        season: 2027,
        currentRound: 5,
        marketOpen: true,
        seasonOver: false,
      });
    });
  });
});
