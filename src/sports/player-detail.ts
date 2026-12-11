import { ApiError } from '../common/api-error.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import type { PlayerDetailDto, PlayerRoundDto } from './sports.dto.js';

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Ficha do jogador na temporada: jogo a jogo, com os scouts e os pontos pela
 * tabela da liga (ou a padrão). Mesma conta da pontuação das rodadas: só
 * valem os scouts da posição do jogador e jogo adiado não pontua.
 *
 * Só entram rodadas que já começaram para o jogo (status diferente de
 * scheduled). No modo replay os scouts da temporada inteira já estão no
 * banco, mas as rodadas à frente da avançada continuam scheduled: sem esse
 * filtro a ficha mostraria pontos de rodadas que ainda "não aconteceram".
 */
export async function playerDetail(
  db: PrismaClient,
  userId: string,
  playerId: string,
  leagueId: string | undefined,
): Promise<PlayerDetailDto> {
  if (leagueId) {
    const member = await db.league.count({
      where: {
        id: leagueId,
        OR: [
          { commissionerId: userId },
          { teams: { some: { ownerId: userId } } },
        ],
      },
    });
    if (member === 0) throw ApiError.notFound('Liga não encontrada');
  }
  const player = await db.player.findUnique({
    where: { id: playerId },
    include: { club: { select: { shortName: true, badgeUrl: true } } },
  });
  if (!player) throw ApiError.notFound('Jogador não encontrado');

  const [scoutTypes, leagueValues, slot, matches] = await Promise.all([
    db.scoutType.findMany({ orderBy: { sortOrder: 'asc' } }),
    leagueId
      ? db.leagueScoring.findMany({ where: { leagueId } })
      : Promise.resolve([]),
    leagueId
      ? db.rosterSlot.findFirst({
          where: { leagueId, playerId },
          include: {
            team: { select: { id: true, name: true, ownerId: true } },
          },
        })
      : Promise.resolve(null),
    db.match.findMany({
      where: {
        seasonId: player.seasonId,
        round: { status: { not: 'scheduled' } },
        OR: [
          ...(player.clubId
            ? [{ homeClubId: player.clubId }, { awayClubId: player.clubId }]
            : []),
          { appearances: { some: { playerId } } },
        ],
      },
      include: {
        round: { select: { number: true } },
        homeClub: { select: { shortName: true, badgeUrl: true } },
        awayClub: { select: { shortName: true, badgeUrl: true } },
        appearances: { where: { playerId } },
        scouts: { where: { playerId } },
      },
    }),
  ]);
  // Próximos jogos do clube: só adversário, mando e data. No replay esses
  // jogos já têm placar e scouts no banco, que não podem vazar.
  const upcoming = player.clubId
    ? await db.match.findMany({
        where: {
          seasonId: player.seasonId,
          round: { status: 'scheduled' },
          status: { not: 'postponed' },
          OR: [{ homeClubId: player.clubId }, { awayClubId: player.clubId }],
        },
        orderBy: [{ round: { number: 'asc' } }, { kickoffAt: 'asc' }],
        take: 3,
        include: {
          round: { select: { number: true } },
          homeClub: { select: { shortName: true, badgeUrl: true } },
          awayClub: { select: { shortName: true, badgeUrl: true } },
        },
      })
    : [];

  const types = new Map(scoutTypes.map((s) => [s.code, s]));
  const order = new Map(scoutTypes.map((s, i) => [s.code, i]));
  const custom = new Map(
    leagueValues.map((v) => [v.scoutCode, Number(v.points)]),
  );

  let total = 0;
  let played = 0;
  const totals = new Map<string, number>();
  const rounds: PlayerRoundDto[] = matches
    .sort(
      (a, b) =>
        b.round.number - a.round.number ||
        (b.kickoffAt?.getTime() ?? 0) - (a.kickoffAt?.getTime() ?? 0),
    )
    .map((m) => {
      const appearance = m.appearances[0];
      const clubId = appearance?.clubId ?? player.clubId;
      const home = clubId === m.homeClubId;
      const opponent = home ? m.awayClub : m.homeClub;
      const scouts = m.scouts
        .sort(
          (a, b) =>
            (order.get(a.scoutCode) ?? 0) - (order.get(b.scoutCode) ?? 0),
        )
        .map((s) => {
          const type = types.get(s.scoutCode);
          const value =
            custom.get(s.scoutCode) ?? Number(type?.defaultPoints ?? 0);
          const counts = type?.positions.includes(player.position) ?? false;
          return {
            code: s.scoutCode,
            shortCode: type?.shortCode ?? s.scoutCode,
            name: type?.name ?? s.scoutCode,
            qty: s.qty,
            points: counts ? round2(s.qty * value) : 0,
          };
        });
      const postponed = m.status === 'postponed';
      const started = m.status === 'live' || m.status === 'finished';
      const hasData = Boolean(appearance) || scouts.length > 0;
      const points =
        postponed || (!started && !hasData)
          ? null
          : round2(scouts.reduce((sum, s) => sum + s.points, 0));
      const didPlay = !postponed && Boolean(appearance?.played);
      if (points !== null) total += points;
      if (didPlay) played += 1;
      if (!postponed) {
        for (const s of scouts) {
          totals.set(s.code, (totals.get(s.code) ?? 0) + s.qty);
        }
      }
      return {
        round: m.round.number,
        matchId: m.id,
        home,
        opponentShortName: opponent.shortName,
        opponentBadgeUrl: opponent.badgeUrl,
        kickoffAt: m.kickoffAt?.toISOString() ?? null,
        matchStatus: m.status,
        homeScore: m.homeScore,
        awayScore: m.awayScore,
        played: didPlay,
        points,
        scouts,
      };
    });

  return {
    player: {
      id: player.id,
      name: player.name,
      fullName: player.fullName,
      position: player.position,
      status: player.status,
      clubId: player.clubId,
      clubShortName: player.club?.shortName ?? null,
      clubBadgeUrl: player.club?.badgeUrl ?? null,
      gamesPlayed: player.gamesPlayed,
      prevSeasonPoints: Number(player.prevSeasonPoints),
    },
    leagueId: leagueId ?? null,
    owner: slot
      ? {
          teamId: slot.team.id,
          teamName: slot.team.name,
          isMine: slot.team.ownerId === userId,
        }
      : null,
    totalPoints: round2(total),
    roundsPlayed: played,
    average: played > 0 ? round2(total / played) : null,
    scoutTotals: [...totals]
      .sort(([a], [b]) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
      .map(([code, qty]) => {
        const type = types.get(code);
        return {
          code,
          shortCode: type?.shortCode ?? code,
          name: type?.name ?? code,
          qty,
        };
      }),
    rounds,
    upcoming: upcoming.map((m) => {
      const home = m.homeClubId === player.clubId;
      const opponent = home ? m.awayClub : m.homeClub;
      return {
        round: m.round.number,
        matchId: m.id,
        home,
        opponentShortName: opponent.shortName,
        opponentBadgeUrl: opponent.badgeUrl,
        kickoffAt: m.kickoffAt?.toISOString() ?? null,
      };
    }),
  };
}
