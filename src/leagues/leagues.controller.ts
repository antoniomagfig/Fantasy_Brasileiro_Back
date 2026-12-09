import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/decorators.js';
import { ApiErrorDto } from '../common/api-error.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  CreateLeagueDto,
  type CreateLeagueInput,
  createLeagueSchema,
  DeleteLeagueDto,
  type DeleteLeagueInput,
  deleteLeagueSchema,
  HandoverDto,
  InviteCodeDto,
  JoinLeagueDto,
  type JoinLeagueInput,
  joinLeagueSchema,
  JoinResultDto,
  LeagueDto,
  ScoringItemDto,
  UpdateLeagueDto,
  type UpdateLeagueInput,
  updateLeagueSchema,
  UpdateScoringDto,
  type UpdateScoringInput,
  updateScoringSchema,
} from './leagues.dto.js';
import { LeaguesService } from './leagues.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('leagues')
@ApiBearerAuth()
@ApiUnauthorizedResponse({
  type: ApiErrorDto,
  description: 'JWT ausente ou inválido',
})
@ApiNotFoundResponse({
  type: ApiErrorDto,
  description: 'Liga não existe ou o usuário não é membro',
})
@Controller('v1/leagues')
export class LeaguesController {
  constructor(private readonly leagues: LeaguesService) {}

  @Post()
  @ApiOperation({
    summary: 'Cria a liga',
    description:
      'Quem cria vira comissário e ganha o primeiro time. A pontuação da liga começa igual à tabela padrão.',
  })
  @ApiBody({ type: CreateLeagueDto })
  @ApiCreatedResponse({ type: LeagueDto })
  @ApiBadRequestResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'SEASON_NOT_SYNCED, ROUNDS_DONT_FIT, START_ROUND_PASSED ou NO_OPEN_ROUND',
  })
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(createLeagueSchema)) body: CreateLeagueInput,
  ): Promise<LeagueDto> {
    return this.leagues.create(user, body);
  }

  @Post('join')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Entra numa liga pelo convite',
    description:
      'Com o convite da liga, cria um time novo (só antes do draft). Com um código de repasse, assume o time repassado.',
  })
  @ApiBody({ type: JoinLeagueDto })
  @ApiOkResponse({ type: JoinResultDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'INVALID_INVITE, LEAGUE_FULL, LEAGUE_NOT_IN_SETUP, ALREADY_IN_LEAGUE ou LEAGUE_FINISHED',
  })
  join(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(joinLeagueSchema)) body: JoinLeagueInput,
  ): Promise<JoinResultDto> {
    return this.leagues.join(user, body);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Liga, configuração e times' })
  @ApiOkResponse({ type: LeagueDto })
  get(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<LeagueDto> {
    return this.leagues.get(user, id);
  }

  @Patch(':id')
  @ApiOperation({
    summary: 'Comissário muda a configuração',
    description:
      'Tamanho, rodada de início, mata-mata, tempo por escolha e tamanho do elenco: só antes do draft. O nome muda até a liga acabar (corpo só com name).',
  })
  @ApiBody({ type: UpdateLeagueDto })
  @ApiOkResponse({ type: LeagueDto })
  @ApiBadRequestResponse({ type: ApiErrorDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'LEAGUE_NOT_IN_SETUP, LEAGUE_FINISHED, SIZE_BELOW_TEAMS, ROUNDS_DONT_FIT, START_ROUND_PASSED ou NO_OPEN_ROUND',
  })
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(updateLeagueSchema)) body: UpdateLeagueInput,
  ): Promise<LeagueDto> {
    return this.leagues.update(user, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Comissário exclui a liga',
    description:
      'Vale em qualquer fase e não tem volta: times, elencos, draft, confrontos, trocas e histórico são apagados. Confirma pelo nome da liga no corpo. Os outros donos de time recebem uma notificação (central e push).',
  })
  @ApiBody({ type: DeleteLeagueDto })
  @ApiNoContentResponse()
  @ApiBadRequestResponse({
    type: ApiErrorDto,
    description: 'CONFIRMATION_MISMATCH: o nome não confere',
  })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(deleteLeagueSchema)) body: DeleteLeagueInput,
  ): Promise<void> {
    return this.leagues.remove(user, id, body);
  }

  @Get(':id/scoring')
  @ApiOperation({ summary: 'Tabela de pontuação da liga' })
  @ApiOkResponse({ type: [ScoringItemDto] })
  scoring(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<ScoringItemDto[]> {
    return this.leagues.scoring(user, id);
  }

  @Put(':id/scoring')
  @ApiOperation({
    summary: 'Comissário altera valores da pontuação',
    description:
      'Só antes do draft; cada valor de -10 a +10. Scouts não enviados mantêm o valor.',
  })
  @ApiBody({ type: UpdateScoringDto })
  @ApiOkResponse({ type: [ScoringItemDto] })
  @ApiBadRequestResponse({
    type: ApiErrorDto,
    description: 'VALIDATION ou UNKNOWN_SCOUT',
  })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'LEAGUE_NOT_IN_SETUP',
  })
  updateScoring(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(updateScoringSchema)) body: UpdateScoringInput,
  ): Promise<ScoringItemDto[]> {
    return this.leagues.updateScoring(user, id, body);
  }

  @Post(':id/invite-code')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Comissário gera um convite novo (o anterior deixa de valer)',
  })
  @ApiOkResponse({ type: InviteCodeDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  regenerateInvite(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<InviteCodeDto> {
    return this.leagues.regenerateInvite(user, id);
  }

  @Delete(':id/teams/:teamId')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Remove um time ou sai da liga',
    description:
      'Antes do draft: o comissário remove um time, ou o dono sai, e o time é apagado. Depois do draft: só o dono sai, e o time fica abandonado para o comissário repassar.',
  })
  @ApiNoContentResponse()
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'COMMISSIONER_CANNOT_LEAVE ou LEAGUE_NOT_IN_SETUP',
  })
  removeTeam(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Param('teamId', uuid) teamId: string,
  ): Promise<void> {
    return this.leagues.removeTeam(user, id, teamId);
  }

  @Post(':id/teams/:teamId/handover')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Comissário repassa um time',
    description:
      'Gera um código de uso único. Quem entrar com ele em POST /v1/leagues/join assume o time.',
  })
  @ApiOkResponse({ type: HandoverDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'COMMISSIONER_CANNOT_LEAVE ou LEAGUE_FINISHED',
  })
  handover(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Param('teamId', uuid) teamId: string,
  ): Promise<HandoverDto> {
    return this.leagues.handover(user, id, teamId);
  }
}
