import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type {
  Club as DomainClub,
  Match as DomainMatch,
  Player as DomainPlayer,
  PlayerRoundStats,
} from '../data/domain/models.js';
import {
  FOOTBALL_DATA_PROVIDER,
  type FootballDataProvider,
} from '../data/football-data-provider.js';
import { ROUNDS_PER_SEASON } from '../data/round.pipe.js';
import { RoundsService } from '../competition/rounds.service.js';
import type { Env } from '../config/env.js';
import { PrismaService, type Tx } from '../database/prisma.service.js';
import type { ProviderEntity, Season } from '../generated/prisma/client.js';
import type {
  CatalogSyncResultDto,
  EntityCountsDto,
  RoundSyncFailureDto,
  RoundSyncResultDto,
  RoundsSyncResultDto,
} from './sync.dto.js';
import {
  scoutRows,
  seasonScopedRef,
  toMatchStatus,
  toPlayerStatus,
} from './sync.mapper.js';

/** Chave do advisory lock: uma sincronização por vez entre instâncias. */
export const SYNC_LOCK_KEY = 7_201_2026;

const counts = (): EntityCountsDto => ({ created: 0, updated: 0, skipped: 0 });

/**
 * Copia os dados do provedor ativo (via FootballDataProvider, já no formato
 * interno) para as tabelas globais: temporada, rodadas, clubes, jogadores,
 * partidas, participações e scouts. É idempotente: rodar de novo atualiza.
 * provider_refs guarda o id do provedor de cada linha.
 *
 * Tudo é gravado em lote (createMany e UPDATE/INSERT com unnest), com um
 * número fixo de consultas por etapa, seja qual for o volume. Cada etapa é
 * uma transação curta: pelo pooler do Supabase cada consulta é uma ida e
 * volta pela rede, e uma consulta por linha estourava o tempo da transação.
 * Criação de linha e da sua provider_ref ficam na mesma transação, para que
 * uma falha no meio não gere duplicata na próxima execução.
 */
