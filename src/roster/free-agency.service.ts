import { HttpStatus, Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiError } from '../common/api-error.js';
import { leagueTopic } from '../competition/competition.events.js';
import { isLeagueMember } from '../competition/lineup.service.js';
import { PrismaService, type Tx } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { DROP_BLOCK_MS, freeSlots } from './roster-rules.js';
import {
  assertMoveAllowed,
  lockTeams,
  playerRefs,
  rewriteLineup,
  roundWindow,
  type RoundWindow,
  sendRosterEvent,
  windowClosedError,
} from './roster-moves.js';
import type {
  DropInput,
  FreeAgencyWindowDto,
  FreeAgentPageDto,
  FreeAgentsQuery,
  RosterMoveResultDto,
  SignInput,
  TransactionDto,
  TransactionsQuery,
} from './roster.dto.js';

/** Sempre termina em id para a paginação não repetir nem pular ninguém. */
const SORT = {
  name: [{ name: 'asc' }, { id: 'asc' }],
  prevSeasonPoints: [
    { prevSeasonPoints: 'desc' },
    { name: 'asc' },
    { id: 'asc' },
  ],
  gamesPlayed: [{ gamesPlayed: 'desc' }, { name: 'asc' }, { id: 'asc' }],
} satisfies Record<
  FreeAgentsQuery['sort'],
  Prisma.PlayerOrderByWithRelationInput[]
>;

/**
 * Free agency imediata, sem waivers: quem confirmar primeiro leva. O
 * unique (league_id, player_id) de roster_slots decide a corrida; a
 * segunda contratação desfaz a transação inteira (a dispensa junto) e
 * recebe PLAYER_TAKEN.
 *
 * Cada operação trava a linha do time (as ações do mesmo dono em dois
 * aparelhos ficam em fila) e a próxima rodada com for share (ver
 * roundWindow). Contratações por rodada são ilimitadas; o limite é o
 * tamanho do elenco da liga.
 */
