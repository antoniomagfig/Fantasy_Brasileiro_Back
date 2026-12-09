import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import {
  ApiBearerAuth,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ApiError } from '../common/api-error.js';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/decorators.js';
import type { Prisma } from '../generated/prisma/client.js';
import { ApiErrorDto } from '../common/api-error.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { PrismaService } from '../database/prisma.service.js';
import { playerDetail } from './player-detail.js';
import { FORMATIONS, FormationDto, type FormationCode } from './formations.js';
import {
  ClubDto,
  CurrentSeasonDto,
  PlayerDetailDto,
  type PlayerDetailQuery,
  playerDetailQuerySchema,
  PlayerPageDto,
  type PlayersQuery,
  playersQuerySchema,
  ScoutTypeDto,
} from './sports.dto.js';

/** Sempre termina em id para a paginação não repetir nem pular ninguém. */
const PLAYER_SORT = {
  name: [{ name: 'asc' }, { id: 'asc' }],
  prevSeasonPoints: [
    { prevSeasonPoints: 'desc' },
    { name: 'asc' },
    { id: 'asc' },
  ],
  gamesPlayed: [{ gamesPlayed: 'desc' }, { name: 'asc' }, { id: 'asc' }],
} satisfies Record<
  PlayersQuery['sort'],
  Prisma.PlayerOrderByWithRelationInput[]
>;

/**
 * Leitura dos dados esportivos já importados. O app também pode ler estas
 * tabelas direto do Supabase (RLS libera para qualquer usuário logado); as
 * rotas existem para o Swagger gerar o cliente com tipos.
 */
