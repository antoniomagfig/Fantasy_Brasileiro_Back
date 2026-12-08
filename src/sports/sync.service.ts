import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Match as DomainMatch } from '../data/domain/models.js';
import {
  FOOTBALL_DATA_PROVIDER,
  type FootballDataProvider,
} from '../data/football-data-provider.js';
import { ROUNDS_PER_SEASON } from '../data/round.pipe.js';
import { PrismaService, type Tx } from '../database/prisma.service.js';
import type { ProviderEntity, Season } from '../generated/prisma/client.js';
import type {
  CatalogSyncResultDto,
  EntityCountsDto,
  RoundSyncResultDto,
} from './sync.dto.js';
import {
  roundLocksAt,
  scoutRows,
  seasonScopedRef,
  toMatchStatus,
  toPlayerStatus,
} from './sync.mapper.js';

/** Chave do advisory lock: uma sincronização por vez entre instâncias. */
export const SYNC_LOCK_KEY = 7_201_2026;

/** Uma rodada tem centenas de linhas; pelo pooler, cada uma é uma ida e volta. */
const SYNC_TX_TIMEOUT_MS = 120_000;

const counts = (): EntityCountsDto => ({ created: 0, updated: 0, skipped: 0 });

/**
 * Copia os dados do provedor ativo (via FootballDataProvider, já no formato
 * interno) para as tabelas globais: temporada, rodadas, clubes, jogadores,
 * partidas, participações e scouts. É idempotente: rodar de novo atualiza.
 * provider_refs guarda o id do provedor de cada linha.
 */
