import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiError } from '../common/api-error.js';
import { PrismaService, type Tx } from '../database/prisma.service.js';
import {
  formationFromEnum,
  POSITIONS,
  type Position,
} from '../draft/draft-rules.js';
import type { Prisma } from '../generated/prisma/client.js';
import type {
  MatchupDetailDto,
  MatchupDto,
  PlayoffsDto,
  StandingDto,
  SubDto,
  TeamRoundDto,
} from './competition.dto.js';
import { isLeagueMember, loadTeam } from './lineup.service.js';
import { playoffStages, playoffTeams } from './playoffs-rules.js';

const matchupInclude = {
  round: { select: { number: true } },
  homeTeam: { select: { id: true, name: true } },
  awayTeam: { select: { id: true, name: true } },
} satisfies Prisma.MatchupInclude;

type MatchupRow = Prisma.MatchupGetPayload<{ include: typeof matchupInclude }>;

const num = (d: Prisma.Decimal | null): number | null =>
  d === null ? null : Number(d);

/** Leituras da competição: tabela, confrontos, rodada do time e classificação. */
@Injectable()
export class CompetitionService {
  constructor(private readonly prisma: PrismaService) {}

  async schedule(user: AuthUser, leagueId: string): Promise<MatchupDto[]> {
    const db = this.prisma.db;
    await assertMember(db, leagueId, user.id);
    const rows = await db.matchup.findMany({
      where: { leagueId, stage: 'league' },
      include: matchupInclude,
    });
    return sortMatchups(rows).map(toMatchupDto);
  }

  /**
   * Confrontos de uma rodada. Sem round: a rodada em andamento da liga,
   * senão a próxima, senão a última que a liga jogou.
   */
  async matchups(
    user: AuthUser,
    leagueId: string,
    round?: number,
  ): Promise<MatchupDto[]> {
    const db = this.prisma.db;
    await assertMember(db, leagueId, user.id);
    const number = round ?? (await currentLeagueRound(db, leagueId));
    if (number === null) return [];
    const rows = await db.matchup.findMany({
      where: { leagueId, round: { number } },
      include: matchupInclude,
    });
    return sortMatchups(rows).map(toMatchupDto);
  }

  async matchup(user: AuthUser, matchupId: string): Promise<MatchupDetailDto> {
    const db = this.prisma.db;
    const m = await db.matchup.findUnique({
      where: { id: matchupId },
      include: matchupInclude,
    });
    if (!m || !(await isLeagueMember(db, m.leagueId, user.id))) {
      throw ApiError.notFound('Confronto não encontrado');
    }
    return {
      matchup: toMatchupDto(m),
      home: await readTeamRound(db, m.homeTeamId, m.roundId),
      away: m.awayTeamId
        ? await readTeamRound(db, m.awayTeamId, m.roundId)
        : null,
    };
  }

  async teamRound(
    user: AuthUser,
    teamId: string,
    number: number,
  ): Promise<TeamRoundDto> {
    const db = this.prisma.db;
    const { league } = await loadTeam(db, user, teamId);
    const round = await db.round.findUnique({
      where: { seasonId_number: { seasonId: league.seasonId, number } },
      select: { id: true },
    });
    const dto = round ? await readTeamRound(db, teamId, round.id) : null;
    if (!dto) {
      throw ApiError.notFound(
        'O time não tem escalação congelada nessa rodada',
      );
    }
    return dto;
  }

  /**
   * Chave do mata-mata: as fases com a rodada de cada uma e os confrontos
   * já gerados. Antes do fim da fase de liga, as fases vêm vazias.
   */
  async playoffs(user: AuthUser, leagueId: string): Promise<PlayoffsDto> {
    const db = this.prisma.db;
    await assertMember(db, leagueId, user.id);
    const league = await db.league.findUniqueOrThrow({
      where: { id: leagueId },
      select: { status: true, playoffFormat: true, championTeamId: true },
    });
    const [last] = await db.$queryRaw<{ number: number | null }[]>`
      select max(r.number)::int as number
        from public.matchups m join public.rounds r on r.id = m.round_id
       where m.league_id = ${leagueId}::uuid and m.stage = 'league'`;
    const rows = await db.matchup.findMany({
      where: { leagueId, stage: { not: 'league' } },
      include: matchupInclude,
    });
    const stages = playoffStages(league.playoffFormat);
    return {
      format: league.playoffFormat,
      teams: playoffTeams(league.playoffFormat),
      leagueStatus: league.status,
      championTeamId: league.championTeamId,
      stages: stages.map((stage, i) => ({
        stage,
        round: last?.number ? last.number + 1 + i : null,
        matchups: rows
          .filter((m) => m.stage === stage)
          .sort((a, b) => (a.bracketSlot ?? 0) - (b.bracketSlot ?? 0))
          .map(toMatchupDto),
      })),
    };
  }

