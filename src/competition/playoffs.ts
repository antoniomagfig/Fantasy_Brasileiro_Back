import { Logger } from '@nestjs/common';
import type { Tx } from '../database/prisma.service.js';
import type { Matchup } from '../generated/prisma/client.js';
import {
  type BracketMatch,
  firstStage,
  nextStage,
  type PlayoffStage,
  playoffStages,
  playoffTeams,
} from './playoffs-rules.js';
import { sendCompetitionEvent } from './competition.events.js';

const logger = new Logger('Playoffs');

/**
 * Projeta o mata-mata a partir do estado atual da liga, dentro da
 * transação que fechou (ou corrigiu) uma rodada. É idempotente: pode rodar
 * em toda pontuação final.
 *
 * - Fim da fase de liga (todos os confrontos de liga finais): a liga vira
 *   playoffs, os de fora do top 4 (ou 8) ficam eliminados, as propostas de
 *   troca pendentes expiram e a primeira fase é criada na rodada seguinte
 *   à última da fase de liga.
 * - Fase do mata-mata final: perdedores eliminados e a fase seguinte
 *   criada na rodada seguinte. Final decidida: campeão e liga finished.
 * - Correção de scout (até 48 h depois do fechamento) que muda a
 *   classificação ou um vencedor: a fase seguinte é refeita se a rodada
 *   dela ainda não travou. Se já travou, o chaveamento fica como está.
 *
 * Cada fase ocupa uma rodada do Brasileirão: as rodadas logo depois da
 * última da fase de liga.
 */
export async function syncPlayoffs(tx: Tx, leagueId: string): Promise<void> {
  const league = await tx.league.findUniqueOrThrow({
    where: { id: leagueId },
    select: {
      status: true,
      seasonId: true,
      playoffFormat: true,
      championTeamId: true,
    },
  });
  if (!['regular', 'playoffs', 'finished'].includes(league.status)) return;

  const all = await tx.matchup.findMany({
    where: { leagueId },
    include: { round: { select: { number: true } } },
  });
  const leaguePhase = all.filter((m) => m.stage === 'league');
  if (leaguePhase.length === 0) return;
  if (leaguePhase.some((m) => m.status !== 'final')) return;
  const lastLeagueRound = Math.max(...leaguePhase.map((m) => m.round.number));

  const standings = await tx.standing.findMany({
    where: { leagueId },
    orderBy: { position: 'asc' },
    select: { teamId: true, position: true },
  });
  const ranking = standings
    .filter((s) => s.position !== null)
    .map((s) => s.teamId);
  const format = league.playoffFormat;
  const stages = playoffStages(format);
  const rounds = await tx.round.findMany({
    where: {
      seasonId: league.seasonId,
      number: { gt: lastLeagueRound, lte: lastLeagueRound + stages.length },
    },
    select: { id: true, number: true, status: true },
    orderBy: { number: 'asc' },
  });
  if (rounds.length < stages.length) {
    logger.error(
      `Liga ${leagueId}: faltam rodadas na temporada para o mata-mata`,
    );
    return;
  }

  const alive = new Set(ranking.slice(0, playoffTeams(format)));
  let expected: BracketMatch[] | null = firstStage(format, ranking);
  let champion: string | null = null;
  let changed = false;

  for (const [i, stage] of stages.entries()) {
    const round = rounds[i]!;
    const existing = all.filter((m) => m.stage === stage);
    if (!expected) {
      // Fase anterior ainda não acabou: nada desta fase pode existir.
      if (existing.length > 0 && round.status === 'scheduled') {
        await tx.matchup.deleteMany({ where: { leagueId, stage } });
        changed = true;
      }
      continue;
    }
    const current = await applyStage(tx, leagueId, round, existing, expected);
    changed ||= current.changed;
    const games = current.matchups;
    if (games.some((m) => m.status !== 'final' || !m.winnerTeamId)) {
      expected = null;
      continue;
    }
    for (const m of games) {
      const loser =
        m.winnerTeamId === m.homeTeamId ? m.awayTeamId : m.homeTeamId;
      if (loser) alive.delete(loser);
    }
    if (stage === 'final') {
      champion = games[0]!.winnerTeamId;
      expected = null;
    } else {
      expected = nextStage(
        stage,
        games.map((m) => {
          const home = m.winnerTeamId === m.homeTeamId;
          return {
            slot: m.bracketSlot!,
            teamId: m.winnerTeamId!,
            seed: (home ? m.homeSeed : m.awaySeed)!,
          };
        }),
      );
    }
  }

  // Eliminados: fora do mata-mata ou perdedores. Uma correção pode devolver
  // um time ao mata-mata.
  const [{ now }] = (await tx.$queryRaw<{ now: Date }[]>`
    select now() as now`) as [{ now: Date }];
  const eliminated = await tx.team.updateMany({
    where: { leagueId, eliminatedAt: null, id: { notIn: [...alive] } },
    data: { eliminatedAt: now },
  });
  const revived = await tx.team.updateMany({
    where: { leagueId, eliminatedAt: { not: null }, id: { in: [...alive] } },
    data: { eliminatedAt: null },
  });
  changed ||= eliminated.count > 0 || revived.count > 0;

  const status = champion ? 'finished' : 'playoffs';
  if (league.status === 'regular') {
    // Trocas acabam com a fase de liga.
    await tx.$executeRaw`
      update public.trades set status = 'expired', responded_at = now()
       where status = 'pending' and league_id = ${leagueId}::uuid`;
  }
  if (league.status !== status || league.championTeamId !== champion) {
    await tx.league.update({
      where: { id: leagueId },
      data: {
        status,
        championTeamId: champion,
        finishedAt: champion ? now : null,
      },
    });
    changed = true;
    if (champion) {
      await sendCompetitionEvent(tx, leagueId, 'league_finished', {
        championTeamId: champion,
      });
      logger.log(`Liga ${leagueId} terminou`);
    }
  }
  if (changed) {
    await sendCompetitionEvent(tx, leagueId, 'playoffs_updated', {
      status,
      championTeamId: champion,
    });
  }
}

