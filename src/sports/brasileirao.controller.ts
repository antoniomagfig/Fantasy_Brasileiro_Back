import { Controller, Get, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ApiError, ApiErrorDto } from '../common/api-error.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { ROUNDS_PER_SEASON } from '../leagues/league-rules.js';
import { computeStandings, focusRound } from './brasileirao.js';
import {
  BrasileiraoRoundDto,
  type BrasileiraoRoundQuery,
  brasileiraoRoundQuerySchema,
  BrasileiraoStandingsDto,
} from './brasileirao.dto.js';

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Campeonato de verdade, igual para todo mundo (aba Tabela do app). */
@ApiTags('brasileirao')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: ApiErrorDto })
@ApiConflictResponse({ type: ApiErrorDto, description: 'SEASON_NOT_SYNCED' })
@Controller('v1/brasileirao')
export class BrasileiraoController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('standings')
  @ApiOperation({ summary: 'Classificação do Brasileirão da temporada atual' })
  @ApiOkResponse({ type: BrasileiraoStandingsDto })
  async standings(): Promise<BrasileiraoStandingsDto> {
    const season = await this.currentSeason();
    const [clubs, matches] = await Promise.all([
      this.prisma.db.club.findMany({ where: { seasonId: season.id } }),
      this.prisma.db.match.findMany({
        where: {
          seasonId: season.id,
          status: 'finished',
          homeScore: { not: null },
          awayScore: { not: null },
        },
        include: { round: { select: { number: true } } },
      }),
    ]);
    return {
      year: season.year,
      table: computeStandings(
        clubs,
        matches.map((m) => ({
          homeClubId: m.homeClubId,
          awayClubId: m.awayClubId,
          homeScore: m.homeScore!,
          awayScore: m.awayScore!,
          kickoffAt: m.kickoffAt,
          round: m.round.number,
        })),
      ),
    };
  }

  @Get('round')
  @ApiOperation({
    summary: 'Jogos de uma rodada e quem mais pontuou nela',
    description:
      'Sem number: a última rodada que já começou (em andamento ou encerrada), ou a 1 antes do início da temporada. top = quantos jogadores (padrão 10, máximo 50). Pontos pela tabela padrão: só valem os scouts da posição e jogo adiado não pontua.',
  })
  @ApiQuery({ name: 'number', required: false, type: Number, example: 12 })
  @ApiQuery({ name: 'top', required: false, type: Number, example: 10 })
  @ApiOkResponse({ type: BrasileiraoRoundDto })
  async round(
    @Query(new ZodPipe(brasileiraoRoundQuerySchema))
    query: BrasileiraoRoundQuery,
  ): Promise<BrasileiraoRoundDto> {
    const season = await this.currentSeason();
    const db = this.prisma.db;
    const rounds = await db.round.findMany({
      where: { seasonId: season.id },
      select: { id: true, number: true, status: true },
      orderBy: { number: 'asc' },
    });
    const number = query.number ?? focusRound(rounds);
    const round = rounds.find((r) => r.number === number);
    if (!round) throw ApiError.notFound('Rodada não encontrada');

    const [matches, top] = await Promise.all([
      db.match.findMany({
        where: { roundId: round.id },
        include: {
          homeClub: { select: { shortName: true, badgeUrl: true } },
          awayClub: { select: { shortName: true, badgeUrl: true } },
        },
        orderBy: [{ kickoffAt: { sort: 'asc', nulls: 'last' } }, { id: 'asc' }],
      }),
      db.$queryRaw<
        {
          player_id: string;
          name: string;
          position: string;
          club_short_name: string | null;
          club_badge_url: string | null;
          points: number;
          scouts: { shortCode: string; qty: number }[];
        }[]
      >`
        with counted as (
          select s.player_id, st.short_code, st.sort_order,
                 sum(s.qty)::int as qty,
                 sum(s.qty * st.default_points) as pts
            from public.player_match_scouts s
            join public.matches m on m.id = s.match_id
            join public.players p on p.id = s.player_id
            join public.scout_types st on st.code = s.scout_code
           where m.round_id = ${round.id}::uuid
             and m.status <> 'postponed'
             and p.position = any(st.positions)
           group by s.player_id, st.short_code, st.sort_order
        )
        select p.id as player_id, p.name, p.position::text as position,
               c.short_name as club_short_name, c.badge_url as club_badge_url,
               sum(k.pts)::float8 as points,
               jsonb_agg(jsonb_build_object('shortCode', k.short_code, 'qty', k.qty)
                         order by k.sort_order) as scouts
          from counted k
          join public.players p on p.id = k.player_id
          left join public.clubs c on c.id = p.club_id
         group by p.id, c.id
         order by points desc, p.name, p.id
         limit ${query.top}`,
    ]);

    return {
      year: season.year,
      number,
      status: round.status,
      lastRound: rounds.at(-1)?.number ?? ROUNDS_PER_SEASON,
      matches: matches.map((m) => ({
        id: m.id,
        kickoffAt: m.kickoffAt?.toISOString() ?? null,
        status: m.status,
        homeShortName: m.homeClub.shortName,
        homeBadgeUrl: m.homeClub.badgeUrl,
        homeScore: m.homeScore,
        awayShortName: m.awayClub.shortName,
        awayBadgeUrl: m.awayClub.badgeUrl,
        awayScore: m.awayScore,
        venue: m.venue,
      })),
      topPlayers: top.map((t) => ({
        playerId: t.player_id,
        name: t.name,
        position: t.position,
        clubShortName: t.club_short_name,
        clubBadgeUrl: t.club_badge_url,
        points: round2(t.points),
        scouts: t.scouts,
      })),
    };
  }

  private async currentSeason() {
    const season = await this.prisma.db.season.findFirst({
      where: { isCurrent: true },
    });
    if (!season) {
      throw ApiError.conflict(
        'SEASON_NOT_SYNCED',
        'Nenhuma temporada importada ainda: rode a sincronização do provedor',
      );
    }
    return season;
  }
}