@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(FOOTBALL_DATA_PROVIDER)
    private readonly provider: FootballDataProvider,
  ) {}

  /** Temporada, rodadas, clubes, jogadores e o calendário das 38 rodadas. */
  async syncCatalog(): Promise<CatalogSyncResultDto> {
    const status = await this.provider.getRoundStatus();
    const [clubs, players] = await Promise.all([
      this.provider.getClubs(),
      this.provider.getPlayers(),
    ]);
    // Calendário: rodada a rodada, em sequência para não martelar o provedor.
    const calendar: DomainMatch[][] = [];
    for (let round = 1; round <= ROUNDS_PER_SEASON; round++) {
      calendar.push(await this.provider.getMatches(round));
    }

    const season = await this.upsertSeason(status.season);
    const clubCounts = counts();
    const playerCounts = counts();
    const matchCounts = counts();
    let playersLeft = 0;
    const rounds: number[] = [];

    await this.prisma.transaction(async (tx) => {
      const clubIds = await this.upsertClubs(tx, season, clubs, clubCounts);
      playersLeft = await this.upsertPlayers(
        tx,
        season,
        players,
        clubIds,
        playerCounts,
      );
    }, SYNC_TX_TIMEOUT_MS);
    for (const [i, matches] of calendar.entries()) {
      if (matches.length === 0) continue;
      await this.prisma.transaction((tx) =>
        this.upsertRoundMatches(tx, season, i + 1, matches, matchCounts),
      );
      rounds.push(i + 1);
    }

    const result: CatalogSyncResultDto = {
      season: season.year,
      currentRound: status.currentRound,
      clubs: clubCounts,
      players: playerCounts,
      playersLeft,
      matches: matchCounts,
      rounds,
    };
    this.logger.log(`Catálogo sincronizado: ${JSON.stringify(result)}`);
    return result;
  }

  /** Partidas e scouts de uma rodada da temporada atual. */
  async syncRound(round: number): Promise<RoundSyncResultDto> {
    const status = await this.provider.getRoundStatus();
    const [matches, stats] = await Promise.all([
      this.provider.getMatches(round),
      this.provider.getRoundStats(round),
    ]);
    const season = await this.upsertSeason(status.season);
    const matchCounts = counts();

    return this.prisma.transaction(async (tx) => {
      const locksAt = await this.upsertRoundMatches(
        tx,
        season,
        round,
        matches,
        matchCounts,
      );

      const playerIds = await this.refMap(tx, 'player', season.year);
      const roundRow = await tx.round.findUniqueOrThrow({
        where: { seasonId_number: { seasonId: season.id, number: round } },
        select: { id: true },
      });
      // Clube → partida da rodada. Com dois jogos do clube na rodada (raro),
      // vale o que não foi adiado.
      const roundMatches = await tx.match.findMany({
        where: { roundId: roundRow.id },
        orderBy: { status: 'asc' },
      });
      const matchByClub = new Map<string, { id: string; postponed: boolean }>();
      for (const m of roundMatches) {
        for (const clubId of [m.homeClubId, m.awayClubId]) {
          const current = matchByClub.get(clubId);
          if (!current || current.postponed) {
            matchByClub.set(clubId, {
              id: m.id,
              postponed: m.status === 'postponed',
            });
          }
        }
      }
      const clubIds = await this.refMap(tx, 'club', season.year);

      let appearances = 0;
      let rows = 0;
      let skipped = 0;
      const now = new Date();
      for (const s of stats) {
        const playerId = playerIds.get(s.playerId);
        const clubId = clubIds.get(s.clubId);
        const match = clubId ? matchByClub.get(clubId) : undefined;
        if (!playerId || !clubId || !match) {
          skipped++;
          continue;
        }
        await tx.playerMatchAppearance.upsert({
          where: { matchId_playerId: { matchId: match.id, playerId } },
          create: {
            matchId: match.id,
            playerId,
            clubId,
            played: s.played,
            unmappedScouts: s.unmappedScouts,
            sourceUpdatedAt: now,
          },
          update: {
            clubId,
            played: s.played,
            unmappedScouts: s.unmappedScouts,
            sourceUpdatedAt: now,
          },
        });
        appearances++;

        // Correção de scout: o que o provedor não manda mais é apagado.
        const lines = scoutRows(s.scouts);
        await tx.playerMatchScout.deleteMany({
          where: {
            matchId: match.id,
            playerId,
            scoutCode: { notIn: lines.map((l) => l.code) },
          },
        });
        for (const line of lines) {
          await tx.playerMatchScout.upsert({
            where: {
              matchId_playerId_scoutCode: {
                matchId: match.id,
                playerId,
                scoutCode: line.code,
              },
            },
            create: {
              matchId: match.id,
              playerId,
              scoutCode: line.code,
              qty: line.qty,
              sourceUpdatedAt: now,
            },
            update: { qty: line.qty, sourceUpdatedAt: now },
          });
          rows++;
        }
      }
      if (skipped > 0) {
        this.logger.warn(
          `Rodada ${round}: ${skipped} estatísticas sem jogador ou partida conhecidos (rode a sincronização do catálogo)`,
        );
      }
      return {
        season: season.year,
        round,
        matches: matchCounts,
        appearances,
        scoutRows: rows,
        skippedStats: skipped,
        locksAt: locksAt?.toISOString() ?? null,
      };
    }, SYNC_TX_TIMEOUT_MS);
  }

  // -------------------------------------------------------------------------

  /** Cria ou atualiza a temporada, marca como atual e garante as 38 rodadas. */
  private async upsertSeason(year: number): Promise<Season> {
    return this.prisma.transaction(async (tx) => {
      await tx.season.updateMany({
        where: { isCurrent: true, NOT: { year } },
        data: { isCurrent: false },
      });
      const season = await tx.season.upsert({
        where: { year },
        create: { year, provider: this.provider.name, isCurrent: true },
        update: { provider: this.provider.name, isCurrent: true },
      });
      await tx.round.createMany({
        data: Array.from({ length: ROUNDS_PER_SEASON }, (_, i) => ({
          seasonId: season.id,
          number: i + 1,
        })),
        skipDuplicates: true,
      });
      return season;
    });
  }

  /** Mapa id do provedor → id interno, para a entidade na temporada. */
  private async refMap(
    tx: Tx,
    entity: ProviderEntity,
    year?: number,
  ): Promise<Map<string, string>> {
    const prefix = year === undefined ? '' : `${year}/`;
    const refs = await tx.providerRef.findMany({
      where: {
        provider: this.provider.name,
        entity,
        ...(prefix ? { externalId: { startsWith: prefix } } : {}),
      },
      select: { externalId: true, internalId: true },
    });
    return new Map(
      refs.map((r) => [r.externalId.slice(prefix.length), r.internalId]),
    );
  }

  private async addRef(
    tx: Tx,
    entity: ProviderEntity,
    externalId: string,
    internalId: string,
  ) {
    await tx.providerRef.create({
      data: { provider: this.provider.name, entity, externalId, internalId },
    });
  }

  private async upsertClubs(
    tx: Tx,
    season: Season,
    clubs: Awaited<ReturnType<FootballDataProvider['getClubs']>>,
    c: EntityCountsDto,
  ): Promise<Map<string, string>> {
    const ids = await this.refMap(tx, 'club', season.year);
    for (const club of clubs) {
      const data = {
        name: club.name,
        shortName: club.abbreviation,
        slug: club.slug,
      };
      const existing = ids.get(club.id);
      if (existing) {
        await tx.club.update({ where: { id: existing }, data });
        c.updated++;
      } else {
        const created = await tx.club.create({
          data: { ...data, seasonId: season.id },
        });
        await this.addRef(
          tx,
          'club',
          seasonScopedRef(season.year, club.id),
          created.id,
        );
        ids.set(club.id, created.id);
        c.created++;
      }
    }
    return ids;
  }

  /** Devolve quantos jogadores sumiram da lista e viraram "left". */
  private async upsertPlayers(
    tx: Tx,
    season: Season,
    players: Awaited<ReturnType<FootballDataProvider['getPlayers']>>,
    clubIds: Map<string, string>,
    c: EntityCountsDto,
  ): Promise<number> {
    const ids = await this.refMap(tx, 'player', season.year);
    const seen = new Set<string>();
    for (const p of players) {
      const clubId = clubIds.get(p.clubId);
      if (!clubId) {
        c.skipped++;
        continue;
      }
      const data = {
        clubId,
        name: p.name,
        fullName: p.fullName ?? null,
        position: p.position,
        status: toPlayerStatus(p.status),
        gamesPlayed: p.gamesPlayed,
      };
      const existing = ids.get(p.id);
      if (existing) {
        await tx.player.update({ where: { id: existing }, data });
        seen.add(existing);
        c.updated++;
      } else {
        const created = await tx.player.create({
          data: { ...data, seasonId: season.id },
        });
        await this.addRef(
          tx,
          'player',
          seasonScopedRef(season.year, p.id),
          created.id,
        );
        seen.add(created.id);
        c.created++;
      }
    }
    // Quem não veio mais do provedor saiu da Série A (S): continua no
    // banco, porque pode estar em elencos, mas fica marcado.
    const left = await tx.player.updateMany({
      where: {
        seasonId: season.id,
        status: { not: 'left' },
        id: { notIn: [...seen] },
      },
      data: { status: 'left' },
    });
    return left.count;
  }

  /** Grava as partidas da rodada e recalcula a trava. Devolve a trava. */
  private async upsertRoundMatches(
    tx: Tx,
    season: Season,
    round: number,
    matches: DomainMatch[],
    c: EntityCountsDto,
  ): Promise<Date | null> {
    const roundRow = await tx.round.findUniqueOrThrow({
      where: { seasonId_number: { seasonId: season.id, number: round } },
    });
    const clubIds = await this.refMap(tx, 'club', season.year);
    const matchIds = await this.refMap(tx, 'match');
    for (const m of matches) {
      const home = clubIds.get(m.homeClubId);
      const away = clubIds.get(m.awayClubId);
      if (!home || !away) {
        c.skipped++;
        continue;
      }
      const data = {
        roundId: roundRow.id,
        homeClubId: home,
        awayClubId: away,
        kickoffAt: m.kickoff ? new Date(m.kickoff) : null,
        status: toMatchStatus(m.status),
        homeScore: m.homeScore,
        awayScore: m.awayScore,
        venue: m.venue ?? null,
      };
      const existing = matchIds.get(m.id);
      if (existing) {
        await tx.match.update({ where: { id: existing }, data });
        c.updated++;
      } else {
        const created = await tx.match.create({
          data: { ...data, seasonId: season.id },
        });
        await this.addRef(tx, 'match', m.id, created.id);
        c.created++;
      }
    }
    // A trava só se move enquanto a rodada não travou.
    const all = await tx.match.findMany({
      where: { roundId: roundRow.id },
      select: { kickoffAt: true, status: true },
    });
    const locksAt = roundLocksAt(all);
    if (roundRow.status === 'scheduled') {
      await tx.round.update({ where: { id: roundRow.id }, data: { locksAt } });
      return locksAt;
    }
    return roundRow.locksAt;
  }
}
