import { Injectable, Logger } from '@nestjs/common';
import { ApiError } from '../common/api-error.js';
import { PrismaService, type Tx } from '../database/prisma.service.js';
import type { Position } from '../draft/draft-rules.js';
import type { Round } from '../generated/prisma/client.js';
import {
  computeStandings,
  matchupWinner,
  nextFaOpening,
  round2,
  type ScoredPlayer,
  SETTLE_AFTER_MS,
  teamScore,
} from './competition-rules.js';
import type {
  RoundProcessResultDto,
  RoundsTickResultDto,
} from './competition.dto.js';
import { sendCompetitionEvent } from './competition.events.js';
import { playoffWinner } from './playoffs-rules.js';
import { freezeLineups, syncPlayoffs } from './playoffs.js';

/** Advisory lock do ciclo das rodadas (o da sincronização é outro). */
export const ROUNDS_LOCK_KEY = 7_201_002;
/** Rodadas por volta, para uma volta nunca prender o processo. */
const MAX_PER_TICK = 50;

interface LineupRow {
  team_id: string;
  player_id: string;
  role: 'starter' | 'bench';
  position: Position;
  points: string;
  played: boolean;
}

/**
 * Ciclo de vida da rodada e pontuação:
 *
 * - Trava (locks_at, início do primeiro jogo não adiado): a rodada vira
 *   locked, a escalação de cada time com confronto na rodada é copiada para
 *   round_lineups, os confrontos ficam live e as propostas de troca
 *   pendentes da liga expiram.
 * - Pontuação: a cada importação de scouts, recalcula os pontos dos
 *   escalados com a tabela de cada liga, o total parcial dos times e o
 *   placar dos confrontos. Jogo adiado não pontua.
 * - Fechamento (todos os jogos não adiados terminaram): substituição
 *   automática, confrontos finais, classificação, fa_opens_at e settles_at.
 *   No mata-mata, empate é decidido pela melhor campanha; o fim de cada
 *   fase gera a seguinte (ver playoffs.ts).
 * - Correções: até settles_at (fechamento + 48 h), cada importação
 *   recalcula a rodada inteira e a classificação. Depois, settled: nada
 *   recalcula.
 *
 * Cada rodada é processada numa transação que começa travando a linha da
 * rodada (for update), então trava, importação e fechamento ficam em fila.
 */
