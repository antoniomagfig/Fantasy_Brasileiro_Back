import { HttpStatus, Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiError } from '../common/api-error.js';
import { PrismaService, type Tx } from '../database/prisma.service.js';
import {
  formationFromEnum,
  formationToEnum,
  POSITIONS,
  type Position,
} from '../draft/draft-rules.js';
import type { League, Team } from '../generated/prisma/client.js';
import { checkLineup, describeLineupProblem } from './competition-rules.js';
import type {
  LineupDto,
  LineupPlayerDto,
  RoundRefDto,
  SaveLineupInput,
} from './competition.dto.js';

type LockReason = 'ROUND_LOCKED' | 'LEAGUE_NOT_ACTIVE' | 'TEAM_FROZEN';

interface EditState {
  nextRound: RoundRefDto | null;
  reason: LockReason | null;
}

const ACTIVE = new Set<League['status']>(['regular', 'playoffs']);

/**
 * Escalação persistente do time: vale para todas as rodadas até o dono
 * mudar. Só edita com a liga em andamento, o time vivo e nenhuma rodada em
 * andamento; a próxima rodada precisa estar antes da trava.
 *
 * Concorrência com a trava: o PUT lê a próxima rodada com for share e o job
 * da trava pega for update na mesma linha. Uma edição em andamento termina
 * antes da cópia congelada; uma que chega depois encontra a rodada travada.
 */
@Injectable()
export class LineupService {
  constructor(private readonly prisma: PrismaService) {}

  async get(user: AuthUser, teamId: string): Promise<LineupDto> {
    const db = this.prisma.db;
    const { team, league } = await loadTeam(db, user, teamId);
    return readLineup(db, team, league, await editState(db, team, league));
  }

  async save(
    user: AuthUser,
    teamId: string,
    input: SaveLineupInput,
  ): Promise<LineupDto> {
    return this.prisma.transaction(async (tx) => {
      await tx.$executeRaw`select 1 from public.teams where id = ${teamId}::uuid for update`;
      const { team, league } = await loadTeam(tx, user, teamId);
      if (team.ownerId !== user.id) {
        throw ApiError.forbidden('Só o dono do time muda a escalação');
      }
      // Próxima rodada travada para leitura até o fim da transação.
      await tx.$queryRaw`
        select id from public.rounds
         where season_id = ${league.seasonId}::uuid and status = 'scheduled'
         order by number limit 1 for share`;
      const state = await editState(tx, team, league);
      if (state.reason) throw lockedError(state.reason);
      if (team.lineupVersion !== input.version) {
        throw ApiError.conflict(
          'LINEUP_VERSION_CONFLICT',
          'A escalação mudou em outro aparelho; recarregue',
        );
      }

      const roster = await tx.rosterSlot.findMany({
        where: { teamId },
        include: { player: { select: { position: true } } },
        orderBy: { slotNo: 'asc' },
      });
      const check = checkLineup(
        roster.map((r) => ({
          playerId: r.playerId,
          position: r.player.position,
        })),
        input.formation,
        input.starters,
      );
      if (!check.ok) {
        throw new ApiError(
          HttpStatus.BAD_REQUEST,
          'INVALID_LINEUP',
          check.problems.map(describeLineupProblem).join('; '),
          check.problems,
        );
      }

      await tx.lineupSlot.deleteMany({ where: { teamId } });
      await tx.lineupSlot.createMany({
        data: [
          ...check.starters.map((playerId) => ({
            leagueId: league.id,
            teamId,
            playerId,
            role: 'starter' as const,
          })),
          ...check.bench.map((playerId) => ({
            leagueId: league.id,
            teamId,
            playerId,
            role: 'bench' as const,
          })),
        ],
      });
      const saved = await tx.team.update({
        where: { id: teamId },
        data: {
          formation: formationToEnum(input.formation) as Team['formation'],
          lineupVersion: { increment: 1 },
        },
      });
      return readLineup(tx, saved, league, state);
    });
  }
}

