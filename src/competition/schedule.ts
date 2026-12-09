import { Logger } from '@nestjs/common';
import type { Tx } from '../database/prisma.service.js';
import {
  latestStartRound,
  leaguePhaseRounds,
  type PlayoffFormat,
} from '../leagues/league-rules.js';
import { roundRobin } from './competition-rules.js';

const logger = new Logger('Schedule');

/**
 * Gera a fase de liga no fim do draft, dentro da mesma transação: um
 * confronto por par de times (só ida, método do círculo), folga rotativa
 * com N ímpar e a classificação zerada.
 *
 * A fase começa em start_round. Se o draft terminou depois que essa rodada
 * travou, ela anda para a primeira rodada ainda aberta, sem passar da
 * última que deixa a liga caber nas 38 (start_round é atualizado).
 */
export async function createLeagueSchedule(
  tx: Tx,
  league: {
    id: string;
    seasonId: string;
    startRound: number;
    playoffFormat: PlayoffFormat;
  },
  teamIds: readonly string[],
): Promise<void> {
  const [open] = await tx.$queryRaw<{ number: number | null }[]>`
    select min(number)::int as number from public.rounds
     where season_id = ${league.seasonId}::uuid and status = 'scheduled'
       and (locks_at is null or locks_at > now())`;
  const latest = latestStartRound(teamIds.length, league.playoffFormat);
  let start = league.startRound;
  if (open?.number && open.number > start) {
    start = Math.min(open.number, latest);
    if (open.number > latest) {
      logger.warn(
        `Liga ${league.id}: o draft acabou tarde e a fase de liga começa em rodada já travada (${start})`,
      );
    }
    await tx.league.update({
      where: { id: league.id },
      data: { startRound: start },
    });
  }

  const phase = leaguePhaseRounds(teamIds.length);
  const rounds = await tx.round.findMany({
    where: {
      seasonId: league.seasonId,
      number: { gte: start, lt: start + phase },
    },
    select: { id: true, number: true },
  });
  const roundId = new Map(rounds.map((r) => [r.number, r.id]));
  const pairings = roundRobin(teamIds);
  await tx.matchup.createMany({
    data: pairings.map((p) => {
      const id = roundId.get(start + p.round);
      if (!id) throw new Error(`Rodada ${start + p.round} não existe`);
      return {
        leagueId: league.id,
        roundId: id,
        stage: 'league' as const,
        homeTeamId: p.home,
        awayTeamId: p.away,
      };
    }),
  });
  await tx.standing.createMany({
    data: teamIds.map((teamId) => ({ leagueId: league.id, teamId })),
    skipDuplicates: true,
  });
}