@Injectable()
export class RoundsService {
  private readonly logger = new Logger(RoundsService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Uma volta do ciclo: trava, fecha e consolida o que venceu. */
  async tick(): Promise<RoundsTickResultDto> {
    const locked: number[] = [];
    const closed: number[] = [];
    for (let i = 0; i < MAX_PER_TICK; i++) {
      const n = await this.lockNextDue();
      if (n === null) break;
      locked.push(n);
    }
    for (const r of await this.closable()) {
      const res = await this.processRoundById(r.id);
      if (res.closed) closed.push(res.round);
    }
    const settled = await this.prisma.db.$queryRaw<{ number: number }[]>`
      update public.rounds set status = 'settled'
       where status = 'closed' and settles_at <= now()
      returning number`;
    return { locked, closed, settled: settled.map((r) => r.number) };
  }

  /** Recalcula uma rodada da temporada atual (depois de importar scouts). */
  async processRound(number: number): Promise<RoundProcessResultDto> {
    const round = await this.prisma.db.round.findFirst({
      where: { number, season: { isCurrent: true } },
      select: { id: true },
    });
    if (!round) throw ApiError.notFound(`Rodada ${number} não encontrada`);
    return this.processRoundById(round.id);
  }

  // -------------------------------------------------------------------------
  // Trava
  // -------------------------------------------------------------------------

  private lockNextDue(): Promise<number | null> {
    return this.prisma.transaction(async (tx) => {
      const [round] = await tx.$queryRaw<{ id: string; number: number }[]>`
        select id, number from public.rounds
         where status = 'scheduled' and locks_at <= now()
         order by locks_at, number
         limit 1
         for update skip locked`;
      if (!round) return null;
      await this.lockRound(tx, round.id, round.number);
      return round.number;
    }, 60_000);
  }

  /** Trava a rodada (a linha já deve estar travada pela transação). */
  async lockRound(tx: Tx, roundId: string, number: number): Promise<void> {
    await tx.round.update({
      where: { id: roundId },
      data: { status: 'locked' },
    });
    const matchups = await tx.matchup.findMany({
      where: { roundId },
      select: { leagueId: true, homeTeamId: true, awayTeamId: true },
    });
    if (matchups.length === 0) return;
    const teamIds = matchups.flatMap((m) =>
      m.awayTeamId ? [m.homeTeamId, m.awayTeamId] : [m.homeTeamId],
    );
    const leagueIds = [...new Set(matchups.map((m) => m.leagueId))];

    await freezeLineups(tx, roundId, teamIds);
    await tx.teamRoundScore.createMany({
      data: matchups.flatMap((m) =>
        (m.awayTeamId ? [m.homeTeamId, m.awayTeamId] : [m.homeTeamId]).map(
          (teamId) => ({ leagueId: m.leagueId, roundId, teamId }),
        ),
      ),
      skipDuplicates: true,
    });
    await tx.matchup.updateMany({
      where: { roundId, status: 'scheduled' },
      data: { status: 'live' },
    });
    // Propostas pendentes expiram na trava (S do modelo).
    await tx.$executeRaw`
      update public.trades set status = 'expired', responded_at = now()
       where status = 'pending' and league_id = any(${leagueIds}::uuid[])`;
    for (const leagueId of leagueIds) {
      await sendCompetitionEvent(tx, leagueId, 'round_locked', {
        round: number,
        status: 'locked',
      });
    }
    this.logger.log(`Rodada ${number} travada (${leagueIds.length} ligas)`);
  }

  // -------------------------------------------------------------------------
  // Pontuação e fechamento
  // -------------------------------------------------------------------------

  /** Rodadas em andamento cujos jogos não adiados já terminaram. */
  private closable() {
    return this.prisma.db.$queryRaw<{ id: string }[]>`
      select r.id from public.rounds r
       where r.status in ('locked', 'live')
         and exists (select 1 from public.matches m
                      where m.round_id = r.id and m.status <> 'postponed')
         and not exists (select 1 from public.matches m
                          where m.round_id = r.id
                            and m.status in ('scheduled', 'live'))
       order by r.number`;
  }

  async processRoundById(roundId: string): Promise<RoundProcessResultDto> {
    return this.prisma.transaction(async (tx) => {
      const [round] = await tx.$queryRaw<Round[]>`
        select id, number, status::text as status from public.rounds
         where id = ${roundId}::uuid for update`;
      if (!round) throw ApiError.notFound('Rodada não encontrada');
      const base = { round: round.number, status: round.status };
      if (round.status === 'scheduled' || round.status === 'settled') {
        return { ...base, leagues: 0, closed: false };
      }

      let closing = false;
      if (round.status === 'locked' || round.status === 'live') {
        const [row] = await tx.$queryRaw<{ done: boolean }[]>`
          select exists (select 1 from public.matches
                          where round_id = ${roundId}::uuid and status <> 'postponed')
             and not exists (select 1 from public.matches
                              where round_id = ${roundId}::uuid
                                and status in ('scheduled', 'live')) as done`;
        closing = row?.done ?? false;
      }
      if (closing) {
        const [{ now }] = (await tx.$queryRaw<{ now: Date }[]>`
          select now() as now`) as [{ now: Date }];
        await tx.round.update({
          where: { id: roundId },
          data: {
            status: 'closed',
            closedAt: now,
            settlesAt: new Date(now.getTime() + SETTLE_AFTER_MS),
            faOpensAt: nextFaOpening(now),
          },
        });
      }
      const final = closing || round.status === 'closed';

      const leagues = await tx.matchup.findMany({
        where: { roundId },
        distinct: ['leagueId'],
        select: { leagueId: true },
      });
      for (const { leagueId } of leagues) {
        await this.scoreLeague(tx, leagueId, roundId, round.number, final);
        if (closing) {
          await sendCompetitionEvent(tx, leagueId, 'round_closed', {
            round: round.number,
            status: 'closed',
          });
        }
      }
      if (closing) this.logger.log(`Rodada ${round.number} fechada`);
      return {
        round: round.number,
        status: closing ? 'closed' : round.status,
        leagues: leagues.length,
        closed: closing,
      };
    }, 120_000);
  }

  /** Pontos dos escalados, total dos times, confrontos e classificação. */
  private async scoreLeague(
    tx: Tx,
    leagueId: string,
    roundId: string,
    roundNumber: number,
    final: boolean,
  ): Promise<void> {
    // Soma quantidade × valor da liga (ou o padrão) nos jogos não adiados,
    // só nos scouts que valem para a posição congelada do jogador.
    const rows = await tx.$queryRaw<LineupRow[]>`
      with lp as (
        select team_id, player_id, role::text as role, position
          from public.round_lineups
         where league_id = ${leagueId}::uuid and round_id = ${roundId}::uuid
      ), m as (
        select id from public.matches
         where round_id = ${roundId}::uuid and status <> 'postponed'
      ), pts as (
        select s.player_id,
               sum(s.qty * coalesce(ls.points, st.default_points))
                 filter (where lp.position = any(st.positions)) as points
          from public.player_match_scouts s
          join m on m.id = s.match_id
          join lp on lp.player_id = s.player_id
          join public.scout_types st on st.code = s.scout_code
          left join public.league_scoring ls
                 on ls.league_id = ${leagueId}::uuid and ls.scout_code = s.scout_code
         group by s.player_id
      ), pl as (
        select a.player_id, bool_or(a.played) as played
          from public.player_match_appearances a
          join m on m.id = a.match_id
          join lp on lp.player_id = a.player_id
         group by a.player_id
      )
      select lp.team_id, lp.player_id, lp.role, lp.position::text as position,
             coalesce(pts.points, 0)::text as points,
             coalesce(pl.played, false) as played
        from lp
        left join pts on pts.player_id = lp.player_id
        left join pl on pl.player_id = lp.player_id`;

    if (rows.length > 0) {
      await tx.$executeRaw`
        insert into public.player_round_points
          (league_id, round_id, player_id, points, played, updated_at)
        select ${leagueId}::uuid, ${roundId}::uuid, v.player_id, v.points, v.played, now()
          from unnest(
            ${rows.map((r) => r.player_id)}::uuid[],
            ${rows.map((r) => round2(Number(r.points)))}::numeric[],
            ${rows.map((r) => r.played)}::boolean[]
          ) as v(player_id, points, played)
        on conflict (league_id, round_id, player_id) do update
          set points = excluded.points, played = excluded.played`;
    }

    const byTeam = new Map<
      string,
      { starters: ScoredPlayer[]; bench: ScoredPlayer[] }
    >();
    for (const r of rows) {
      const t = byTeam.get(r.team_id) ?? { starters: [], bench: [] };
      const p: ScoredPlayer = {
        playerId: r.player_id,
        position: r.position,
        points: round2(Number(r.points)),
        played: r.played,
      };
      (r.role === 'starter' ? t.starters : t.bench).push(p);
      byTeam.set(r.team_id, t);
    }

    const matchups = await tx.matchup.findMany({
      where: { leagueId, roundId },
    });
    const teamPoints = new Map<string, number>();
    await tx.roundLineup.updateMany({
      where: { leagueId, roundId, subbedInFor: { not: null } },
      data: { subbedInFor: null },
    });
    const teamIds = matchups.flatMap((m) =>
      m.awayTeamId ? [m.homeTeamId, m.awayTeamId] : [m.homeTeamId],
    );
    for (const teamId of teamIds) {
      const lineup = byTeam.get(teamId) ?? { starters: [], bench: [] };
      const score = teamScore(lineup.starters, lineup.bench, final);
      teamPoints.set(teamId, score.points);
      for (const sub of score.subs) {
        await tx.roundLineup.update({
          where: {
            roundId_teamId_playerId: { roundId, teamId, playerId: sub.in },
          },
          data: { subbedInFor: sub.out },
        });
      }
      await tx.teamRoundScore.upsert({
        where: { teamId_roundId: { teamId, roundId } },
        create: {
          leagueId,
          roundId,
          teamId,
          points: score.points,
          status: final ? 'final' : 'partial',
          subs: score.subs as unknown as object,
        },
        update: {
          points: score.points,
          status: final ? 'final' : 'partial',
          subs: score.subs as unknown as object,
        },
      });
    }

    const summary = [];
    for (const m of matchups) {
      const home = {
        teamId: m.homeTeamId,
        points: teamPoints.get(m.homeTeamId)!,
      };
      const away = m.awayTeamId
        ? { teamId: m.awayTeamId, points: teamPoints.get(m.awayTeamId)! }
        : null;
      const winner = !final
        ? null
        : m.stage === 'league' || !away
          ? matchupWinner(home, away)
          : playoffWinner(
              { ...home, seed: m.homeSeed ?? 0 },
              { ...away, seed: m.awaySeed ?? 0 },
            );
      await tx.matchup.update({
        where: { id: m.id },
        data: {
          homePoints: home.points,
          awayPoints: away?.points ?? null,
          winnerTeamId: winner,
          status: final ? 'final' : 'live',
        },
      });
      summary.push({
        id: m.id,
        homeTeamId: home.teamId,
        homePoints: home.points,
        awayTeamId: away?.teamId ?? null,
        awayPoints: away?.points ?? null,
        winnerTeamId: winner,
      });
    }

    if (final) {
      await recomputeStandings(tx, leagueId);
      await syncPlayoffs(tx, leagueId);
    }
    await sendCompetitionEvent(tx, leagueId, 'scores_updated', {
      round: roundNumber,
      status: final ? 'final' : 'partial',
      matchups: summary,
    });
  }
}

/** Classificação da liga a partir de todos os confrontos finais da fase de liga. */
export async function recomputeStandings(
  tx: Tx,
  leagueId: string,
): Promise<void> {
  const league = await tx.league.findUniqueOrThrow({
    where: { id: leagueId },
    select: { tiebreakSeed: true, teams: { select: { id: true } } },
  });
  const matchups = await tx.matchup.findMany({
    where: { leagueId, stage: 'league', status: 'final' },
  });
  const rows = computeStandings(
    league.teams.map((t) => t.id),
    matchups.map((m) => ({
      home: m.homeTeamId,
      away: m.awayTeamId,
      homePoints: Number(m.homePoints ?? 0),
      awayPoints: m.awayPoints === null ? null : Number(m.awayPoints),
      winner: m.winnerTeamId,
    })),
    league.tiebreakSeed,
  );
  for (const r of rows) {
    const data = {
      played: r.played,
      wins: r.wins,
      draws: r.draws,
      losses: r.losses,
      tablePoints: r.tablePoints,
      fantasyPoints: r.fantasyPoints,
      h2hRank: r.h2hRank,
      position: r.position,
    };
    await tx.standing.upsert({
      where: { teamId: r.teamId },
      create: { leagueId, teamId: r.teamId, ...data },
      update: data,
    });
  }
}
