import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError } from '../common/api-error.js';
import type { Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { MarketService } from '../roster/market.service.js';
import type {
  CatalogSyncResultDto,
  RoundSyncResultDto,
} from '../sports/sync.dto.js';
import { SYNC_LOCK_KEY, SyncService } from '../sports/sync.service.js';
import type {
  AdminLeagueCountsDto,
  AdminOverviewDto,
  AdminRoundCountsDto,
  AdminRoundDto,
  AdminSeasonDto,
} from './admin.dto.js';

const ROUND_STATUSES = [
  'scheduled',
  'locked',
  'live',
  'closed',
  'settled',
] as const;
const LEAGUE_STATUSES = [
  'setup',
  'drafting',
  'regular',
  'playoffs',
  'finished',
] as const;

type RoundRow = {
  number: number;
  status: string;
  locksAt: Date | null;
  closedAt: Date | null;
  faOpensAt: Date | null;
  settlesAt: Date | null;
};

/**
 * Painel dos admins da plataforma: um retrato do que está configurado e
 * rodando, e as operações seguras que antes só existiam nas rotas
 * /v1/internal (chave de serviço). Nada aqui devolve segredo: das chaves
 * só se diz se existem.
 */
@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly market: MarketService,
    private readonly sync: SyncService,
  ) {}

  async overview(): Promise<AdminOverviewDto> {
    const db = this.prisma.db;
    const cfg = <K extends keyof Env>(key: K): Env[K] =>
      this.config.get(key, { infer: true });

    const [nowRow] = await db.$queryRaw<{ now: Date }[]>`select now() as now`;
    const now = nowRow?.now ?? new Date();

    const leagueGroups = await db.league.groupBy({
      by: ['status'],
      _count: { _all: true },
    });
    const leagues = Object.fromEntries(
      LEAGUE_STATUSES.map((s) => [
        s,
        leagueGroups.find((g) => g.status === s)?._count._all ?? 0,
      ]),
    ) as unknown as AdminLeagueCountsDto;

    const [pending, failedLastDay] = await Promise.all([
      db.pushOutbox.count({
        where: { sentAt: null, expiresAt: { gt: now } },
      }),
      db.pushOutbox.count({
        where: {
          lastError: { not: null },
          createdAt: { gt: new Date(now.getTime() - 86_400_000) },
        },
      }),
    ]);

    const season = await this.season(now);

    return {
      serverNow: now.toISOString(),
      environment: {
        nodeEnv: cfg('NODE_ENV'),
        dataProvider: cfg('DATA_PROVIDER'),
        replay: cfg('SEASON_REPLAY'),
        swagger: cfg('SWAGGER_ENABLED'),
        // Variável vazia chega como '' pelo process.env: conta como desligada.
        syncCron: cfg('SYNC_CRON') || null,
        serviceKeyConfigured: Boolean(cfg('SUPABASE_SERVICE_ROLE_KEY')),
        admins: cfg('ADMIN_USER_IDS').length,
      },
      clocks: {
        draftMs: cfg('DRAFT_CLOCK_MS'),
        roundsMs: cfg('ROUNDS_CLOCK_MS'),
        pushMs: cfg('PUSH_CLOCK_MS'),
        lineupReminderMinutes: cfg('PUSH_LINEUP_REMINDER_MINUTES'),
      },
      season,
      market: season ? await this.market.get() : null,
      leagues,
      push: { pending, failedLastDay },
    };
  }

  /** Catálogo (temporada, clubes, jogadores, calendário), um por vez. */
  syncCatalog(): Promise<CatalogSyncResultDto> {
    return this.exclusive(() => this.sync.syncCatalog());
  }

  /** Jogos e scouts de uma rodada, um por vez. */
  syncRound(round: number): Promise<RoundSyncResultDto> {
    return this.exclusive(() => this.sync.syncRound(round));
  }

  /**
   * Mesmo lock da sincronização agendada (SYNC_CRON): duas importações ao
   * mesmo tempo só gastariam o provedor e brigariam pelas mesmas linhas.
   */
  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const result = await this.prisma.withAdvisoryLock(SYNC_LOCK_KEY, fn);
    if (result === null) {
      throw ApiError.conflict(
        'SYNC_RUNNING',
        'Já tem uma sincronização em andamento. Tente de novo em alguns minutos',
      );
    }
    return result;
  }

  private async season(now: Date): Promise<AdminSeasonDto | null> {
    const db = this.prisma.db;
    const season = await db.season.findFirst({ where: { isCurrent: true } });
    if (!season) return null;
    const [clubs, players, rounds] = await Promise.all([
      db.club.count({ where: { seasonId: season.id } }),
      db.player.count({
        where: { seasonId: season.id, status: { not: 'left' } },
      }),
      db.round.findMany({
        where: { seasonId: season.id },
        orderBy: { number: 'asc' },
        select: {
          number: true,
          status: true,
          locksAt: true,
          closedAt: true,
          faOpensAt: true,
          settlesAt: true,
        },
      }),
    ]);
    const counts = Object.fromEntries(
      ROUND_STATUSES.map((s) => [
        s,
        rounds.filter((r) => r.status === s).length,
      ]),
    ) as unknown as AdminRoundCountsDto;
    const current = rounds.find(
      (r) => r.status === 'locked' || r.status === 'live',
    );
    const next = rounds.find(
      (r) => r.status === 'scheduled' && (!r.locksAt || r.locksAt > now),
    );
    const lastClosed = rounds
      .filter((r) => r.status === 'closed' || r.status === 'settled')
      .at(-1);
    return {
      year: season.year,
      provider: season.provider,
      updatedAt: season.updatedAt.toISOString(),
      clubs,
      players,
      rounds: counts,
      current: roundDto(current),
      next: roundDto(next),
      lastClosed: roundDto(lastClosed),
    };
  }
}

function roundDto(r: RoundRow | undefined): AdminRoundDto | null {
  if (!r) return null;
  return {
    number: r.number,
    status: r.status,
    locksAt: r.locksAt?.toISOString() ?? null,
    closedAt: r.closedAt?.toISOString() ?? null,
    faOpensAt: r.faOpensAt?.toISOString() ?? null,
    settlesAt: r.settlesAt?.toISOString() ?? null,
  };
}
