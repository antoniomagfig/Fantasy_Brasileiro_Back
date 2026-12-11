import { HttpStatus, Injectable } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiError } from '../common/api-error.js';
import { PrismaService, type Tx } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { League, Profile, Team } from '../generated/prisma/client.js';
import { UsersService } from '../users/users.service.js';
import { settleOrder } from '../draft/draft-order.js';
import { leagueTopic } from '../competition/competition.events.js';
import { notify } from '../notifications/notify.js';
import {
  leagueDeletedNote,
  teamJoinedNote,
  teamRemovedNote,
} from '../notifications/push-messages.js';
import {
  benchSize,
  checkSettings,
  defaultStartRound,
  generateInviteCode,
  leagueEndRound,
  leaguePhaseRounds,
  normalizeInviteCode,
  sameName,
  type LeagueSettings,
  type SettingsProblem,
} from './league-rules.js';
import type {
  CreateLeagueInput,
  DeleteLeagueInput,
  HandoverDto,
  InviteCodeDto,
  JoinLeagueInput,
  JoinResultDto,
  LeagueDto,
  ScoringItemDto,
  TeamDto,
  UpdateLeagueInput,
  UpdateScoringInput,
} from './leagues.dto.js';

type LeagueWithTeams = League & {
  season: { year: number };
  teams: (Team & { owner: Profile | null })[];
};

const PROBLEM_MESSAGES: Record<SettingsProblem, string> = {
  PLAYOFF_FORMAT_NEEDS_8: 'Quartas de final só com 8 times ou mais',
  ROUNDS_DONT_FIT:
    'A liga não cabe nas 38 rodadas: comece antes ou use menos times',
  START_ROUND_PASSED:
    'A rodada de início já travou: escolha a primeira rodada ainda aberta ou uma depois dela',
  NO_OPEN_ROUND:
    'Nenhuma rodada do Brasileirão está aberta agora (a temporada acabou ou o calendário ainda não saiu). Dá para criar ligas quando a próxima temporada abrir.',
};

