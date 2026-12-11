import { HttpStatus, Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiError } from '../common/api-error.js';
import { leagueTopic } from '../competition/competition.events.js';
import { isLeagueMember } from '../competition/lineup.service.js';
import { PrismaService, type Tx } from '../database/prisma.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  tradeAcceptedPush,
  tradeReceivedPush,
  tradeRejectedNote,
} from '../notifications/push-messages.js';
import { notify } from '../notifications/notify.js';
import {
  describeTradeShapeProblem,
  freeSlots,
  tradeShapeProblem,
} from './roster-rules.js';
import {
  assertMoveAllowed,
  lockTeams,
  rewriteLineup,
  roundWindow,
  windowClosedError,
  sendRosterEvent,
  teamTopic,
} from './roster-moves.js';
import type {
  ProposeTradeInput,
  TradeDto,
  TradeItemDto,
  TradesQuery,
} from './roster.dto.js';

const tradeInclude = {
  proposer: { select: { id: true, name: true, ownerId: true } },
  receiver: { select: { id: true, name: true, ownerId: true } },
  items: {
    include: {
      player: { include: { club: { select: { shortName: true } } } },
    },
  },
} satisfies Prisma.TradeInclude;

type TradeRow = Prisma.TradeGetPayload<{ include: typeof tradeInclude }>;

/** Aviso de troca vale por um dia (a proposta expira na trava da rodada). */
const PUSH_TTL_MS = 24 * 60 * 60 * 1000;

/** Nomes dos jogadores da troca que saem do time dado. */
const playerNames = (trade: TradeRow, fromTeamId: string) =>
  trade.items
    .filter((i) => i.fromTeamId === fromTeamId)
    .map((i) => i.player.name);

type Outcome = { ok: true; trade: TradeDto } | { ok: false; error: ApiError };

/**
 * Trocas entre times da mesma liga, com aceite das duas partes e sem veto
 * (nem do comissário). Só na fase de liga; no mata-mata ninguém troca.
 *
 * - Proposta: quem propõe oferece jogadores do próprio elenco e pede do
 *   outro. Lados de tamanhos diferentes valem, se os dois elencos
 *   continuarem dentro do tamanho da liga.
 * - Aceite: o outro dono aceita e a troca vale na hora, numa transação
 *   que trava os dois times em ordem de id e confere que cada jogador
 *   ainda está com quem o ofereceu. A escalação dos dois é ajustada.
 * - Recusa (quem recebeu), cancelamento (quem propôs).
 * - Expiração: na trava da rodada e no início do mata-mata (RoundsService
 *   e syncPlayoffs). Invalidação: quando um jogador oferecido sai do
 *   elenco (trigger em roster_slots).
 */
