import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiError } from '../common/api-error.js';
import { leagueTopic } from '../competition/competition.events.js';
import type { Env } from '../config/env.js';
import { PrismaService, type Tx } from '../database/prisma.service.js';
import { notify } from '../notifications/notify.js';
import { marketChangedNote } from '../notifications/push-messages.js';
import { windowDto } from './free-agency.service.js';
import { roundWindow, sendRosterEvent } from './roster-moves.js';
import type { MarketMode } from './roster-rules.js';
import type { FreeAgencyWindowDto } from './roster.dto.js';

const DAY_MS = 86_400_000;

/**
 * Controle global do mercado, só para os admins da plataforma
 * (ADMIN_USER_IDS). O modo vale para todas as ligas: free agency (contratar
 * e dispensar) e aceite de trocas; propor troca continua liberado. A
 * escalação não depende do modo: trava sempre antes do primeiro jogo da
 * rodada.
 */
@Injectable()
export class MarketService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  isAdmin(userId: string): boolean {
    return this.config
      .get('ADMIN_USER_IDS', { infer: true })
      .includes(userId.toLowerCase());
  }

  /** Estado do mercado na temporada atual (qualquer usuário logado). */
  async get(): Promise<FreeAgencyWindowDto> {
    const db = this.prisma.db;
    return windowDto(await roundWindow(db, await currentSeasonId(db)));
  }

  async setMode(
    user: AuthUser,
    mode: MarketMode,
  ): Promise<FreeAgencyWindowDto> {
    if (!this.isAdmin(user.id)) {
      throw ApiError.forbidden(
        'Só a administração do jogo abre e fecha o mercado',
      );
    }
    return this.prisma.transaction(async (tx) => {
      // for update: contratações em andamento (for share em roundWindow)
      // terminam antes, e as seguintes já leem o modo novo.
      const [current] = await tx.$queryRaw<{ mode: MarketMode }[]>`
        select mode::text as mode from public.market_settings
         where id for update`;
      const seasonId = await currentSeasonId(tx);
      const before = await roundWindow(tx, seasonId);
      if (current?.mode === mode) return windowDto(before);
      await tx.marketSetting.upsert({
        where: { id: true },
        create: { id: true, mode, updatedBy: user.id },
        update: { mode, updatedBy: user.id },
      });
      const after = await roundWindow(tx, seasonId);
      const dto = windowDto(after);
      // Cada liga em andamento recebe o evento e, se o mercado de fato abriu
      // ou fechou, os donos de time recebem a notificação.
      const leagues = await tx.league.findMany({
        where: { seasonId, status: { in: ['regular', 'playoffs'] } },
        select: {
          id: true,
          name: true,
          teams: {
            where: { ownerId: { not: null } },
            select: { ownerId: true },
          },
        },
      });
      for (const league of leagues) {
        await sendRosterEvent(tx, leagueTopic(league.id), 'market_changed', {
          leagueId: league.id,
          window: dto,
        });
        if (before.open === after.open) continue;
        await notify(
          tx,
          league.teams.map((t) => t.ownerId),
          marketChangedNote({
            leagueId: league.id,
            leagueName: league.name,
            open: after.open,
          }),
          { pushUntil: new Date(after.now.getTime() + DAY_MS) },
        );
      }
      return dto;
    });
  }
}

async function currentSeasonId(db: Tx): Promise<string> {
  const season = await db.season.findFirst({
    where: { isCurrent: true },
    select: { id: true },
  });
  if (!season) {
    throw ApiError.conflict(
      'SEASON_NOT_SYNCED',
      'A temporada atual ainda não foi sincronizada',
    );
  }
  return season.id;
}