@Injectable()
export class FreeAgencyService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    user: AuthUser,
    leagueId: string,
    query: FreeAgentsQuery,
  ): Promise<FreeAgentPageDto> {
    const db = this.prisma.db;
    const league = await db.league.findUnique({ where: { id: leagueId } });
    if (!league || !(await isLeagueMember(db, leagueId, user.id))) {
      throw ApiError.notFound('Liga não encontrada');
    }
    const myTeam = await db.team.findFirst({
      where: { leagueId, ownerId: user.id },
      select: { id: true, _count: { select: { rosterSlots: true } } },
    });
    const where: Prisma.PlayerWhereInput = {
      seasonId: league.seasonId,
      clubId: query.clubId ?? { not: null },
      status: { not: 'left' },
      rosterSlots: { none: { leagueId } },
      position: query.position,
      ...(query.q ? { name: { contains: query.q, mode: 'insensitive' } } : {}),
    };
    const [items, total, window] = await Promise.all([
      db.player.findMany({
        where,
        include: {
          club: { select: { shortName: true, badgeUrl: true } },
          blocks: myTeam
            ? {
                where: { teamId: myTeam.id, blockedUntil: { gt: new Date() } },
                select: { blockedUntil: true },
              }
            : false,
        },
        orderBy: SORT[query.sort],
        take: query.limit,
        skip: query.offset,
      }),
      db.player.count({ where }),
      roundWindow(db, league.seasonId),
    ]);
    return {
      window: windowDto(window),
      myTeamId: myTeam?.id ?? null,
      rosterSize: league.rosterSize,
      myRosterCount: myTeam?._count.rosterSlots ?? null,
      total,
      limit: query.limit,
      offset: query.offset,
      items: items.map((p) => ({
        id: p.id,
        name: p.name,
        fullName: p.fullName,
        position: p.position,
        status: p.status,
        clubId: p.clubId,
        clubShortName: p.club?.shortName ?? null,
        clubBadgeUrl: p.club?.badgeUrl ?? null,
        gamesPlayed: p.gamesPlayed,
        prevSeasonPoints: Number(p.prevSeasonPoints),
        blockedUntil: (p.blocks ?? [])[0]?.blockedUntil.toISOString() ?? null,
      })),
    };
  }

  async sign(
    user: AuthUser,
    teamId: string,
    input: SignInput,
  ): Promise<RosterMoveResultDto> {
    if (input.dropPlayerId === input.addPlayerId) {
      throw ApiError.conflict(
        'PLAYER_TAKEN',
        'O jogador já está no seu elenco',
      );
    }
    try {
      return await this.prisma.transaction((tx) =>
        this.move(tx, user, teamId, input.addPlayerId, input.dropPlayerId),
      );
    } catch (err) {
      // Outro time confirmou antes (unique (league_id, player_id)).
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw ApiError.conflict(
          'PLAYER_TAKEN',
          'Outro time contratou este jogador antes',
        );
      }
      throw err;
    }
  }

  drop(
    user: AuthUser,
    teamId: string,
    input: DropInput,
  ): Promise<RosterMoveResultDto> {
    return this.prisma.transaction((tx) =>
      this.move(tx, user, teamId, null, input.playerId),
    );
  }

  async transactions(
    user: AuthUser,
    leagueId: string,
    query: TransactionsQuery,
  ): Promise<TransactionDto[]> {
    const db = this.prisma.db;
    if (!(await isLeagueMember(db, leagueId, user.id))) {
      throw ApiError.notFound('Liga não encontrada');
    }
    const rows = await db.rosterTransaction.findMany({
      where: {
        leagueId,
        ...(query.before ? { createdAt: { lt: new Date(query.before) } } : {}),
      },
      include: {
        team: { select: { name: true } },
        player: { include: { club: { select: { shortName: true } } } },
        round: { select: { number: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit,
    });
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      teamId: r.teamId,
      teamName: r.team.name,
      player: {
        playerId: r.playerId,
        name: r.player.name,
        position: r.player.position,
        clubShortName: r.player.club?.shortName ?? null,
      },
      round: r.round?.number ?? null,
      tradeId: r.tradeId,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  /** Dispensa e/ou contrata numa transação só. */
  private async move(
    tx: Tx,
    user: AuthUser,
    teamId: string,
    addId: string | null,
    dropId: string | null | undefined,
  ): Promise<RosterMoveResultDto> {
    const team = (await lockTeams(tx, [teamId])).get(teamId);
    if (!team || !(await isLeagueMember(tx, team.leagueId, user.id))) {
      throw ApiError.notFound('Time não encontrado');
    }
    if (team.ownerId !== user.id) {
      throw ApiError.forbidden('Só o dono do time contrata e dispensa');
    }
    const { league } = team;
    assertMoveAllowed(league, team, addId ? 'add' : 'drop');
    const window = await roundWindow(tx, league.seasonId, true);
    if (!window.open) throw windowClosedError(window);

    const roster = await tx.rosterSlot.findMany({
      where: { teamId },
      select: { playerId: true, slotNo: true },
    });
    if (dropId && !roster.some((r) => r.playerId === dropId)) {
      throw ApiError.conflict(
        'NOT_ON_ROSTER',
        'O jogador a dispensar não está no seu elenco',
      );
    }

    if (addId) {
      if (roster.some((r) => r.playerId === addId)) {
        throw ApiError.conflict(
          'PLAYER_TAKEN',
          'O jogador já está no seu elenco',
        );
      }
      const player = await tx.player.findUnique({ where: { id: addId } });
      if (
        !player ||
        player.seasonId !== league.seasonId ||
        player.clubId === null ||
        player.status === 'left'
      ) {
        throw ApiError.conflict(
          'PLAYER_NOT_AVAILABLE',
          'Jogador fora da Série A desta temporada',
        );
      }
      const owner = await tx.rosterSlot.findUnique({
        where: { leagueId_playerId: { leagueId: league.id, playerId: addId } },
        select: { teamId: true },
      });
      if (owner) {
        throw ApiError.conflict(
          'PLAYER_TAKEN',
          'O jogador já está em outro elenco da liga',
        );
      }
      const block = await tx.playerBlock.findUnique({
        where: { teamId_playerId: { teamId, playerId: addId } },
      });
      if (block && block.blockedUntil > window.now) {
        throw new ApiError(
          HttpStatus.CONFLICT,
          'PLAYER_BLOCKED',
          `Você dispensou este jogador; pode contratá-lo de novo a partir de ${block.blockedUntil.toISOString()}`,
          [{ blockedUntil: block.blockedUntil.toISOString() }],
        );
      }
    }

    const used = roster
      .filter((r) => r.playerId !== dropId)
      .map((r) => r.slotNo);
    const slot = addId ? freeSlots(used, league.rosterSize, 1) : [];
    if (!slot) {
      throw ApiError.conflict(
        'ROSTER_FULL',
        `Elenco cheio (${league.rosterSize}): dispense alguém na mesma operação`,
      );
    }

    let blockedUntil: Date | null = null;
    if (dropId) {
      // Sai da escalação pela FK em cascata; propostas de troca com ele
      // são invalidadas pelo trigger da migração.
      await tx.rosterSlot.delete({
        where: { teamId_playerId: { teamId, playerId: dropId } },
      });
      blockedUntil = new Date(window.now.getTime() + DROP_BLOCK_MS);
      await tx.playerBlock.upsert({
        where: { teamId_playerId: { teamId, playerId: dropId } },
        create: { leagueId: league.id, teamId, playerId: dropId, blockedUntil },
        update: { blockedUntil },
      });
      await tx.rosterTransaction.create({
        data: {
          leagueId: league.id,
          teamId,
          playerId: dropId,
          type: 'drop',
          roundId: window.nextRoundId,
          createdBy: user.id,
        },
      });
    }
    if (addId) {
      await tx.rosterSlot.create({
        data: {
          leagueId: league.id,
          teamId,
          playerId: addId,
          slotNo: slot[0]!,
          acquiredVia: 'free_agency',
        },
      });
      await tx.rosterTransaction.create({
        data: {
          leagueId: league.id,
          teamId,
          playerId: addId,
          type: 'add',
          roundId: window.nextRoundId,
          createdBy: user.id,
        },
      });
    }
    // Bloqueios vencidos da liga não servem para nada.
    await tx.playerBlock.deleteMany({
      where: { leagueId: league.id, blockedUntil: { lte: window.now } },
    });

    const lineupVersion = await rewriteLineup(tx, team, addId ? [addId] : []);
    const refs = await playerRefs(
      tx,
      [addId, dropId].filter((x): x is string => !!x),
    );
    const added = addId ? refs.get(addId)! : null;
    const dropped = dropId ? refs.get(dropId)! : null;
    if (dropped) {
      await sendRosterEvent(tx, leagueTopic(league.id), 'player_dropped', {
        leagueId: league.id,
        teamId,
        player: dropped,
      });
    }
    if (added) {
      await sendRosterEvent(tx, leagueTopic(league.id), 'player_added', {
        leagueId: league.id,
        teamId,
        player: added,
      });
    }
    return {
      teamId,
      added,
      dropped,
      droppedBlockedUntil: blockedUntil?.toISOString() ?? null,
      rosterCount: roster.length + (addId ? 1 : 0) - (dropId ? 1 : 0),
      rosterSize: league.rosterSize,
      lineupVersion,
    };
  }
}

export function windowDto(w: RoundWindow): FreeAgencyWindowDto {
  return {
    open: w.open,
    mode: w.mode,
    reason: w.reason,
    opensAt: w.opensAt?.toISOString() ?? null,
    closesAt: w.closesAt?.toISOString() ?? null,
    serverNow: w.now.toISOString(),
  };
}