@Injectable()
export class TradesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    user: AuthUser,
    leagueId: string,
    query: TradesQuery,
  ): Promise<TradeDto[]> {
    const db = this.prisma.db;
    if (!(await isLeagueMember(db, leagueId, user.id))) {
      throw ApiError.notFound('Liga não encontrada');
    }
    const myTeam = await db.team.findFirst({
      where: { leagueId, ownerId: user.id },
      select: { id: true },
    });
    // As do meu time em qualquer estado; das outras, só as aceitas (como a
    // RLS de trades).
    const visible: Prisma.TradeWhereInput[] = [{ status: 'accepted' }];
    if (myTeam) {
      visible.push(
        { proposerTeamId: myTeam.id },
        { receiverTeamId: myTeam.id },
      );
    }
    const trades = await db.trade.findMany({
      where: { leagueId, status: query.status, OR: visible },
      include: tradeInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
    return trades.map((t) => toDto(t, user.id));
  }

  async get(user: AuthUser, tradeId: string): Promise<TradeDto> {
    const db = this.prisma.db;
    const trade = await db.trade.findUnique({
      where: { id: tradeId },
      include: tradeInclude,
    });
    if (
      !trade ||
      !(await isLeagueMember(db, trade.leagueId, user.id)) ||
      (trade.status !== 'accepted' &&
        trade.proposer.ownerId !== user.id &&
        trade.receiver.ownerId !== user.id)
    ) {
      throw ApiError.notFound('Troca não encontrada');
    }
    return toDto(trade, user.id);
  }

  propose(
    user: AuthUser,
    leagueId: string,
    input: ProposeTradeInput,
  ): Promise<TradeDto> {
    return this.prisma.transaction(async (tx) => {
      if (!(await isLeagueMember(tx, leagueId, user.id))) {
        throw ApiError.notFound('Liga não encontrada');
      }
      const mine = await tx.team.findFirst({
        where: { leagueId, ownerId: user.id },
        select: { id: true },
      });
      if (!mine) {
        throw ApiError.forbidden('Você não tem time nesta liga');
      }
      if (mine.id === input.receiverTeamId) {
        throw new ApiError(
          HttpStatus.BAD_REQUEST,
          'VALIDATION',
          'Não dá para propor troca ao próprio time',
        );
      }
      const teams = await lockTeams(tx, [mine.id, input.receiverTeamId]);
      const proposer = teams.get(mine.id)!;
      const receiver = teams.get(input.receiverTeamId);
      if (!receiver || receiver.leagueId !== leagueId) {
        throw ApiError.notFound('Time não encontrado na liga');
      }
      if (!receiver.ownerId) {
        throw ApiError.conflict(
          'PLAYER_NOT_AVAILABLE',
          'O time está sem dono: não recebe propostas',
        );
      }
      const { league } = proposer;
      assertMoveAllowed(league, proposer, 'trade');
      assertMoveAllowed(league, receiver, 'trade');
      await this.assertRosters(
        tx,
        proposer.id,
        receiver.id,
        input.give,
        input.get,
      );
      const shape = await this.shape(
        tx,
        proposer.id,
        receiver.id,
        input.give,
        input.get,
        league.rosterSize,
      );
      if (shape) throw shape;

      const trade = await tx.trade.create({
        data: {
          leagueId,
          proposerTeamId: proposer.id,
          receiverTeamId: receiver.id,
          message: input.message ?? null,
          items: {
            create: [
              ...input.give.map((playerId) => ({
                leagueId,
                playerId,
                fromTeamId: proposer.id,
              })),
              ...input.get.map((playerId) => ({
                leagueId,
                playerId,
                fromTeamId: receiver.id,
              })),
            ],
          },
        },
        include: tradeInclude,
      });
      await sendRosterEvent(tx, teamTopic(receiver.id), 'trade_proposed', {
        leagueId,
        tradeId: trade.id,
        proposerTeamId: proposer.id,
      });
      await notify(
        tx,
        [receiver.ownerId],
        tradeReceivedPush({
          leagueId,
          leagueName: league.name,
          tradeId: trade.id,
          proposerTeamName: proposer.name,
          offered: playerNames(trade, proposer.id),
          requested: playerNames(trade, receiver.id),
        }),
        { pushUntil: new Date(Date.now() + PUSH_TTL_MS) },
      );
      return toDto(trade, user.id);
    });
  }

  async accept(user: AuthUser, tradeId: string): Promise<TradeDto> {
    const outcome = await this.prisma.transaction(
      (tx) => this.acceptTx(tx, user, tradeId),
      30_000,
    );
    if (!outcome.ok) throw outcome.error;
    return outcome.trade;
  }

  reject(user: AuthUser, tradeId: string): Promise<TradeDto> {
    return this.respond(user, tradeId, 'rejected');
  }

  cancel(user: AuthUser, tradeId: string): Promise<TradeDto> {
    return this.respond(user, tradeId, 'cancelled');
  }

  // -------------------------------------------------------------------------

  private async acceptTx(
    tx: Tx,
    user: AuthUser,
    tradeId: string,
  ): Promise<Outcome> {
    // Os times primeiro (em ordem de id), a proposta depois: a dispensa
    // trava o time e o trigger mexe na proposta, na mesma ordem.
    const peek = await tx.trade.findUnique({
      where: { id: tradeId },
      select: { proposerTeamId: true, receiverTeamId: true, leagueId: true },
    });
    if (!peek || !(await isLeagueMember(tx, peek.leagueId, user.id))) {
      throw ApiError.notFound('Troca não encontrada');
    }
    const teams = await lockTeams(tx, [
      peek.proposerTeamId,
      peek.receiverTeamId,
    ]);
    await tx.$queryRaw`select id from public.trades where id = ${tradeId}::uuid for update`;
    const trade = await tx.trade.findUniqueOrThrow({
      where: { id: tradeId },
      include: tradeInclude,
    });
    const proposer = teams.get(trade.proposerTeamId)!;
    const receiver = teams.get(trade.receiverTeamId)!;
    if (receiver.ownerId !== user.id) {
      if (proposer.ownerId === user.id) {
        throw ApiError.forbidden('Quem recebeu a proposta é que aceita');
      }
      throw ApiError.notFound('Troca não encontrada');
    }
    assertPending(trade.status);
    const { league } = proposer;
    assertMoveAllowed(league, proposer, 'trade');
    assertMoveAllowed(league, receiver, 'trade');
    // Elenco só muda com a rodada aberta: a cópia congelada da rodada em
    // andamento não pode divergir do elenco.
    const window = await roundWindow(tx, league, true);
    if (window.reason === 'COMMISSIONER_CLOSED')
      throw windowClosedError(window);
    if (
      window.reason === 'ROUND_IN_PROGRESS' ||
      window.reason === 'NO_OPEN_ROUND'
    ) {
      throw ApiError.conflict(
        'ROUND_LOCKED',
        'A rodada está em andamento: aceite a troca depois do fechamento',
      );
    }

    const give = trade.items
      .filter((i) => i.fromTeamId === proposer.id)
      .map((i) => i.playerId);
    const get = trade.items
      .filter((i) => i.fromTeamId === receiver.id)
      .map((i) => i.playerId);
    const stillThere = await tx.rosterSlot.count({
      where: {
        OR: trade.items.map((i) => ({
          teamId: i.fromTeamId,
          playerId: i.playerId,
        })),
      },
    });
    if (stillThere !== trade.items.length) {
      const invalid = await tx.trade.update({
        where: { id: tradeId },
        data: { status: 'invalidated', respondedAt: window.now },
        include: tradeInclude,
      });
      return {
        ok: false,
        error: new ApiError(
          HttpStatus.CONFLICT,
          'TRADE_INVALID',
          'Um dos jogadores já não está com quem o ofereceu: a proposta foi invalidada',
          [{ trade: toDto(invalid, user.id) }],
        ),
      };
    }
    const shape = await this.shape(
      tx,
      proposer.id,
      receiver.id,
      give,
      get,
      league.rosterSize,
    );
    if (shape) return { ok: false, error: shape };

    const accepted = await tx.trade.update({
      where: { id: tradeId },
      data: { status: 'accepted', respondedAt: window.now },
      include: tradeInclude,
    });
    // Saem todos e depois entram: os slots liberados são reaproveitados.
    // O trigger invalida as outras propostas pendentes com esses jogadores.
    await tx.rosterSlot.deleteMany({
      where: {
        OR: trade.items.map((i) => ({
          teamId: i.fromTeamId,
          playerId: i.playerId,
        })),
      },
    });
    for (const [to, from, players] of [
      [proposer, receiver, get],
      [receiver, proposer, give],
    ] as const) {
      const used = await tx.rosterSlot.findMany({
        where: { teamId: to.id },
        select: { slotNo: true },
      });
      const slots = freeSlots(
        used.map((u) => u.slotNo),
        league.rosterSize,
        players.length,
      );
      if (!slots) throw new Error('Elenco estourou depois da checagem');
      await tx.rosterSlot.createMany({
        data: players.map((playerId, i) => ({
          leagueId: league.id,
          teamId: to.id,
          playerId,
          slotNo: slots[i]!,
          acquiredVia: 'trade' as const,
        })),
      });
      await tx.rosterTransaction.createMany({
        data: players.flatMap((playerId) => [
          {
            leagueId: league.id,
            teamId: from.id,
            playerId,
            type: 'trade_out' as const,
            roundId: window.nextRoundId,
            tradeId,
            createdBy: user.id,
          },
          {
            leagueId: league.id,
            teamId: to.id,
            playerId,
            type: 'trade_in' as const,
            roundId: window.nextRoundId,
            tradeId,
            createdBy: user.id,
          },
        ]),
      });
    }
    await rewriteLineup(tx, proposer, get);
    await rewriteLineup(tx, receiver, give);

    const payload = {
      leagueId: league.id,
      tradeId,
      proposerTeamId: proposer.id,
      receiverTeamId: receiver.id,
    };
    await sendRosterEvent(
      tx,
      leagueTopic(league.id),
      'trade_accepted',
      payload,
    );
    await sendRosterEvent(
      tx,
      teamTopic(proposer.id),
      'trade_accepted',
      payload,
    );
    await notify(
      tx,
      [proposer.ownerId],
      tradeAcceptedPush({
        leagueId: league.id,
        leagueName: league.name,
        tradeId,
        receiverTeamName: receiver.name,
        incoming: playerNames(trade, receiver.id),
        outgoing: playerNames(trade, proposer.id),
      }),
      { pushUntil: new Date(Date.now() + PUSH_TTL_MS) },
    );
    return { ok: true, trade: toDto(accepted, user.id) };
  }

  private respond(
    user: AuthUser,
    tradeId: string,
    status: 'rejected' | 'cancelled',
  ): Promise<TradeDto> {
    return this.prisma.transaction(async (tx) => {
      await tx.$queryRaw`select id from public.trades where id = ${tradeId}::uuid for update`;
      const trade = await tx.trade.findUnique({
        where: { id: tradeId },
        include: tradeInclude,
      });
      const ownerSide =
        status === 'rejected' ? trade?.receiver : trade?.proposer;
      const otherSide =
        status === 'rejected' ? trade?.proposer : trade?.receiver;
      if (
        !trade ||
        !ownerSide ||
        !otherSide ||
        (ownerSide.ownerId !== user.id && otherSide.ownerId !== user.id)
      ) {
        throw ApiError.notFound('Troca não encontrada');
      }
      if (ownerSide.ownerId !== user.id) {
        throw ApiError.forbidden(
          status === 'rejected'
            ? 'Só quem recebeu a proposta recusa; quem propôs cancela'
            : 'Só quem propôs cancela; quem recebeu recusa',
        );
      }
      assertPending(trade.status);
      const saved = await tx.trade.update({
        where: { id: tradeId },
        data: { status, respondedAt: new Date() },
        include: tradeInclude,
      });
      await sendRosterEvent(
        tx,
        teamTopic(otherSide.id),
        status === 'rejected' ? 'trade_rejected' : 'trade_cancelled',
        { leagueId: trade.leagueId, tradeId },
      );
      if (status === 'rejected') {
        // Só na central: recusa não pede ação de ninguém, não vale um push.
        const league = await tx.league.findUnique({
          where: { id: trade.leagueId },
          select: { name: true },
        });
        await notify(
          tx,
          [otherSide.ownerId],
          tradeRejectedNote({
            leagueId: trade.leagueId,
            leagueName: league?.name ?? 'sua liga',
            tradeId,
            receiverTeamName: ownerSide.name,
          }),
          { pushUntil: null },
        );
      }
      return toDto(saved, user.id);
    });
  }

  /** Cada jogador está no elenco de quem o oferece. */
  private async assertRosters(
    tx: Tx,
    proposerId: string,
    receiverId: string,
    give: readonly string[],
    get: readonly string[],
  ): Promise<void> {
    const [mine, theirs] = await Promise.all([
      tx.rosterSlot.count({
        where: { teamId: proposerId, playerId: { in: [...give] } },
      }),
      tx.rosterSlot.count({
        where: { teamId: receiverId, playerId: { in: [...get] } },
      }),
    ]);
    if (mine !== new Set(give).size || theirs !== new Set(get).size) {
      throw ApiError.conflict(
        'NOT_ON_ROSTER',
        'Cada jogador oferecido precisa estar no elenco do time que o entrega',
      );
    }
  }

  private async shape(
    tx: Tx,
    proposerId: string,
    receiverId: string,
    give: readonly string[],
    get: readonly string[],
    rosterSize: number,
  ): Promise<ApiError | null> {
    const [proposerRosterCount, receiverRosterCount] = await Promise.all([
      tx.rosterSlot.count({ where: { teamId: proposerId } }),
      tx.rosterSlot.count({ where: { teamId: receiverId } }),
    ]);
    const problem = tradeShapeProblem({
      give,
      get,
      proposerRosterCount,
      receiverRosterCount,
      rosterSize,
    });
    if (!problem) return null;
    const overflow =
      problem === 'PROPOSER_ROSTER_OVERFLOW' ||
      problem === 'RECEIVER_ROSTER_OVERFLOW';
    return new ApiError(
      overflow ? HttpStatus.CONFLICT : HttpStatus.BAD_REQUEST,
      overflow ? 'ROSTER_FULL' : 'VALIDATION',
      describeTradeShapeProblem(problem),
    );
  }
}

function assertPending(status: string): void {
  if (status !== 'pending') {
    throw ApiError.conflict(
      'TRADE_NOT_PENDING',
      `A proposta não está mais pendente (${status})`,
    );
  }
}

function toDto(t: TradeRow, userId: string): TradeDto {
  const item = (i: TradeRow['items'][number]): TradeItemDto => ({
    playerId: i.playerId,
    name: i.player.name,
    position: i.player.position,
    clubShortName: i.player.club?.shortName ?? null,
    fromTeamId: i.fromTeamId,
  });
  return {
    id: t.id,
    leagueId: t.leagueId,
    status: t.status,
    proposer: {
      teamId: t.proposer.id,
      teamName: t.proposer.name,
      gives: t.items.filter((i) => i.fromTeamId === t.proposer.id).map(item),
    },
    receiver: {
      teamId: t.receiver.id,
      teamName: t.receiver.name,
      gives: t.items.filter((i) => i.fromTeamId === t.receiver.id).map(item),
    },
    message: t.message,
    createdAt: t.createdAt.toISOString(),
    respondedAt: t.respondedAt?.toISOString() ?? null,
    myRole:
      t.proposer.ownerId === userId
        ? 'proposer'
        : t.receiver.ownerId === userId
          ? 'receiver'
          : 'none',
  };
}