  async standings(user: AuthUser, leagueId: string): Promise<StandingDto[]> {
    const db = this.prisma.db;
    await assertMember(db, leagueId, user.id);
    const rows = await db.standing.findMany({
      where: { leagueId },
      include: { team: { select: { name: true, ownerId: true } } },
    });
    // Antes do primeiro fechamento, position é nula: ordem do nome.
    rows.sort(
      (a, b) =>
        (a.position ?? 99) - (b.position ?? 99) ||
        a.team.name.localeCompare(b.team.name),
    );
    return rows.map((r, i) => ({
      position: r.position ?? i + 1,
      teamId: r.teamId,
      teamName: r.team.name,
      ownerId: r.team.ownerId,
      played: r.played,
      wins: r.wins,
      draws: r.draws,
      losses: r.losses,
      tablePoints: r.tablePoints,
      fantasyPoints: Number(r.fantasyPoints),
      h2hRank: r.h2hRank,
    }));
  }
}

async function assertMember(db: Tx, leagueId: string, userId: string) {
  if (!(await isLeagueMember(db, leagueId, userId))) {
    throw ApiError.notFound('Liga não encontrada');
  }
}

async function currentLeagueRound(
  db: Tx,
  leagueId: string,
): Promise<number | null> {
  const [row] = await db.$queryRaw<{ number: number | null }[]>`
    select coalesce(
      (select min(r.number) from public.matchups m join public.rounds r on r.id = m.round_id
        where m.league_id = ${leagueId}::uuid and r.status in ('locked', 'live')),
      (select min(r.number) from public.matchups m join public.rounds r on r.id = m.round_id
        where m.league_id = ${leagueId}::uuid and r.status = 'scheduled'),
      (select max(r.number) from public.matchups m join public.rounds r on r.id = m.round_id
        where m.league_id = ${leagueId}::uuid)
    )::int as number`;
  return row?.number ?? null;
}

const sortMatchups = (rows: MatchupRow[]) =>
  rows.sort(
    (a, b) =>
      a.round.number - b.round.number ||
      Number(a.awayTeamId === null) - Number(b.awayTeamId === null) ||
      a.homeTeam.name.localeCompare(b.homeTeam.name),
  );

function toMatchupDto(m: MatchupRow): MatchupDto {
  return {
    id: m.id,
    round: m.round.number,
    stage: m.stage,
    status: m.status,
    home: {
      teamId: m.homeTeam.id,
      teamName: m.homeTeam.name,
      points: num(m.homePoints),
      seed: m.homeSeed,
    },
    away: m.awayTeam
      ? {
          teamId: m.awayTeam.id,
          teamName: m.awayTeam.name,
          points: num(m.awayPoints),
          seed: m.awaySeed,
        }
      : null,
    bracketSlot: m.bracketSlot,
    winnerTeamId: m.winnerTeamId,
  };
}

const positionOrder = (p: string) => POSITIONS.indexOf(p as Position);

/** Escalação congelada com pontos; null se o time não tem cópia na rodada. */
async function readTeamRound(
  db: Tx,
  teamId: string,
  roundId: string,
): Promise<TeamRoundDto | null> {
  const lineup = await db.roundLineup.findMany({
    where: { teamId, roundId },
    include: {
      player: { include: { club: true } },
      round: { select: { number: true } },
      team: { select: { name: true } },
    },
  });
  if (lineup.length === 0) return null;
  const score = await db.teamRoundScore.findUnique({
    where: { teamId_roundId: { teamId, roundId } },
  });
  const points = await db.playerRoundPoints.findMany({
    where: {
      roundId,
      leagueId: lineup[0]!.leagueId,
      playerId: { in: lineup.map((l) => l.playerId) },
    },
  });
  const byPlayer = new Map(points.map((p) => [p.playerId, p]));
  const subs = (score?.subs ?? []) as unknown as SubDto[];
  const subbedOut = new Set(subs.map((s) => s.out));
  const first = lineup[0]!;
  return {
    teamId,
    teamName: first.team.name,
    round: first.round.number,
    formation: formationFromEnum(first.formation),
    points: Number(score?.points ?? 0),
    status: score?.status ?? 'partial',
    subs,
    players: lineup
      .sort(
        (a, b) =>
          Number(a.role === 'bench') - Number(b.role === 'bench') ||
          positionOrder(a.position) - positionOrder(b.position) ||
          a.player.name.localeCompare(b.player.name),
      )
      .map((l) => {
        const p = byPlayer.get(l.playerId);
        return {
          playerId: l.playerId,
          name: l.player.name,
          position: l.position,
          clubShortName: l.player.club?.shortName ?? null,
          clubBadgeUrl: l.player.club?.badgeUrl ?? null,
          status: l.player.status,
          role: l.role,
          points: Number(p?.points ?? 0),
          played: p?.played ?? false,
          counts:
            l.role === 'starter'
              ? !subbedOut.has(l.playerId)
              : l.subbedInFor !== null,
          subbedInFor: l.subbedInFor,
        };
      }),
  };
}