const sameMatch = (m: Matchup, e: BracketMatch) =>
  m.bracketSlot === e.slot &&
  m.homeTeamId === e.home.teamId &&
  m.awayTeamId === e.away.teamId &&
  m.homeSeed === e.home.seed &&
  m.awaySeed === e.away.seed;

/**
 * Deixa a fase como o chaveamento manda. Rodada ainda não travada: apaga e
 * recria o que mudou. Rodada já travada com confrontos: o que está lá vale
 * (já tem escalação congelada e placar). Rodada já travada sem confrontos
 * (a fase anterior fechou atrasada): cria e congela as escalações agora.
 */
async function applyStage(
  tx: Tx,
  leagueId: string,
  round: { id: string; number: number; status: string },
  existing: Matchup[],
  expected: BracketMatch[],
): Promise<{ matchups: Matchup[]; changed: boolean }> {
  const matches =
    existing.length === expected.length &&
    expected.every((e) => existing.some((m) => sameMatch(m, e)));
  if (matches) return { matchups: existing, changed: false };

  const stage: PlayoffStage = expected[0]!.stage;
  if (existing.length > 0 && round.status !== 'scheduled') {
    logger.warn(
      `Liga ${leagueId}: ${stage} já em andamento na rodada ${round.number}; correção não muda a chave`,
    );
    return { matchups: existing, changed: false };
  }
  if (existing.length > 0) {
    await tx.matchup.deleteMany({ where: { leagueId, stage } });
  }
  const late = round.status !== 'scheduled';
  if (late) {
    logger.warn(
      `Liga ${leagueId}: ${stage} criada com a rodada ${round.number} já travada`,
    );
  }
  await tx.matchup.createMany({
    data: expected.map((e) => ({
      leagueId,
      roundId: round.id,
      stage,
      homeTeamId: e.home.teamId,
      awayTeamId: e.away.teamId,
      homeSeed: e.home.seed,
      awaySeed: e.away.seed,
      bracketSlot: e.slot,
      status: late ? ('live' as const) : ('scheduled' as const),
    })),
  });
  if (late) {
    const teamIds = expected.flatMap((e) => [e.home.teamId, e.away.teamId]);
    await freezeLineups(tx, round.id, teamIds);
    await tx.teamRoundScore.createMany({
      data: teamIds.map((teamId) => ({ leagueId, roundId: round.id, teamId })),
      skipDuplicates: true,
    });
  }
  const matchups = await tx.matchup.findMany({
    where: { leagueId, stage },
  });
  return { matchups, changed: true };
}

/**
 * Cópia congelada da escalação dos times (vivos) na rodada: posição e
 * formação daquele momento. Usada na trava e no mata-mata atrasado.
 */
export async function freezeLineups(
  tx: Tx,
  roundId: string,
  teamIds: readonly string[],
): Promise<void> {
  await tx.$executeRaw`
    insert into public.round_lineups
      (league_id, round_id, team_id, player_id, role, position, formation)
    select ls.league_id, ${roundId}::uuid, ls.team_id, ls.player_id, ls.role,
           p.position, t.formation
      from public.lineup_slots ls
      join public.teams t on t.id = ls.team_id
      join public.players p on p.id = ls.player_id
     where ls.team_id = any(${teamIds}::uuid[])
       and t.eliminated_at is null
    on conflict (round_id, team_id, player_id) do nothing`;
}
