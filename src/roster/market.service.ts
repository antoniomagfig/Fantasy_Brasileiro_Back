import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiError } from '../common/api-error.js';
import { leagueTopic } from '../competition/competition.events.js';
import { isLeagueMember } from '../competition/lineup.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { notify } from '../notifications/notify.js';
import { marketChangedNote } from '../notifications/push-messages.js';
import { windowDto } from './free-agency.service.js';
import { roundWindow, sendRosterEvent } from './roster-moves.js';
import type { MarketMode } from './roster-rules.js';
import type { FreeAgencyWindowDto } from './roster.dto.js';

const DAY_MS = 86_400_000;

/**
 * Controle manual do mercado pelo comissário. O modo vale para a free
 * agency (contratar e dispensar) e para o aceite de trocas; propor troca
 * continua liberado. A escalação não depende do modo: trava sempre antes do
 * primeiro jogo da rodada.
 */
@Injectable()
export class MarketService {
  constructor(private readonly prisma: PrismaService) {}

  async get(user: AuthUser, leagueId: string): Promise<FreeAgencyWindowDto> {
    const db = this.prisma.db;
    const league = await db.league.findUnique({ where: { id: leagueId } });
    if (!league || !(await isLeagueMember(db, leagueId, user.id))) {
      throw ApiError.notFound('Liga não encontrada');
    }
    return windowDto(await roundWindow(db, league));
  }

  async setMode(
    user: AuthUser,
    leagueId: string,
    mode: MarketMode,
  ): Promise<FreeAgencyWindowDto> {
    return this.prisma.transaction(async (tx) => {
      // for update: contratações em andamento (for share em roundWindow)
      // terminam antes, e as seguintes já leem o modo novo.
      await tx.$queryRaw`
        select id from public.leagues where id = ${leagueId}::uuid for update`;
      const league = await tx.league.findUnique({ where: { id: leagueId } });
      if (!league || !(await isLeagueMember(tx, leagueId, user.id))) {
        throw ApiError.notFound('Liga não encontrada');
      }
      if (league.commissionerId !== user.id) {
        throw ApiError.forbidden('Só o comissário abre e fecha o mercado');
      }
      if (league.status === 'finished') {
        throw ApiError.conflict('LEAGUE_FINISHED', 'A liga já terminou');
      }
      const before = await roundWindow(tx, league);
      if (league.marketMode === mode) return windowDto(before);
      await tx.league.update({
        where: { id: leagueId },
        data: { marketMode: mode },
      });
      const after = await roundWindow(tx, { ...league, marketMode: mode });
      const dto = windowDto(after);
      await sendRosterEvent(tx, leagueTopic(leagueId), 'market_changed', {
        leagueId,
        window: dto,
      });
      const active =
        league.status === 'regular' || league.status === 'playoffs';
      if (active && before.open !== after.open) {
        const owners = await tx.team.findMany({
          where: { leagueId, ownerId: { not: null } },
          select: { ownerId: true },
        });
        await notify(
          tx,
          owners
            .map((o) => o.ownerId)
            .filter((id) => id !== league.commissionerId),
          marketChangedNote({
            leagueId,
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