@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(FOOTBALL_DATA_PROVIDER)
    private readonly provider: FootballDataProvider,
    private readonly rounds: RoundsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Temporada, rodadas, clubes, jogadores e o calendário das 38 rodadas. */
  async syncCatalog(): Promise<CatalogSyncResultDto> {
    // Primeiro tudo do provedor, sem nenhuma transação aberta.
    const status = await this.provider.getRoundStatus();
    const [clubs, players] = await Promise.all([
      this.provider.getClubs(),
      this.provider.getPlayers(),
    ]);
    // Calendário: rodada a rodada, em sequência para não martelar o provedor.
    const calendar = new Map<number, DomainMatch[]>();
    for (let round = 1; round <= ROUNDS_PER_SEASON; round++) {
      const matches = await this.provider.getMatches(round);
      if (matches.length > 0) calendar.set(round, matches);
    }

    const season = await this.upsertSeason(status.season);
    const clubCounts = counts();
    const playerCounts = counts();
    const matchCounts = counts();
    const clubIds = await this.upsertClubs(season, clubs, clubCounts);
    const playersLeft = await this.upsertPlayers(
      season,
      players,
      clubIds,
      playerCounts,
    );
    await this.upsertMatches(season, calendar, clubIds, matchCounts);

    const result: CatalogSyncResultDto = {
      season: season.year,
      currentRound: status.currentRound,
      clubs: clubCounts,
      players: playerCounts,
      playersLeft,
      matches: matchCounts,
      rounds: [...calendar.keys()],
    };
    this.logger.log(`Catálogo sincronizado: ${JSON.stringify(result)}`);
    return result;
  }

  /** Partidas e scouts de uma rodada da temporada atual. */
  async syncRound(round: number): Promise<RoundSyncResultDto> {
    const { season, clubIds } = await this.prepareRounds();
    return this.ingestRound(season, clubIds, round);
  }

  /**
   * Partidas e scouts de várias rodadas, uma de cada vez. Cada rodada tem
   * as suas próprias transações curtas, então o intervalo inteiro nunca
   * segura uma transação aberta. Falha numa rodada não para as outras: ela
   * vai para `failed` e basta rodar de novo (é idempotente).
   */
  async syncRounds(from: number, to?: number): Promise<RoundsSyncResultDto> {
    const prepared = await this.prepareRounds();
    const { season, clubIds } = prepared;
    // Sem `to`, vai até a rodada atual do provedor.
    const last = Math.max(
      from,
      Math.min(to ?? prepared.currentRound, ROUNDS_PER_SEASON),
    );
    to = last;
    const rounds: RoundSyncResultDto[] = [];
    const failed: RoundSyncFailureDto[] = [];
    const total = to - from + 1;
    const started = Date.now();
    for (let round = from; round <= to; round++) {
      const done = round - from + 1;
      try {
        const r = await this.ingestRound(season, clubIds, round);
        rounds.push(r);
        this.logger.log(
          `Rodada ${round} (${done}/${total}): ${r.appearances} participações, ${r.scoutRows} scouts`,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        failed.push({ round, message });
        this.logger.error(
          `Rodada ${round} (${done}/${total}) falhou: ${message}`,
        );
      }
    }
    const result: RoundsSyncResultDto = {
      season: season.year,
      from,
      to,
      rounds,
      failed,
      totals: {
        appearances: rounds.reduce((n, r) => n + r.appearances, 0),
        scoutRows: rounds.reduce((n, r) => n + r.scoutRows, 0),
        skippedStats: rounds.reduce((n, r) => n + r.skippedStats, 0),
      },
      elapsedMs: Date.now() - started,
    };
    this.logger.log(
      `Rodadas ${from} a ${to}: ${rounds.length} ok, ${failed.length} com falha, ${result.totals.scoutRows} scouts em ${result.elapsedMs} ms`,
    );
    return result;
  }

  /** Temporada atual do provedor e os clubes já importados dela. */
  private async prepareRounds() {
    const status = await this.provider.getRoundStatus();
    const season = await this.upsertSeason(status.season);
    const clubIds = await this.prisma.transaction((tx) =>
      this.refMap(tx, 'club', season.year),
    );
    return { season, clubIds, currentRound: status.currentRound };
  }

  private async ingestRound(
    season: Season,
    clubIds: Map<string, string>,
    round: number,
  ): Promise<RoundSyncResultDto> {
    const [matches, stats] = await Promise.all([
      this.provider.getMatches(round),
      this.provider.getRoundStats(round),
    ]);
    const matchCounts = counts();
    await this.upsertMatches(
      season,
      new Map([[round, matches]]),
      clubIds,
      matchCounts,
    );
    const written = await this.upsertRoundStats(season, round, stats, clubIds);
    const roundRow = await this.prisma.db.round.findUniqueOrThrow({
      where: { seasonId_number: { seasonId: season.id, number: round } },
      select: { id: true, locksAt: true },
    });
    // Rodada travada ou fechada: recalcula pontos, confrontos e
    // classificação com os scouts novos. Falha aqui não desfaz a
    // importação; dá para repetir com /internal/rounds/:n/recompute.
    let scoredLeagues = 0;
    try {
      scoredLeagues = (await this.rounds.processRoundById(roundRow.id)).leagues;
    } catch (err) {
      this.logger.error(
        `Rodada ${round}: pontuação falhou: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (written.skipped > 0) {
      this.logger.warn(
        `Rodada ${round}: ${written.skipped} estatísticas sem jogador ou partida conhecidos (rode a sincronização do catálogo)`,
      );
    }
    return {
      season: season.year,
      round,
      matches: matchCounts,
      appearances: written.appearances,
      scoutRows: written.scoutRows,
      skippedStats: written.skipped,
      locksAt: roundRow.locksAt?.toISOString() ?? null,
      scoredLeagues,
    };
  }

  // -------------------------------------------------------------------------
  // Etapas (cada uma é uma transação curta com poucas consultas)
  // -------------------------------------------------------------------------

  /** Cria ou atualiza a temporada, marca como atual e garante as 38 rodadas. */
  private upsertSeason(year: number): Promise<Season> {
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

  /** Devolve o mapa id do provedor → id interno dos clubes da temporada. */
  private upsertClubs(
    season: Season,
    clubs: DomainClub[],
    c: EntityCountsDto,
  ): Promise<Map<string, string>> {
    return this.prisma.transaction(async (tx) => {
      const ids = await this.refMap(tx, 'club', season.year);
      const toCreate: { id: string; club: DomainClub }[] = [];
      const toUpdate: { id: string; club: DomainClub }[] = [];
      for (const club of uniqueBy(clubs, (x) => x.id)) {
        const existing = ids.get(club.id);
        if (existing) toUpdate.push({ id: existing, club });
        else {
          const id = randomUUID();
          ids.set(club.id, id);
          toCreate.push({ id, club });
        }
      }

      if (toCreate.length > 0) {
        await tx.club.createMany({
          data: toCreate.map(({ id, club }) => ({
            id,
            seasonId: season.id,
            name: club.name,
            shortName: club.abbreviation,
            slug: club.slug,
            badgeUrl: club.badgeUrl,
          })),
        });
        await this.createRefs(
          tx,
          'club',
          toCreate.map(({ id, club }) => [
            seasonScopedRef(season.year, club.id),
            id,
          ]),
        );
      }
      if (toUpdate.length > 0) {
        await tx.$executeRaw`
          update public.clubs as t
             set name = v.name, short_name = v.short_name, slug = v.slug,
                 badge_url = v.badge_url
            from unnest(
              ${toUpdate.map((u) => u.id)}::uuid[],
              ${toUpdate.map((u) => u.club.name)}::text[],
              ${toUpdate.map((u) => u.club.abbreviation)}::text[],
              ${toUpdate.map((u) => u.club.slug)}::text[],
              ${toUpdate.map((u) => u.club.badgeUrl)}::text[]
            ) as v(id, name, short_name, slug, badge_url)
           where t.id = v.id`;
      }
      c.created += toCreate.length;
      c.updated += toUpdate.length;
      return ids;
    });
  }

  /** Devolve quantos jogadores sumiram da lista e viraram "left". */
  private upsertPlayers(
    season: Season,
    players: DomainPlayer[],
    clubIds: Map<string, string>,
    c: EntityCountsDto,
  ): Promise<number> {
    return this.prisma.transaction(async (tx) => {
      const ids = await this.refMap(tx, 'player', season.year);
      type Row = { id: string; clubId: string; p: DomainPlayer };
      const toCreate: Row[] = [];
      const toUpdate: Row[] = [];
      for (const p of uniqueBy(players, (x) => x.id)) {
        const clubId = clubIds.get(p.clubId);
        if (!clubId) {
          c.skipped++;
          continue;
        }
        const existing = ids.get(p.id);
        if (existing) toUpdate.push({ id: existing, clubId, p });
        else toCreate.push({ id: randomUUID(), clubId, p });
      }

      if (toCreate.length > 0) {
        await tx.player.createMany({
          data: toCreate.map(({ id, clubId, p }) => ({
            id,
            seasonId: season.id,
            clubId,
            name: p.name,
            fullName: p.fullName ?? null,
            position: p.position,
            status: toPlayerStatus(p.status),
            gamesPlayed: p.gamesPlayed,
          })),
        });
        await this.createRefs(
          tx,
          'player',
          toCreate.map(({ id, p }) => [seasonScopedRef(season.year, p.id), id]),
        );
      }
      if (toUpdate.length > 0) {
        await tx.$executeRaw`
          update public.players as t
             set club_id = v.club_id,
                 name = v.name,
                 full_name = v.full_name,
                 position = v.position::public.player_position,
                 status = v.status::public.player_status,
                 games_played = v.games_played
            from unnest(
              ${toUpdate.map((u) => u.id)}::uuid[],
              ${toUpdate.map((u) => u.clubId)}::uuid[],
              ${toUpdate.map((u) => u.p.name)}::text[],
              ${toUpdate.map((u) => u.p.fullName ?? null)}::text[],
              ${toUpdate.map((u) => u.p.position)}::text[],
              ${toUpdate.map((u) => toPlayerStatus(u.p.status))}::text[],
              ${toUpdate.map((u) => u.p.gamesPlayed)}::int[]
            ) as v(id, club_id, name, full_name, position, status, games_played)
           where t.id = v.id`;
      }
      c.created += toCreate.length;
      c.updated += toUpdate.length;

      // Quem não veio mais do provedor saiu da Série A (S): continua no
      // banco, porque pode estar em elencos, mas fica marcado.
      const seen = [...toCreate, ...toUpdate].map((r) => r.id);
      return tx.$executeRaw`
        update public.players set status = 'left'
         where season_id = ${season.id}::uuid
           and status <> 'left'
           and not (id = any(${seen}::uuid[]))`;
    });
  }

  /** Grava as partidas das rodadas e recalcula a trava de cada uma. */
  private async upsertMatches(
    season: Season,
    calendar: Map<number, DomainMatch[]>,
    clubIds: Map<string, string>,
    c: EntityCountsDto,
  ): Promise<void> {
    if (calendar.size === 0) return;
    await this.prisma.transaction(async (tx) => {
      const rounds = await tx.round.findMany({
        where: { seasonId: season.id, number: { in: [...calendar.keys()] } },
        select: { id: true, number: true },
      });
      const roundIds = new Map(rounds.map((r) => [r.number, r.id]));
      const matchIds = await this.refMap(tx, 'match');

      type Row = {
        id: string;
        roundId: string;
        home: string;
        away: string;
        m: DomainMatch;
      };
      const toCreate: Row[] = [];
      const toUpdate: Row[] = [];
      for (const [round, matches] of calendar) {
        const roundId = roundIds.get(round)!;
        for (const m of uniqueBy(matches, (x) => x.id)) {
          const home = clubIds.get(m.homeClubId);
          const away = clubIds.get(m.awayClubId);
          if (!home || !away) {
            c.skipped++;
            continue;
          }
          const existing = matchIds.get(m.id);
          if (existing) toUpdate.push({ id: existing, roundId, home, away, m });
          else toCreate.push({ id: randomUUID(), roundId, home, away, m });
        }
      }

      if (toCreate.length > 0) {
        await tx.match.createMany({
          data: toCreate.map(({ id, roundId, home, away, m }) => ({
            id,
            seasonId: season.id,
            roundId,
            homeClubId: home,
            awayClubId: away,
            kickoffAt: m.kickoff ? new Date(m.kickoff) : null,
            status: toMatchStatus(m.status),
            homeScore: m.homeScore,
            awayScore: m.awayScore,
            venue: m.venue ?? null,
          })),
        });
        await this.createRefs(
          tx,
          'match',
          toCreate.map(({ id, m }) => [m.id, id]),
        );
      }
      if (toUpdate.length > 0) {
        // Jogo remarcado pode mudar de rodada no provedor; aqui ele fica na
        // rodada original (round_id não muda), como diz o modelo.
        await tx.$executeRaw`
          update public.matches as t
             set home_club_id = v.home, away_club_id = v.away,
                 kickoff_at = v.kickoff_at,
                 status = v.status::public.match_status,
                 home_score = v.home_score, away_score = v.away_score,
                 venue = v.venue
            from unnest(
              ${toUpdate.map((u) => u.id)}::uuid[],
              ${toUpdate.map((u) => u.home)}::uuid[],
              ${toUpdate.map((u) => u.away)}::uuid[],
              ${toUpdate.map((u) => u.m.kickoff || null)}::timestamptz[],
              ${toUpdate.map((u) => toMatchStatus(u.m.status))}::text[],
              ${toUpdate.map((u) => u.m.homeScore)}::int[],
              ${toUpdate.map((u) => u.m.awayScore)}::int[],
              ${toUpdate.map((u) => u.m.venue ?? null)}::text[]
            ) as v(id, home, away, kickoff_at, status, home_score, away_score, venue)
           where t.id = v.id`;
      }
      c.created += toCreate.length;
      c.updated += toUpdate.length;

      // Trava = início do primeiro jogo que vale (não adiado). Só se move
      // enquanto a rodada não travou. No modo replay o calendário é
      // simulado (rodadas sem locks_at até /internal/replay/advance).
      if (this.config.get('SEASON_REPLAY', { infer: true })) return;
      await tx.$executeRaw`
        update public.rounds as r
           set locks_at = (
             select min(m.kickoff_at) from public.matches m
              where m.round_id = r.id and m.status <> 'postponed'
           )
         where r.season_id = ${season.id}::uuid
           and r.number = any(${[...calendar.keys()]}::int[])
           and r.status = 'scheduled'`;
    });
  }

  /** Participações e scouts da rodada, em lote. */
  private upsertRoundStats(
    season: Season,
    round: number,
    stats: PlayerRoundStats[],
    clubIds: Map<string, string>,
  ): Promise<{ appearances: number; scoutRows: number; skipped: number }> {
    return this.prisma.transaction(async (tx) => {
      const playerIds = await this.refMap(tx, 'player', season.year);
      const roundMatches = await tx.match.findMany({
        where: { round: { seasonId: season.id, number: round } },
        select: { id: true, homeClubId: true, awayClubId: true, status: true },
        orderBy: { status: 'asc' },
      });
      // Clube → partida da rodada. Com dois jogos do clube na rodada (raro),
      // vale o que não foi adiado.
      const matchByClub = new Map<string, { id: string; postponed: boolean }>();
      for (const m of roundMatches) {
        for (const club of [m.homeClubId, m.awayClubId]) {
          const current = matchByClub.get(club);
          if (!current || current.postponed) {
            matchByClub.set(club, {
              id: m.id,
              postponed: m.status === 'postponed',
            });
          }
        }
      }

      const apps = new Map<
        string,
        {
          matchId: string;
          playerId: string;
          clubId: string;
          played: boolean;
          unmapped: string;
          scouts: { code: string; qty: number }[];
        }
      >();
      let skipped = 0;
      for (const s of stats) {
        const playerId = playerIds.get(s.playerId);
        const clubId = clubIds.get(s.clubId);
        const match = clubId ? matchByClub.get(clubId) : undefined;
        if (!playerId || !clubId || !match) {
          skipped++;
          continue;
        }
        apps.set(`${match.id}|${playerId}`, {
          matchId: match.id,
          playerId,
          clubId,
          played: s.played,
          unmapped: JSON.stringify(s.unmappedScouts ?? {}),
          scouts: scoutRows(s.scouts),
        });
      }
      const list = [...apps.values()];
      if (list.length === 0) return { appearances: 0, scoutRows: 0, skipped };

      await tx.$executeRaw`
        insert into public.player_match_appearances
          (match_id, player_id, club_id, played, unmapped_scouts, source_updated_at)
        select v.match_id, v.player_id, v.club_id, v.played, v.unmapped::jsonb, now()
          from unnest(
            ${list.map((a) => a.matchId)}::uuid[],
            ${list.map((a) => a.playerId)}::uuid[],
            ${list.map((a) => a.clubId)}::uuid[],
            ${list.map((a) => a.played)}::boolean[],
            ${list.map((a) => a.unmapped)}::text[]
          ) as v(match_id, player_id, club_id, played, unmapped)
        on conflict (match_id, player_id) do update
          set club_id = excluded.club_id,
              played = excluded.played,
              unmapped_scouts = excluded.unmapped_scouts,
              source_updated_at = excluded.source_updated_at`;

      const lines = list.flatMap((a) =>
        a.scouts.map((s) => ({
          ...s,
          matchId: a.matchId,
          playerId: a.playerId,
        })),
      );
      // Correção de scout: o que o provedor não manda mais é apagado.
      await tx.$executeRaw`
        delete from public.player_match_scouts as s
         using unnest(
           ${list.map((a) => a.matchId)}::uuid[],
           ${list.map((a) => a.playerId)}::uuid[]
         ) as v(match_id, player_id)
         where s.match_id = v.match_id and s.player_id = v.player_id
           and not exists (
             select 1 from unnest(
               ${lines.map((l) => l.matchId)}::uuid[],
               ${lines.map((l) => l.playerId)}::uuid[],
               ${lines.map((l) => l.code)}::text[]
             ) as n(match_id, player_id, code)
             where n.match_id = s.match_id and n.player_id = s.player_id
               and n.code = s.scout_code
           )`;
      if (lines.length > 0) {
        await tx.$executeRaw`
          insert into public.player_match_scouts
            (match_id, player_id, scout_code, qty, source_updated_at)
          select v.match_id, v.player_id, v.code, v.qty, now()
            from unnest(
              ${lines.map((l) => l.matchId)}::uuid[],
              ${lines.map((l) => l.playerId)}::uuid[],
              ${lines.map((l) => l.code)}::text[],
              ${lines.map((l) => l.qty)}::int[]
            ) as v(match_id, player_id, code, qty)
          on conflict (match_id, player_id, scout_code) do update
            set qty = excluded.qty, source_updated_at = excluded.source_updated_at`;
      }
      return { appearances: list.length, scoutRows: lines.length, skipped };
    });
  }

  // -------------------------------------------------------------------------

  /**
   * Mapa id do provedor → id interno. Com year, só as entidades daquela
   * temporada (clubes e jogadores, cujas refs levam o ano na frente).
   */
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

  private async createRefs(
    tx: Tx,
    entity: ProviderEntity,
    pairs: [externalId: string, internalId: string][],
  ): Promise<void> {
    await tx.providerRef.createMany({
      data: pairs.map(([externalId, internalId]) => ({
        provider: this.provider.name,
        entity,
        externalId,
        internalId,
      })),
    });
  }
}

/** O provedor às vezes repete um item; a última versão vale. */
function uniqueBy<T>(items: T[], key: (item: T) => string): T[] {
  return [...new Map(items.map((i) => [key(i), i])).values()];
}
