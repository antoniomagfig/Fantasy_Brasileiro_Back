import {
  MatchStatus,
  PlayerStatus,
  Position,
  Scout,
  type ScoutLine,
} from '../../src/data/domain/enums.js';
import type {
  Club,
  Match,
  Player,
  PlayerRoundStats,
  RoundStatus,
} from '../../src/data/domain/models.js';
import type { FootballDataProvider } from '../../src/data/football-data-provider.js';

const POSITIONS = [
  Position.GOL,
  Position.ZAG,
  Position.LAT,
  Position.MEI,
  Position.ATA,
];
const SCOUTS = [
  Scout.TACKLE,
  Scout.FOUL_DRAWN,
  Scout.SHOT_ON_TARGET,
  Scout.FOUL_COMMITTED,
  Scout.GOAL,
];

/**
 * Provedor falso com o volume de uma temporada real do Brasileirão:
 * 20 clubes, 40 jogadores por clube (800), 10 jogos em cada uma das 38
 * rodadas (380) e, por rodada, 22 jogadores por clube com scouts (440).
 */
export class VolumeProvider implements FootballDataProvider {
  readonly name = 'volume';
  /** Muda os scouts devolvidos, para testar correção. */
  scoutVersion = 1;

  constructor(
    readonly season = 2031,
    readonly clubCount = 20,
    readonly playersPerClub = 40,
  ) {}

  getRoundStatus(): Promise<RoundStatus> {
    return Promise.resolve({
      season: this.season,
      currentRound: 1,
      marketOpen: true,
      locksAt: null,
      seasonOver: false,
    });
  }

  getClubs(): Promise<Club[]> {
    return Promise.resolve(
      Array.from({ length: this.clubCount }, (_, i) => ({
        id: `volume:c${i}`,
        name: `Clube ${i}`,
        abbreviation: `C${i}`,
        slug: `clube-${i}`,
        badgeUrl: null,
      })),
    );
  }

  getPlayers(): Promise<Player[]> {
    const players: Player[] = [];
    for (let c = 0; c < this.clubCount; c++) {
      for (let j = 0; j < this.playersPerClub; j++) {
        players.push({
          id: `volume:p${c}-${j}`,
          name: `Jogador ${c}-${j}`,
          clubId: `volume:c${c}`,
          position: POSITIONS[j % POSITIONS.length]!,
          status: j % 9 === 0 ? PlayerStatus.DUVIDA : PlayerStatus.PROVAVEL,
          gamesPlayed: j,
        });
      }
    }
    return Promise.resolve(players);
  }

  /** Rodízio simples: na rodada r, o clube i joga contra (i + r) mod N. */
  getMatches(round: number): Promise<Match[]> {
    const matches: Match[] = [];
    const used = new Set<number>();
    for (
      let i = 0;
      i < this.clubCount && matches.length < this.clubCount / 2;
      i++
    ) {
      if (used.has(i)) continue;
      for (let k = 1; k < this.clubCount; k++) {
        const j =
          (i + ((round + k) % (this.clubCount - 1)) + 1) % this.clubCount;
        if (j !== i && !used.has(j)) {
          used.add(i).add(j);
          matches.push({
            id: `volume:m${round}-${i}`,
            round,
            homeClubId: `volume:c${i}`,
            awayClubId: `volume:c${j}`,
            homeScore: null,
            awayScore: null,
            kickoff: new Date(
              Date.UTC(2031, 3, 1 + round * 4, 19 + (i % 4)),
            ).toISOString(),
            // Um jogo adiado por rodada.
            status: i === 0 ? MatchStatus.NOT_VALID : MatchStatus.SCHEDULED,
          });
          break;
        }
      }
    }
    return Promise.resolve(matches);
  }

  getRoundStats(round: number): Promise<PlayerRoundStats[]> {
    const stats: PlayerRoundStats[] = [];
    for (let c = 0; c < this.clubCount; c++) {
      for (let j = 0; j < 22; j++) {
        const scouts: ScoutLine = {};
        // Versão 2 tira o primeiro scout de cada jogador (correção).
        for (let s = this.scoutVersion === 1 ? 0 : 1; s < 3; s++) {
          scouts[SCOUTS[(j + s) % SCOUTS.length]!] = 1 + ((j + s + round) % 3);
        }
        stats.push({
          playerId: `volume:p${c}-${j}`,
          clubId: `volume:c${c}`,
          round,
          position: POSITIONS[j % POSITIONS.length]!,
          played: j < 14,
          scouts,
          unmappedScouts: j === 0 ? { V: 1 } : {},
        });
      }
    }
    return Promise.resolve(stats);
  }
}
