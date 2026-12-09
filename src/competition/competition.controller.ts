import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiExtraModels,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { z } from 'zod';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser, Internal } from '../auth/decorators.js';
import { ApiErrorDto } from '../common/api-error.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { RoundPipe } from '../data/round.pipe.js';
import {
  CompetitionEventDocDto,
  LineupDto,
  MatchupDetailDto,
  MatchupDto,
  matchupsQuerySchema,
  PlayoffsDto,
  RoundProcessResultDto,
  RoundsTickResultDto,
  SaveLineupDto,
  type SaveLineupInput,
  saveLineupSchema,
  StandingDto,
  TeamRoundDto,
} from './competition.dto.js';
import { CompetitionService } from './competition.service.js';
import { LineupService } from './lineup.service.js';
import { RoundsService } from './rounds.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

const REALTIME =
  'Realtime: round_locked, round_closed, playoffs_updated e league_finished no canal privado league:{league_id}; scores_updated (placar parcial ou final dos confrontos) no canal live:{league_id}. Só membros da liga escutam.';

@ApiTags('lineup')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: ApiErrorDto })
@ApiNotFoundResponse({
  type: ApiErrorDto,
  description: 'Time não existe ou o usuário não é membro da liga',
})
@Controller('v1/teams/:id')
export class LineupController {
  constructor(
    private readonly lineup: LineupService,
    private readonly competition: CompetitionService,
  ) {}

  @Get('lineup')
  @ApiOperation({
    summary: 'Escalação do time',
    description:
      'Escalação persistente (vale até o dono mudar), formação, lineupVersion e se dá para editar agora. Qualquer membro da liga vê.',
  })
  @ApiOkResponse({ type: LineupDto })
  get(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<LineupDto> {
    return this.lineup.get(user, id);
  }

  @Put('lineup')
  @ApiOperation({
    summary: 'Dono grava a escalação',
    description:
      'Formação do Cartola e 11 titulares do elenco; o resto vira banco. Só antes da trava da próxima rodada (início do primeiro jogo) e com nenhuma rodada em andamento. Time eliminado não mexe.',
  })
  @ApiBody({ type: SaveLineupDto })
  @ApiOkResponse({ type: LineupDto })
  @ApiBadRequestResponse({
    type: ApiErrorDto,
    description: 'VALIDATION ou INVALID_LINEUP (details lista os problemas)',
  })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'Não é o dono' })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'ROUND_LOCKED, LINEUP_VERSION_CONFLICT, LEAGUE_NOT_ACTIVE ou TEAM_FROZEN',
  })
  save(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(saveLineupSchema)) body: SaveLineupInput,
  ): Promise<LineupDto> {
    return this.lineup.save(user, id, body);
  }

  @Get('rounds/:number')
  @ApiOperation({
    summary: 'Rodada do time',
    description:
      'Escalação congelada na trava, pontos por jogador e substituições automáticas (no fechamento).',
  })
  @ApiParam({ name: 'number', type: Number, example: 12 })
  @ApiOkResponse({ type: TeamRoundDto })
  round(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Param('number', ParseIntPipe, RoundPipe) number: number,
  ): Promise<TeamRoundDto> {
    return this.competition.teamRound(user, id, number);
  }
}

@ApiTags('competition')
@ApiBearerAuth()
@ApiExtraModels(CompetitionEventDocDto)
@ApiUnauthorizedResponse({ type: ApiErrorDto })
@ApiNotFoundResponse({
  type: ApiErrorDto,
  description: 'Liga não existe ou o usuário não é membro',
})
@Controller('v1/leagues/:id')
export class CompetitionController {
  constructor(private readonly competition: CompetitionService) {}