@ApiTags('sports')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: ApiErrorDto })
@Controller('v1')
export class SportsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Get('seasons/current')
  @ApiOperation({ summary: 'Temporada atual e próxima rodada aberta' })
  @ApiOkResponse({ type: CurrentSeasonDto })
  async currentSeason(): Promise<CurrentSeasonDto> {
    const season = await this.currentSeasonOrThrow();
    const [row] = await this.prisma.db.$queryRaw<
      {
        number: number;
        status: string;
        locks_at: Date | null;
        fa_opens_at: Date | null;
        now: Date;
      }[]
    >`
      select r.number, r.status::text as status, r.locks_at, r.fa_opens_at, n.now
        from (select now() as now) n
        left join public.rounds r
          on r.season_id = ${season.id}::uuid and r.status = 'scheduled'
         and (r.locks_at is null or r.locks_at > n.now)
       order by r.number nulls last limit 1`;
    return {
      year: season.year,
      provider: season.provider,
      nextRound:
        row && row.number !== null
          ? {
              number: row.number,
              status: row.status,
              locksAt: row.locks_at?.toISOString() ?? null,
              faOpensAt: row.fa_opens_at?.toISOString() ?? null,
            }
          : null,
      serverNow: (row?.now ?? new Date()).toISOString(),
      replay: this.config.get('SEASON_REPLAY', { infer: true }),
    };
  }

  @Get('clubs')
  @ApiOperation({ summary: 'Clubes da temporada atual' })
  @ApiOkResponse({ type: [ClubDto] })
  async clubs(): Promise<ClubDto[]> {
    const season = await this.currentSeasonOrThrow();
    const clubs = await this.prisma.db.club.findMany({
      where: { seasonId: season.id },
      orderBy: { name: 'asc' },
    });
    return clubs.map((c) => ({
      id: c.id,
      name: c.name,
      shortName: c.shortName,
      slug: c.slug,
      badgeUrl: c.badgeUrl,
    }));
  }

  @Get('players')
  @ApiOperation({
    summary: 'Busca jogadores da temporada atual (paginado)',
    description:
      'Paginação por offset: cada resposta traz no máximo limit jogadores (padrão 50, máximo 200) e total = quantos batem com os filtros. Para listar todos, peça de novo com offset += limit até chegar a total (rolagem infinita). Com availableInLeague, saem os jogadores já escolhidos no draft ou em algum elenco daquela liga, e total passa a contar só os disponíveis.',
  })
  @ApiQuery({
    name: 'position',
    required: false,
    enum: ['GOL', 'ZAG', 'LAT', 'MEI', 'ATA'],
  })
  @ApiQuery({ name: 'clubId', required: false, type: String })
  @ApiQuery({ name: 'q', required: false, description: 'Parte do nome' })
  @ApiQuery({ name: 'includeLeft', required: false, enum: ['true', 'false'] })
  @ApiQuery({
    name: 'availableInLeague',
    required: false,
    type: String,
    description:
      'Id da liga (só membros): esconde quem já foi escolhido no draft ou está num elenco dela',
  })
  @ApiQuery({
    name: 'sort',
    required: false,
    enum: ['name', 'prevSeasonPoints', 'gamesPlayed'],
    description:
      'name (padrão, A-Z); prevSeasonPoints e gamesPlayed do maior para o menor',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    example: 50,
    description: 'Tamanho da página, 1 a 200',
  })
  @ApiQuery({ name: 'offset', required: false, type: Number, example: 0 })
  @ApiOkResponse({ type: PlayerPageDto })
  async players(
    @CurrentUser() user: AuthUser,
    @Query(new ZodPipe(playersQuerySchema)) query: PlayersQuery,
  ): Promise<PlayerPageDto> {
    const season = await this.currentSeasonOrThrow();
    const leagueId = query.availableInLeague;
    if (leagueId) {
      const member = await this.prisma.db.league.count({
        where: {
          id: leagueId,
          OR: [
            { commissionerId: user.id },
            { teams: { some: { ownerId: user.id } } },
          ],
        },
      });
      if (member === 0) throw ApiError.notFound('Liga não encontrada');
    }
    const where = {
      seasonId: season.id,
      ...(leagueId
        ? {
            draftPicks: { none: { leagueId } },
            rosterSlots: { none: { leagueId } },
          }
        : {}),
      position: query.position,
      clubId: query.clubId,
      ...(query.includeLeft ? {} : { status: { not: 'left' as const } }),
      ...(query.q
        ? { name: { contains: query.q, mode: 'insensitive' as const } }
        : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.db.player.findMany({
        where,
        include: { club: { select: { shortName: true, badgeUrl: true } } },
        orderBy: PLAYER_SORT[query.sort],
        take: query.limit,
        skip: query.offset,
      }),
      this.prisma.db.player.count({ where }),
    ]);
    return {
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
      })),
    };
  }

  @Get('players/:id')
  @ApiOperation({
    summary: 'Ficha do jogador na temporada',
    description:
      'Jogo a jogo (jogos do clube e os que ele fez por outro clube), com scouts e pontos. Com league, os pontos seguem a tabela da liga e owner diz qual time da liga tem o jogador (null = livre); sem league, tabela padrão. Só valem os scouts da posição do jogador; jogo adiado não pontua.',
  })
  @ApiQuery({
    name: 'league',
    required: false,
    type: String,
    description: 'Id da liga (só membros)',
  })
  @ApiOkResponse({ type: PlayerDetailDto })
  @ApiNotFoundResponse({
    type: ApiErrorDto,
    description: 'Jogador não existe, ou a liga não existe ou não é sua',
  })
  player(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(new ZodPipe(playerDetailQuerySchema)) query: PlayerDetailQuery,
  ): Promise<PlayerDetailDto> {
    return playerDetail(this.prisma.db, user.id, id, query.league);
  }

  @Get('scoring/defaults')
  @ApiOperation({ summary: 'Tabela padrão de pontuação por scout' })
  @ApiOkResponse({ type: [ScoutTypeDto] })
  async scoringDefaults(): Promise<ScoutTypeDto[]> {
    const rows = await this.prisma.db.scoutType.findMany({
      orderBy: { sortOrder: 'asc' },
    });
    return rows.map((s) => ({
      code: s.code,
      shortCode: s.shortCode,
      name: s.name,
      defaultPoints: Number(s.defaultPoints),
      positions: s.positions,
    }));
  }

  @Get('formations')
  @ApiOperation({ summary: 'Formações válidas com a contagem por posição' })
  @ApiOkResponse({ type: [FormationDto] })
  formations(): FormationDto[] {
    return (Object.keys(FORMATIONS) as FormationCode[]).map((code) => ({
      code,
      positions: { ...FORMATIONS[code] },
    }));
  }

  private async currentSeasonOrThrow() {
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
