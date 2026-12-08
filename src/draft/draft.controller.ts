import {
  Body,
  Controller,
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
  ApiExtraModels,
  ApiForbiddenResponse,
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
  AutoDraftDto,
  type AutoDraftInput,
  AutoDraftResultDto,
  autoDraftSchema,
  DraftEventDocDto,
  DraftPickDto,
  DraftQueueDto,
  DraftStateDto,
  MakePickDto,
  type MakePickInput,
  makePickSchema,
  ReplaceQueueDto,
  type ReplaceQueueInput,
  replaceQueueSchema,
  ScheduleDraftDto,
  type ScheduleDraftInput,
  scheduleDraftSchema,
} from './draft.dto.js';
import { DraftService } from './draft.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

const REALTIME = `Eventos no canal privado do Supabase Realtime \`draft:{league_id}\` (broadcast; só membros da liga escutam): draft_scheduled, draft_started, draft_start_failed, pick_made, auto_draft_changed, draft_paused, draft_resumed, draft_finished. Todo evento leva leagueId, version (sobe a cada mudança), status, serverNow e currentPick. O app ignora evento com version menor que a que já tem e refaz o GET quando a version pula.`;

@ApiTags('draft')
@ApiBearerAuth()
@ApiExtraModels(DraftEventDocDto)
@ApiUnauthorizedResponse({ type: ApiErrorDto })
@ApiNotFoundResponse({
  type: ApiErrorDto,
  description: 'Liga não existe ou o usuário não é membro',
})
@Controller('v1/leagues/:id/draft')
export class DraftController {
  constructor(private readonly draft: DraftService) {}

  @Get()
  @ApiOperation({
    summary: 'Estado do draft',
    description: `Ordem sorteada, escolha da vez com o prazo (hora do servidor), serverNow para corrigir o cronômetro e todas as escolhas feitas. Antes de marcar, status = not_scheduled. ${REALTIME}`,
  })
  @ApiOkResponse({ type: DraftStateDto })
  state(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<DraftStateDto> {
    return this.draft.state(user, id);
  }

  @Put()
  @ApiOperation({
    summary: 'Comissário marca, remarca ou desmarca o draft',
    description:
      'Na hora marcada o servidor começa sozinho e sorteia a ordem. Se a liga não tiver times suficientes, a data é desmarcada e a sala recebe draft_start_failed.',
  })
  @ApiBody({ type: ScheduleDraftDto })
  @ApiOkResponse({ type: DraftStateDto })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'SCHEDULE_IN_PAST' })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'DRAFT_ALREADY_STARTED',
  })
  schedule(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(scheduleDraftSchema)) body: ScheduleDraftInput,
  ): Promise<DraftStateDto> {
    return this.draft.schedule(user, id, body);
  }

  @Post('start')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Comissário começa o draft agora',
    description:
      'Sorteia a ordem (snake), fecha a liga para novos times, ajusta o tamanho ao número real de times e abre a primeira vez.',
  })
  @ApiOkResponse({ type: DraftStateDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'DRAFT_ALREADY_STARTED, NOT_ENOUGH_TEAMS ou PLAYOFF_FORMAT_NEEDS_8',
  })
  start(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<DraftStateDto> {
    return this.draft.start(user, id);
  }

  @Post('picks')
  @ApiOperation({
    summary: 'Escolhe um jogador na sua vez',
    description:
      'Atômico: trava o draft, confere a vez (pickNo), o dono, o prazo (com 1 s de tolerância), se o jogador está livre e se o elenco ainda fecha uma formação. Reenviar a mesma escolha devolve a que foi gravada. Escolher sai do modo automático.',
  })
  @ApiBody({ type: MakePickDto })
  @ApiCreatedResponse({ type: DraftPickDto })
  @ApiBadRequestResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'NOT_ON_CLOCK, NOT_YOUR_TURN, PICK_EXPIRED, PLAYER_TAKEN, PLAYER_NOT_AVAILABLE, FORMATION_IMPOSSIBLE, DRAFT_NOT_LIVE ou DRAFT_FINISHED',
  })
  pick(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(makePickSchema)) body: MakePickInput,
  ): Promise<DraftPickDto> {
    return this.draft.pick(user, id, body);
  }

  @Post('pause')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Comissário pausa o draft',
    description: 'Guarda o tempo que sobrava na vez.',
  })
  @ApiOkResponse({ type: DraftStateDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'DRAFT_NOT_LIVE ou DRAFT_FINISHED',
  })
  pause(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<DraftStateDto> {
    return this.draft.pause(user, id);
  }

  @Post('resume')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Comissário retoma o draft',
    description: 'A vez volta com o tempo que sobrava, no mínimo 5 s.',
  })
  @ApiOkResponse({ type: DraftStateDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'DRAFT_NOT_PAUSED, DRAFT_NOT_LIVE ou DRAFT_FINISHED',
  })
  resume(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<DraftStateDto> {
    return this.draft.resume(user, id);
  }
}

@ApiTags('draft')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: ApiErrorDto })
@ApiNotFoundResponse({ type: ApiErrorDto })
@ApiForbiddenResponse({
  type: ApiErrorDto,
  description: 'Não é o dono do time',
})
@Controller('v1/teams/:id')
export class DraftTeamsController {
  constructor(private readonly draft: DraftService) {}

  @Get('draft-queue')
  @ApiOperation({
    summary: 'Fila de preferência do draft (só o dono)',
    description:
      'Usada na escolha automática. Jogadores escolhidos por qualquer time saem da fila na hora.',
  })
  @ApiOkResponse({ type: DraftQueueDto })
  queue(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<DraftQueueDto> {
    return this.draft.queue(user, id);
  }

  @Put('draft-queue')
  @ApiOperation({
    summary: 'Substitui a fila inteira',
    description:
      'Antes ou durante o draft. Jogadores já escolhidos, de outra temporada ou fora da Série A são descartados.',
  })
  @ApiBody({ type: ReplaceQueueDto })
  @ApiOkResponse({ type: DraftQueueDto })
  @ApiBadRequestResponse({ type: ApiErrorDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DRAFT_FINISHED' })
  replaceQueue(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(replaceQueueSchema)) body: ReplaceQueueInput,
  ): Promise<DraftQueueDto> {
    return this.draft.replaceQueue(user, id, body);
  }

  @Patch('auto-draft')
  @ApiOperation({
    summary: 'Liga ou desliga o modo automático',
    description:
      'Ligado na sua vez, a escolha automática sai em cerca de 1 s. O modo liga sozinho depois de 2 escolhas seguidas por tempo esgotado.',
  })
  @ApiBody({ type: AutoDraftDto })
  @ApiOkResponse({ type: AutoDraftResultDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'DRAFT_FINISHED' })
  setAutoDraft(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(autoDraftSchema)) body: AutoDraftInput,
  ): Promise<AutoDraftResultDto> {
    return this.draft.setAutoDraft(user, id, body.enabled);
  }
}