  @Get('schedule')
  @ApiOperation({
    summary: 'Tabela da fase de liga',
    description:
      'Todos os confrontos (só ida, gerados no fim do draft), com folga quando o número de times é ímpar.',
  })
  @ApiOkResponse({ type: [MatchupDto] })
  schedule(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<MatchupDto[]> {
    return this.competition.schedule(user, id);
  }

  @Get('matchups')
  @ApiOperation({
    summary: 'Confrontos de uma rodada',
    description: `Placar parcial (live) ou final. Sem round, a rodada em andamento da liga, senão a próxima. ${REALTIME}`,
  })
  @ApiQuery({ name: 'round', required: false, type: Number, example: 12 })
  @ApiOkResponse({ type: [MatchupDto] })
  matchups(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Query(new ZodPipe(matchupsQuerySchema))
    query: z.infer<typeof matchupsQuerySchema>,
  ): Promise<MatchupDto[]> {
    return this.competition.matchups(user, id, query.round);
  }

  @Get('playoffs')
  @ApiOperation({
    summary: 'Chave do mata-mata',
    description:
      'Top 4 (semi 1x4 e 2x3, depois final) ou top 8 com quartas (1x8, 4x5, 3x6, 2x7). Gerada no fechamento da última rodada da fase de liga; cada fase é a rodada seguinte à anterior. Empate: avança a melhor campanha (menor seed). Correção de scout antes da trava da fase seguinte refaz a chave. Na fase de mata-mata ninguém troca; times vivos dispensam e contratam; eliminados ficam congelados. Realtime: playoffs_updated e league_finished no canal league:{league_id}.',
  })
  @ApiOkResponse({ type: PlayoffsDto })
  playoffs(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<PlayoffsDto> {
    return this.competition.playoffs(user, id);
  }

  @Get('standings')
  @ApiOperation({
    summary: 'Classificação',
    description:
      'Critérios: pontos (3 por vitória; empate e derrota 0), pontos fantasy, confronto direto entre os empatados e sorteio fixo da liga. Folga não conta.',
  })
  @ApiOkResponse({ type: [StandingDto] })
  standings(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<StandingDto[]> {
    return this.competition.standings(user, id);
  }
}

@ApiTags('competition')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: ApiErrorDto })
@ApiNotFoundResponse({ type: ApiErrorDto })
@Controller('v1/matchups')
export class MatchupsController {
  constructor(private readonly competition: CompetitionService) {}

  @Get(':id')
  @ApiOperation({
    summary: 'Confronto jogador por jogador',
    description:
      'Os dois times lado a lado com a escalação congelada e os pontos de cada jogador (null antes da trava).',
  })
  @ApiOkResponse({ type: MatchupDetailDto })
  matchup(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<MatchupDetailDto> {
    return this.competition.matchup(user, id);
  }
}

/** Operação: exige a chave de serviço no Authorization (Bearer). */
@ApiTags('internal')
@ApiBearerAuth()
@Internal()
@ApiForbiddenResponse({
  type: ApiErrorDto,
  description: 'Sem a chave de serviço',
})
@Controller('v1/internal/rounds')
export class InternalRoundsController {
  constructor(private readonly rounds: RoundsService) {}

  @Post('tick')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Roda agora o ciclo das rodadas',
    description:
      'Trava as rodadas com locks_at vencido, fecha as que terminaram e consolida (settled) as que passaram da janela de correção. O relógio faz isso sozinho a cada ROUNDS_CLOCK_MS.',
  })
  @ApiOkResponse({ type: RoundsTickResultDto })
  tick(): Promise<RoundsTickResultDto> {
    return this.rounds.tick();
  }

  @Post(':number/recompute')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Recalcula pontos, confrontos e classificação de uma rodada',
    description:
      'Em todas as ligas com confronto na rodada da temporada atual. Fecha a rodada se todos os jogos não adiados terminaram. Rodada ainda não travada ou já consolidada não muda.',
  })
  @ApiParam({ name: 'number', type: Number, example: 12 })
  @ApiOkResponse({ type: RoundProcessResultDto })
  recompute(
    @Param('number', ParseIntPipe, RoundPipe) number: number,
  ): Promise<RoundProcessResultDto> {
    return this.rounds.processRound(number);
  }
}
