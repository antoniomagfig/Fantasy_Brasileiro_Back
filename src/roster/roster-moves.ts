import { HttpStatus } from '@nestjs/common';
import { ApiError } from '../common/api-error.js';
import {
  type RosterMove,
  rosterMoveProblem,
} from '../competition/playoffs-rules.js';
import type { Tx } from '../database/prisma.service.js';
import { formationFromEnum, type Position } from '../draft/draft-rules.js';
import type { League, Team } from '../generated/prisma/client.js';
import {
  describeWindowClosed,
  freeAgencyWindow,
  type LineupEntry,
  type MarketMode,
  repairLineup,
  type WindowState,
} from './roster-rules.js';

export const teamTopic = (teamId: string) => `team:${teamId}`;

export type RosterEvent =
  | 'player_added'
  | 'player_dropped'
  | 'trade_proposed'
  | 'trade_accepted'
  | 'trade_rejected'
  | 'trade_cancelled'
  | 'market_changed';

/**
 * Publica no Realtime dentro da transação (só sai se ela confirmar).
 * Contratação, dispensa e troca aceita vão no league:{liga}, para a lista
 * de free agents e os elencos atualizarem na hora; propostas vão no
 * team:{time} de quem precisa responder ou saber da resposta.
 */
export async function sendRosterEvent(
  tx: Tx,
  topic: string,
  event: RosterEvent,
  payload: Record<string, unknown>,
): Promise<void> {
  await tx.$executeRaw`
    select realtime.send(${JSON.stringify(payload)}::jsonb, ${event}::text,
                         ${topic}::text, true)`;
}

/**
 * Trava os times (sempre em ordem de id, para duas operações cruzadas
 * nunca darem deadlock) e devolve cada um com a liga.
 */
export async function lockTeams(
  tx: Tx,
  teamIds: readonly string[],
): Promise<Map<string, Team & { league: League }>> {
  const ids = [...new Set(teamIds)].sort();
  await tx.$queryRaw`
    select id from public.teams where id = any(${ids}::uuid[])
     order by id for update`;
  const teams = await tx.team.findMany({
    where: { id: { in: ids } },
    include: { league: true },
  });
  return new Map(teams.map((t) => [t.id, t]));
}

/** Erro da regra de fase (mata-mata, eliminado, liga parada). */
export function assertMoveAllowed(
  league: League,
  team: Team,
  move: RosterMove,
): void {
  const problem = rosterMoveProblem(
    league.status,
    team.eliminatedAt !== null,
    move,
  );
  switch (problem) {
    case null:
      return;
    case 'LEAGUE_NOT_ACTIVE':
      throw ApiError.conflict(
        'LEAGUE_NOT_ACTIVE',
        'A liga não está em andamento',
      );
    case 'TEAM_ELIMINATED':
      throw ApiError.conflict('TEAM_FROZEN', 'Time eliminado está congelado');
    case 'TRADES_CLOSED':
      throw ApiError.conflict(
        'TRADES_CLOSED',
        'Trocas só na fase de liga; no mata-mata, só free agency',
      );
  }
}

export interface RoundWindow extends WindowState {
  /** Próxima rodada a travar: é a rodada da janela nas transações. */
  nextRoundId: string | null;
  now: Date;
  mode: MarketMode;
}

/**
 * Estado da janela pelo relógio do banco e pelo modo global do mercado. Com `lock`, a próxima rodada fica
 * travada para leitura (for share) até o fim da transação: o job da trava
 * pega for update na mesma linha, então uma contratação em andamento
 * termina antes da trava e uma que chega depois encontra a rodada travada.
 */