@Injectable()
export class LeaguesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
  ) {}

  // -------------------------------------------------------------------------
  // Leitura
  // -------------------------------------------------------------------------

  async get(user: AuthUser, leagueId: string): Promise<LeagueDto> {
    const league = await this.loadForMember(this.prisma.db, user, leagueId);
    return toLeagueDto(league, user.id);
  }

  async scoring(user: AuthUser, leagueId: string): Promise<ScoringItemDto[]> {
    await this.loadForMember(this.prisma.db, user, leagueId);
    return this.readScoring(this.prisma.db, leagueId);
  }

  // -------------------------------------------------------------------------
  // Comissário
  // -------------------------------------------------------------------------

  /** Cria a liga; quem cria vira comissário e ganha o primeiro time. */
  async create(user: AuthUser, input: CreateLeagueInput): Promise<LeagueDto> {
    const teamName = await this.users.teamNameFor(user, input.teamName);
    const leagueId = await this.prisma.transaction(async (tx) => {
      const season = await tx.season.findFirst({ where: { isCurrent: true } });
      if (!season) {
        throw ApiError.conflict(
          'SEASON_NOT_SYNCED',
          'Nenhuma temporada importada ainda: rode a sincronização do provedor',
        );
      }
      const firstOpen = await firstOpenRound(tx, season.id);
      const startRound =
        input.startRound ??
        defaultStartRound(firstOpen, input.size, input.playoffFormat) ??
        // Sem rodada que caiba: deixa checkSettings explicar o motivo.
        firstOpen ??
        38;
      const settings: LeagueSettings = { ...input, startRound };
      assertSettings(settings, firstOpen);

      const league = await createWithUniqueCode((inviteCode) =>
        tx.league.create({
          data: {
            name: input.name,
            seasonId: season.id,
            commissionerId: user.id,
            size: settings.size,
            startRound: settings.startRound,
            playoffFormat: settings.playoffFormat,
            pickSeconds: settings.pickSeconds,
            rosterSize: settings.rosterSize,
            draftRoundBreak: input.draftRoundBreak,
            inviteCode,
            tiebreakSeed: randomInt(2 ** 31 - 1),
          },
        }),
      );
      await tx.team.create({
        data: { leagueId: league.id, ownerId: user.id, name: teamName },
      });
      // A tabela padrão vira a tabela da liga; o comissário muda antes do draft.
      await tx.$executeRaw`
        insert into public.league_scoring (league_id, scout_code, points)
        select ${league.id}::uuid, code, default_points from public.scout_types`;
      return league.id;
    });
    return this.get(user, leagueId);
  }

  async update(
    user: AuthUser,
    leagueId: string,
    input: UpdateLeagueInput,
  ): Promise<LeagueDto> {
    await this.prisma.transaction(async (tx) => {
      const league = await this.lockForCommissioner(tx, user, leagueId);
      // O nome e a pausa entre rodadas do draft não mexem em regra da
      // competição: mudam depois do setup (a pausa também no meio do draft).
      const onlyLight = Object.keys(input).every(
        (k) => k === 'name' || k === 'draftRoundBreak',
      );
      if (onlyLight && league.status !== 'setup') {
        if (league.status === 'finished') {
          throw ApiError.conflict('LEAGUE_FINISHED', 'A liga já terminou');
        }
        await tx.league.update({
          where: { id: leagueId },
          data: { name: input.name, draftRoundBreak: input.draftRoundBreak },
        });
        return;
      }
      assertSetup(league);
      const settings: LeagueSettings = {
        size: input.size ?? league.size,
        startRound: input.startRound ?? league.startRound,
        playoffFormat: input.playoffFormat ?? league.playoffFormat,
        pickSeconds: input.pickSeconds ?? league.pickSeconds,
        rosterSize: input.rosterSize ?? league.rosterSize,
      };
      const draftRoundBreak = input.draftRoundBreak ?? league.draftRoundBreak;
      const teams = await tx.team.count({ where: { leagueId } });
      if (settings.size < teams) {
        throw ApiError.conflict(
          'SIZE_BELOW_TEAMS',
          `A liga já tem ${teams} times`,
        );
      }
      // A rodada de início só é conferida contra o calendário se mudou.
      const firstOpen =
        input.startRound !== undefined
          ? await firstOpenRound(tx, league.seasonId)
          : Math.min(settings.startRound, league.startRound);
      assertSettings(settings, firstOpen);
      await tx.league.update({
        where: { id: leagueId },
        data: { ...settings, draftRoundBreak, name: input.name },
      });
    });
    return this.get(user, leagueId);
  }

  async updateScoring(
    user: AuthUser,
    leagueId: string,
    input: UpdateScoringInput,
  ): Promise<ScoringItemDto[]> {
    return this.prisma.transaction(async (tx) => {
      const league = await this.lockForCommissioner(tx, user, leagueId);
      assertSetup(league);
      const known = new Set(
        (await tx.scoutType.findMany({ select: { code: true } })).map(
          (s) => s.code,
        ),
      );
      const unknown = input.items.filter((i) => !known.has(i.scoutCode));
      if (unknown.length > 0) {
        throw new ApiError(
          HttpStatus.BAD_REQUEST,
          'UNKNOWN_SCOUT',
          `Scout desconhecido: ${unknown.map((i) => i.scoutCode).join(', ')}`,
        );
      }
      for (const item of input.items) {
        await tx.leagueScoring.upsert({
          where: {
            leagueId_scoutCode: { leagueId, scoutCode: item.scoutCode },
          },
          create: { leagueId, scoutCode: item.scoutCode, points: item.points },
          update: { points: item.points },
        });
      }
      return this.readScoring(tx, leagueId);
    });
  }

  /** Gera um convite novo; o anterior deixa de valer. */
  async regenerateInvite(
    user: AuthUser,
    leagueId: string,
  ): Promise<InviteCodeDto> {
    return this.prisma.transaction(async (tx) => {
      const league = await this.lockForCommissioner(tx, user, leagueId);
      if (league.status === 'finished') {
        throw ApiError.conflict('LEAGUE_FINISHED', 'A liga já terminou');
      }
      const updated = await createWithUniqueCode((inviteCode) =>
        tx.league.update({ where: { id: leagueId }, data: { inviteCode } }),
      );
      return { inviteCode: updated.inviteCode };
    });
  }

  /**
   * Repasse de time (S): gera um código de uso único. Quem entrar na liga
   * com ele assume o time, e o dono atual (se houver) perde o time.
   */
  async handover(
    user: AuthUser,
    leagueId: string,
    teamId: string,
  ): Promise<HandoverDto> {
    return this.prisma.transaction(async (tx) => {
      const league = await this.lockForCommissioner(tx, user, leagueId);
      if (league.status === 'finished') {
        throw ApiError.conflict('LEAGUE_FINISHED', 'A liga já terminou');
      }
      const team = await findTeamInLeague(tx, leagueId, teamId);
      if (team.ownerId === league.commissionerId) {
        throw ApiError.conflict(
          'COMMISSIONER_CANNOT_LEAVE',
          'O time do comissário não pode ser repassado',
        );
      }
      const updated = await createWithUniqueCode((handoverCode) =>
        tx.team.update({ where: { id: teamId }, data: { handoverCode } }),
      );
      return { teamId, handoverCode: updated.handoverCode! };
    });
  }

  /**
   * Antes do draft, o comissário remove um time ou o dono sai (o time é
   * apagado). Depois do draft, só o dono sai, e o time fica abandonado para
   * o comissário repassar.
   */
  async removeTeam(
    user: AuthUser,
    leagueId: string,
    teamId: string,
  ): Promise<void> {
    await this.prisma.transaction(async (tx) => {
      const league = await lockLeague(tx, leagueId);
      const team = await tx.team.findFirst({ where: { id: teamId, leagueId } });
      const isCommissioner = league?.commissionerId === user.id;
      const isOwner = team?.ownerId === user.id;
      if (!league || !team || (!isCommissioner && !isOwner)) {
        // Sem distinguir "não existe" de "não é seu" para quem é de fora.
        if (
          league &&
          (isCommissioner || (await isMember(tx, leagueId, user.id)))
        ) {
          throw team
            ? ApiError.forbidden('Só o comissário ou o dono do time')
            : ApiError.notFound('Time não encontrado');
        }
        throw ApiError.notFound('Liga não encontrada');
      }
      if (team.ownerId === league.commissionerId) {
        throw ApiError.conflict(
          'COMMISSIONER_CANNOT_LEAVE',
          'O comissário não pode sair da própria liga',
        );
      }
      if (league.status === 'setup') {
        await tx.team.delete({ where: { id: teamId } });
        // Ordem já sorteada: fecha o buraco de quem saiu.
        await settleOrder(tx, leagueId);
        if (!isOwner) {
          await notify(
            tx,
            [team.ownerId],
            teamRemovedNote({ leagueName: league.name }),
            { pushUntil: new Date(Date.now() + DAY_MS) },
          );
        }
        return;
      }
      if (!isOwner) {
        throw ApiError.conflict(
          'LEAGUE_NOT_IN_SETUP',
          'Depois do draft o comissário não remove times: use o repasse',
        );
      }
      await tx.team.update({
        where: { id: teamId },
        data: { ownerId: null, autoDraft: true },
      });
    });
  }

  /**
   * Comissário exclui a liga, em qualquer fase. Confirma pelo nome digitado
   * (sem diferenciar maiúsculas). Times, elencos, draft, confrontos, trocas
   * e histórico somem em cascata; a fila de push da liga que ainda não saiu
   * é descartada, e as notificações da liga somem da central. Cada outro
   * dono de time recebe um aviso (central e push) de que a liga acabou.
   */
  async remove(
    user: AuthUser,
    leagueId: string,
    input: DeleteLeagueInput,
  ): Promise<void> {
    await this.prisma.transaction(async (tx) => {
      const league = await this.lockForCommissioner(tx, user, leagueId);
      if (!sameName(input.name, league.name)) {
        throw new ApiError(
          HttpStatus.BAD_REQUEST,
          'CONFIRMATION_MISMATCH',
          'Digite o nome da liga exatamente como aparece para confirmar',
        );
      }
      // Trava o draft também: o relógio do draft não age numa liga que some.
      await tx.$queryRaw`
        select id from public.drafts where league_id = ${leagueId}::uuid for update`;
      const members = await tx.team.findMany({
        where: { leagueId, ownerId: { not: null } },
        select: { ownerId: true },
      });
      await tx.$executeRaw`
        delete from public.push_outbox
         where sent_at is null and data->>'leagueId' = ${leagueId}::text`;
      // Trocas antes dos elencos: apagar um elenco com proposta pendente
      // dispararia a invalidação (e as regras de fase) à toa.
      await tx.trade.deleteMany({ where: { leagueId } });
      await tx.league.update({
        where: { id: leagueId },
        data: { championTeamId: null },
      });
      // Quem está com a liga aberta sai dela (app escuta league:{id}).
      await tx.$executeRaw`
        select realtime.send(${JSON.stringify({ leagueId })}::jsonb,
                             'league_deleted'::text,
                             ${leagueTopic(leagueId)}::text, true)`;
      await tx.league.delete({ where: { id: leagueId } });
      await notify(
        tx,
        members
          .map((m) => m.ownerId)
          .filter((id) => id !== league.commissionerId),
        leagueDeletedNote({ leagueName: league.name }),
        { pushUntil: new Date(Date.now() + DAY_MS) },
      );
    });
  }

  // -------------------------------------------------------------------------
  // Membros
  // -------------------------------------------------------------------------

  /** Entra pelo convite da liga ou assume um time pelo código de repasse. */
  async join(user: AuthUser, input: JoinLeagueInput): Promise<JoinResultDto> {
    const teamName = await this.users.teamNameFor(user, input.teamName);
    const code = normalizeInviteCode(input.inviteCode);
    return this.prisma.transaction(async (tx) => {
      const byInvite = await tx.league.findUnique({
        where: { inviteCode: code },
        select: { id: true },
      });
      if (byInvite) return this.joinByInvite(tx, user, byInvite.id, teamName);

      const team = await tx.team.findUnique({
        where: { handoverCode: code },
        select: { id: true, leagueId: true },
      });
      if (!team) {
        throw ApiError.conflict('INVALID_INVITE', 'Código de convite inválido');
      }
      const league = await lockLeague(tx, team.leagueId);
      if (!league) throw ApiError.notFound('Liga não encontrada');
      if (league.status === 'finished') {
        throw ApiError.conflict('LEAGUE_FINISHED', 'A liga já terminou');
      }
      await assertNotMember(tx, league.id, user.id);
      // Confere o código de novo com a liga travada (outro pode ter usado).
      const claimed = await tx.team.updateMany({
        where: { id: team.id, handoverCode: code },
        data: { ownerId: user.id, handoverCode: null, autoDraft: false },
      });
      if (claimed.count === 0) {
        throw ApiError.conflict('INVALID_INVITE', 'Código de convite inválido');
      }
      await notifyJoined(tx, league, user.id, team.id, true);
      return { leagueId: league.id, teamId: team.id, tookOver: true };
    });
  }

  async renameTeam(
    user: AuthUser,
    teamId: string,
    name: string,
  ): Promise<TeamDto> {
    const team = await this.prisma.db.team.findUnique({
      where: { id: teamId },
      include: { league: true },
    });
    if (!team || !(await isMember(this.prisma.db, team.leagueId, user.id))) {
      throw ApiError.notFound('Time não encontrado');
    }
    if (team.ownerId !== user.id) {
      throw ApiError.forbidden('Só o dono muda o nome do time');
    }
    const updated = await this.prisma.db.team.update({
      where: { id: teamId },
      data: { name },
      include: { owner: true },
    });
    return toTeamDto(updated, team.league.commissionerId, user.id);
  }

  // -------------------------------------------------------------------------
  // Auxiliares
  // -------------------------------------------------------------------------

  private async joinByInvite(
    tx: Tx,
    user: AuthUser,
    leagueId: string,
    teamName: string,
  ): Promise<JoinResultDto> {
    const league = await lockLeague(tx, leagueId);
    if (!league) throw ApiError.notFound('Liga não encontrada');
    if (league.status !== 'setup') {
      throw ApiError.conflict(
        'LEAGUE_NOT_IN_SETUP',
        'A liga já fez o draft e não aceita novos times',
      );
    }
    await assertNotMember(tx, leagueId, user.id);
    const teams = await tx.team.count({ where: { leagueId } });
    if (teams >= league.size) {
      throw ApiError.conflict('LEAGUE_FULL', 'A liga já tem todos os times');
    }
    const team = await tx.team.create({
      data: { leagueId, ownerId: user.id, name: teamName },
    });
    // Ordem já sorteada: quem chega vai para o fim.
    await settleOrder(tx, leagueId);
    await notifyJoined(tx, league, user.id, team.id, false);
    return { leagueId, teamId: team.id, tookOver: false };
  }

  private async loadForMember(
    db: Tx,
    user: AuthUser,
    leagueId: string,
  ): Promise<LeagueWithTeams> {
    const league = await db.league.findUnique({
      where: { id: leagueId },
      include: {
        season: { select: { year: true } },
        teams: {
          include: { owner: true },
          orderBy: [{ draftSlot: 'asc' }, { createdAt: 'asc' }],
        },
      },
    });
    const member =
      league &&
      (league.commissionerId === user.id ||
        league.teams.some((t) => t.ownerId === user.id));
    if (!league || !member) throw ApiError.notFound('Liga não encontrada');
    return league;
  }

  /** Trava a liga e confere que o usuário é o comissário. */
  private async lockForCommissioner(
    tx: Tx,
    user: AuthUser,
    leagueId: string,
  ): Promise<League> {
    const league = await lockLeague(tx, leagueId);
    if (!league) throw ApiError.notFound('Liga não encontrada');
    if (league.commissionerId !== user.id) {
      if (await isMember(tx, leagueId, user.id)) {
        throw ApiError.forbidden('Só o comissário pode fazer isso');
      }
      throw ApiError.notFound('Liga não encontrada');
    }
    return league;
  }

  private async readScoring(
    db: Tx,
    leagueId: string,
  ): Promise<ScoringItemDto[]> {
    const rows = await db.leagueScoring.findMany({
      where: { leagueId },
      include: { scoutType: true },
      orderBy: { scoutType: { sortOrder: 'asc' } },
    });
    return rows.map((r) => ({
      scoutCode: r.scoutCode,
      shortCode: r.scoutType.shortCode,
      name: r.scoutType.name,
      points: Number(r.points),
      defaultPoints: Number(r.scoutType.defaultPoints),
      positions: r.scoutType.positions,
    }));
  }
}

// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;

/** Avisa o comissário que alguém entrou (ou assumiu um time repassado). */
async function notifyJoined(
  tx: Tx,
  league: League,
  userId: string,
  teamId: string,
  tookOver: boolean,
): Promise<void> {
  if (userId === league.commissionerId) return;
  // Em sequência: a transação usa uma conexão só.
  const profile = await tx.profile.findUnique({ where: { id: userId } });
  const team = await tx.team.findUnique({ where: { id: teamId } });
  const teams = await tx.team.count({ where: { leagueId: league.id } });
  await notify(
    tx,
    [league.commissionerId],
    teamJoinedNote({
      leagueId: league.id,
      leagueName: league.name,
      ownerName: profile?.displayName ?? 'Alguém',
      teamName: team?.name ?? 'um time',
      teams,
      size: league.size,
      tookOver,
    }),
    { pushUntil: new Date(Date.now() + DAY_MS) },
  );
}

/** select ... for update na liga: serializa entradas, saídas e mudanças. */
async function lockLeague(tx: Tx, leagueId: string): Promise<League | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    select id from public.leagues where id = ${leagueId}::uuid for update`;
  if (rows.length === 0) return null;
  return tx.league.findUnique({ where: { id: leagueId } });
}

async function isMember(db: Tx, leagueId: string, userId: string) {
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

async function assertNotMember(tx: Tx, leagueId: string, userId: string) {
  const mine = await tx.team.count({ where: { leagueId, ownerId: userId } });
  if (mine > 0) {
    throw ApiError.conflict(
      'ALREADY_IN_LEAGUE',
      'Você já tem um time nesta liga',
    );
  }
}

async function findTeamInLeague(tx: Tx, leagueId: string, teamId: string) {
  const team = await tx.team.findFirst({ where: { id: teamId, leagueId } });
  if (!team) throw ApiError.notFound('Time não encontrado');
  return team;
}

/** Primeira rodada da temporada ainda não travada, pelo relógio do banco. */
async function firstOpenRound(
  tx: Tx,
  seasonId: string,
): Promise<number | null> {
  const rows = await tx.$queryRaw<{ number: number }[]>`
    select number from public.rounds
     where season_id = ${seasonId}::uuid and status = 'scheduled'
       and (locks_at is null or locks_at > now())
     order by number limit 1`;
  return rows[0]?.number ?? null;
}

function assertSettings(s: LeagueSettings, firstOpen: number | null): void {
  const problem = checkSettings(s, firstOpen);
  if (problem) {
    throw new ApiError(
      problem === 'PLAYOFF_FORMAT_NEEDS_8'
        ? HttpStatus.BAD_REQUEST
        : HttpStatus.CONFLICT,
      problem,
      PROBLEM_MESSAGES[problem],
    );
  }
}

function assertSetup(league: League): void {
  if (league.status !== 'setup') {
    throw ApiError.conflict(
      'LEAGUE_NOT_IN_SETUP',
      'A configuração só muda antes do draft',
    );
  }
}

/** Tenta de novo se o código sorteado colidir com outro (raríssimo). */
async function createWithUniqueCode<T>(
  write: (code: string) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await write(generateInviteCode());
    } catch (err) {
      const collided =
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002';
      if (!collided || attempt >= 4) throw err;
    }
  }
}

function toTeamDto(
  t: Team & { owner: Profile | null },
  commissionerId: string,
  userId: string,
): TeamDto {
  return {
    id: t.id,
    name: t.name,
    ownerId: t.ownerId,
    ownerName: t.owner?.displayName ?? null,
    draftSlot: t.draftSlot,
    isMine: t.ownerId === userId,
    isCommissioner: t.ownerId !== null && t.ownerId === commissionerId,
    eliminated: t.eliminatedAt !== null,
  };
}

function toLeagueDto(l: LeagueWithTeams, userId: string): LeagueDto {
  return {
    id: l.id,
    name: l.name,
    seasonYear: l.season.year,
    status: l.status,
    commissionerId: l.commissionerId,
    isCommissioner: l.commissionerId === userId,
    inviteCode: l.inviteCode,
    settings: {
      size: l.size,
      startRound: l.startRound,
      endRound: leagueEndRound(l),
      leaguePhaseRounds: leaguePhaseRounds(l.size),
      playoffFormat: l.playoffFormat,
      pickSeconds: l.pickSeconds,
      rosterSize: l.rosterSize,
      benchSize: benchSize(l.rosterSize),
      draftRoundBreak: l.draftRoundBreak,
    },
    teams: l.teams.map((t) => toTeamDto(t, l.commissionerId, userId)),
    championTeamId: l.championTeamId,
    createdAt: l.createdAt.toISOString(),
  };
}