/** Time e liga; 404 para quem não é membro da liga. */
export async function loadTeam(
  db: Tx,
  user: AuthUser,
  teamId: string,
): Promise<{ team: Team; league: League }> {
  const team = await db.team.findUnique({
    where: { id: teamId },
    include: { league: true },
  });
  if (!team || !(await isLeagueMember(db, team.leagueId, user.id))) {
    throw ApiError.notFound('Time não encontrado');
  }
  const { league, ...rest } = team;
  return { team: rest, league };
}

export async function isLeagueMember(
  db: Tx,
  leagueId: string,
  userId: string,
): Promise<boolean> {
  const count = await db.league.count({
    where: {
      id: leagueId,
      OR: [
        { commissionerId: userId },
        { teams: { some: { ownerId: userId } } },
      ],
    },
  });
  return count > 0;
}

async function editState(
  db: Tx,
  team: Team,
  league: League,
): Promise<EditState> {
  const [next] = await db.$queryRaw<
    { number: number; status: string; locks_at: Date | null; due: boolean }[]
  >`
    select number, status::text, locks_at,
           coalesce(locks_at <= now(), false) as due
      from public.rounds
     where season_id = ${league.seasonId}::uuid and status = 'scheduled'
     order by number limit 1`;
  const nextRound = next
    ? {
        number: next.number,
        status: next.status,
        locksAt: next.locks_at?.toISOString() ?? null,
      }
    : null;
  if (!ACTIVE.has(league.status)) {
    return { nextRound, reason: 'LEAGUE_NOT_ACTIVE' };
  }
  if (team.eliminatedAt) return { nextRound, reason: 'TEAM_FROZEN' };
  const inProgress = await db.round.count({
    where: { seasonId: league.seasonId, status: { in: ['locked', 'live'] } },
  });
  if (inProgress > 0 || !next || next.due) {
    return { nextRound, reason: 'ROUND_LOCKED' };
  }
  return { nextRound, reason: null };
}

function lockedError(reason: LockReason): ApiError {
  switch (reason) {
    case 'ROUND_LOCKED':
      return ApiError.conflict(
        'ROUND_LOCKED',
        'A rodada já travou; a escalação abre de novo no fechamento',
      );
    case 'LEAGUE_NOT_ACTIVE':
      return ApiError.conflict(
        'LEAGUE_NOT_ACTIVE',
        'A liga não está em andamento',
      );
    case 'TEAM_FROZEN':
      return ApiError.conflict('TEAM_FROZEN', 'Time eliminado está congelado');
  }
}

const positionOrder = (p: string) => POSITIONS.indexOf(p as Position);

async function readLineup(
  db: Tx,
  team: Team,
  league: League,
  state: EditState,
): Promise<LineupDto> {
  const slots = await db.lineupSlot.findMany({
    where: { teamId: team.id },
    include: {
      rosterSlot: {
        include: { player: { include: { club: true } } },
      },
    },
  });
  const sorted = slots.sort(
    (a, b) =>
      positionOrder(a.rosterSlot.player.position) -
        positionOrder(b.rosterSlot.player.position) ||
      a.rosterSlot.slotNo - b.rosterSlot.slotNo,
  );
  const toDto = (s: (typeof slots)[number]): LineupPlayerDto => ({
    playerId: s.playerId,
    name: s.rosterSlot.player.name,
    position: s.rosterSlot.player.position,
    clubShortName: s.rosterSlot.player.club?.shortName ?? null,
    clubBadgeUrl: s.rosterSlot.player.club?.badgeUrl ?? null,
    status: s.rosterSlot.player.status,
  });
  return {
    teamId: team.id,
    leagueId: league.id,
    formation: formationFromEnum(team.formation),
    lineupVersion: team.lineupVersion,
    editable: state.reason === null,
    ...(state.reason ? { lockedReason: state.reason } : {}),
    nextRound: state.nextRound,
    starters: sorted.filter((s) => s.role === 'starter').map(toDto),
    bench: sorted.filter((s) => s.role === 'bench').map(toDto),
  };
}