export async function roundWindow(
  db: Tx,
  seasonId: string,
  lock = false,
): Promise<RoundWindow> {
  // Modo global do mercado (admin). Com lock, for share: o admin muda o
  // modo com for update na mesma linha, então uma contratação em andamento
  // termina antes da mudança e uma que chega depois já vê o modo novo.
  const modeRows = lock
    ? await db.$queryRaw<{ mode: MarketMode }[]>`
        select mode::text as mode from public.market_settings
         where id for share`
    : await db.$queryRaw<{ mode: MarketMode }[]>`
        select mode::text as mode from public.market_settings where id`;
  const mode: MarketMode = modeRows[0]?.mode ?? 'auto';
  const next = lock
    ? await db.$queryRaw<{ id: string; locks_at: Date | null }[]>`
        select id, locks_at from public.rounds
         where season_id = ${seasonId}::uuid and status = 'scheduled'
         order by number limit 1 for share`
    : await db.$queryRaw<{ id: string; locks_at: Date | null }[]>`
        select id, locks_at from public.rounds
         where season_id = ${seasonId}::uuid and status = 'scheduled'
         order by number limit 1`;
  const [row] = await db.$queryRaw<
    { in_progress: number; last_opens_at: Date | null; now: Date }[]
  >`
    select
      (select count(*)::int from public.rounds
        where season_id = ${seasonId}::uuid and status in ('locked', 'live'))
        as in_progress,
      (select fa_opens_at from public.rounds
        where season_id = ${seasonId}::uuid and status in ('closed', 'settled')
        order by number desc limit 1) as last_opens_at,
      now() as now`;
  const state = freeAgencyWindow({
    now: row!.now,
    roundsInProgress: row!.in_progress,
    next: next[0] ? { locksAt: next[0].locks_at } : null,
    lastOpensAt: row!.last_opens_at,
    mode,
  });
  return {
    ...state,
    nextRoundId: next[0]?.id ?? null,
    now: row!.now,
    mode,
  };
}

export function windowClosedError(window: WindowState): ApiError {
  const base = describeWindowClosed(window.reason ?? 'NO_OPEN_ROUND');
  const when = window.opensAt
    ? ` (abre em ${window.opensAt.toISOString()})`
    : '';
  return new ApiError(HttpStatus.CONFLICT, 'WINDOW_CLOSED', `${base}${when}`, [
    {
      reason: window.reason,
      opensAt: window.opensAt?.toISOString() ?? null,
      closesAt: window.closesAt?.toISOString() ?? null,
    },
  ]);
}

/**
 * Regrava a escalação depois de uma mudança no elenco (ver repairLineup) e
 * sobe lineup_version, para um PUT antigo de outro aparelho dar conflito em
 * vez de desfazer o ajuste. O time já deve estar travado.
 */
export async function rewriteLineup(
  tx: Tx,
  team: Team,
  incoming: readonly string[],
): Promise<number> {
  const [roster, current] = await Promise.all([
    tx.rosterSlot.findMany({
      where: { teamId: team.id },
      include: { player: { select: { position: true } } },
      orderBy: { slotNo: 'asc' },
    }),
    tx.lineupSlot.findMany({ where: { teamId: team.id } }),
  ]);
  // Ordem estável do banco: a do elenco.
  const slotOf = new Map(roster.map((r) => [r.playerId, r.slotNo]));
  const ordered: LineupEntry[] = current
    .filter((e) => slotOf.has(e.playerId))
    .sort((a, b) => slotOf.get(a.playerId)! - slotOf.get(b.playerId)!)
    .map((e) => ({ playerId: e.playerId, role: e.role }));
  const lineup = repairLineup(
    formationFromEnum(team.formation),
    roster.map((r) => ({
      playerId: r.playerId,
      position: r.player.position as Position,
    })),
    ordered,
    incoming,
  );
  await tx.lineupSlot.deleteMany({ where: { teamId: team.id } });
  await tx.lineupSlot.createMany({
    data: [
      ...lineup.starters.map((playerId) => ({
        leagueId: team.leagueId,
        teamId: team.id,
        playerId,
        role: 'starter' as const,
      })),
      ...lineup.bench.map((playerId) => ({
        leagueId: team.leagueId,
        teamId: team.id,
        playerId,
        role: 'bench' as const,
      })),
    ],
  });
  const saved = await tx.team.update({
    where: { id: team.id },
    data: { lineupVersion: { increment: 1 } },
    select: { lineupVersion: true },
  });
  return saved.lineupVersion;
}

export interface PlayerRef {
  playerId: string;
  name: string;
  position: string;
  clubShortName: string | null;
}

export async function playerRefs(
  db: Tx,
  ids: readonly string[],
): Promise<Map<string, PlayerRef>> {
  const players = await db.player.findMany({
    where: { id: { in: [...ids] } },
    include: { club: { select: { shortName: true } } },
  });
  return new Map(
    players.map((p) => [
      p.id,
      {
        playerId: p.id,
        name: p.name,
        position: p.position,
        clubShortName: p.club?.shortName ?? null,
      },
    ]),
  );
}
