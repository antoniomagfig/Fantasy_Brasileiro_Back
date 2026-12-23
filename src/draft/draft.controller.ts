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
  DraftReadyDto,
  type DraftReadyInput,
  draftReadySchema,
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

const REALTIME = `Eventos no canal privado do Supabase Realtime \`draft:{league_id}\` (broadcast; só membros da liga escutam): draft_order_drawn, draft_scheduled, draft_ready_changed, draft_started, pick_made, auto_draft_changed, draft_paused, draft_resumed, draft_finished. Todo evento leva leagueId, version (sobe a cada mudança), status, serverNow e currentPick. Depois de cada escolha, currentPick.clockStartsAt fica uns 3 s à frente (anúncio de quem foi escolhido) e deadline já inclui esse tempo (no draft simulado, sem anúncio). Com roundBreak (e fora do draft simulado), a última escolha de cada rodada vem seguida de draft_paused {reason: round_break, finishedRound, nextRound}. O app ignora evento com version menor que a que já tem e refaz o GET quando a version pula.`;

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
    description: `Ordem sorteada (já aparece antes do início, assim que houver sorteio), escolha da vez com o prazo (hora do servidor), serverNow para corrigir o cronômetro e todas as escolhas feitas. Antes de marcar, status = not_scheduled. ${REALTIME}`,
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
    summary: 'Comissário marca, remarca ou desmarca o horário do draft',
    description:
      'O horário é só informativo, para todos combinarem: o draft não começa sozinho. Quem começa é o comissário (POST .../draft/start), para ninguém que se atrase sair prejudicado. Depois do horário, o estado do draft traz waitingForCommissioner = true até o comissário começar. Marcar uma data sorteia a ordem, se ela ainda não foi sorteada, para todos verem antes do início (evento draft_order_drawn).',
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

  @Post('order')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Comissário sorteia a ordem do draft antes do início',
    description:
      'Sorteia a ordem de todos os times, uma vez só (de novo dá 409 ORDER_ALREADY_DRAWN). Só antes de o draft começar. A ordem aparece em order e orderDrawnAt do estado do draft, em teams[].draftSlot da liga e no evento draft_order_drawn. Time que entrar depois vai para o fim da ordem; time que sair fecha o buraco. Com a ordem sorteada, cada um pode montar a fila de favoritos (PUT /v1/teams/{id}/draft-queue) sabendo quando escolhe.',
  })
  @ApiOkResponse({ type: DraftStateDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'DRAFT_ALREADY_STARTED, ORDER_ALREADY_DRAWN',
  })
  drawOrder(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<DraftStateDto> {
    return this.draft.drawOrder(user, id);
  }

  @Post('start')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Comissário começa o draft (o único jeito de começar)',
    description:
      'Exige a ordem já sorteada (POST .../draft/order ou marcar a data; senão 409 ORDER_NOT_DRAWN), pelo menos 4 times (8 com quartas) e que a liga ainda caiba nas rodadas que restam (senão 409 ROUNDS_DONT_FIT). Usa a ordem em snake; fecha a liga para novos times, ajusta o tamanho ao número real de times e abre a primeira vez. Cada time faz rosterSize escolhas (tamanho do elenco da liga, 15 a 18).',
  })
  @ApiOkResponse({ type: DraftStateDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'DRAFT_ALREADY_STARTED, NOT_ENOUGH_TEAMS, PLAYOFF_FORMAT_NEEDS_8, ORDER_NOT_DRAWN ou ROUNDS_DONT_FIT',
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
    description:
      'A vez volta com o tempo que sobrava, no mínimo 5 s. Na pausa entre rodadas, começa a próxima rodada com o tempo inteiro.',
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
      'Favoritos em ordem de preferência, usados em toda escolha automática (modo automático ou tempo esgotado). Dá para montar antes do draft começar. Jogadores escolhidos por qualquer time saem da fila na hora.',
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

  @Put('draft-ready')
  @ApiOperation({
    summary: '"Estou pronto" na sala de espera do draft (só o dono)',
    description:
      'Antes do início, só informativo: o comissário vê quem está pronto em teams[] do estado do draft, mas o draft começa quando o comissário manda, com ou sem todos prontos. Na pausa entre rodadas (pauseReason round_break) também vale: quando todos os times com dono fora do modo automático estão prontos, a próxima rodada começa sozinha (draft_resumed com by all_ready); o pronto zera a cada pausa. Fora disso, 409 DRAFT_ALREADY_STARTED. A sala recebe draft_ready_changed {teamId, ready, readyAt}. Quem está online fica no app, com Presence do Supabase Realtime no canal draft:{league_id}.',
  })
  @ApiBody({ type: DraftReadyDto })
  @ApiOkResponse({ type: DraftStateDto })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description: 'DRAFT_ALREADY_STARTED',
  })
  setReady(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(draftReadySchema)) body: DraftReadyInput,
  ): Promise<DraftStateDto> {
    return this.draft.setReady(user, id, body.ready);
  }

  @Patch('auto-draft')
  @ApiOperation({
    summary: 'Liga ou desliga o modo automático',
    description:
      'Ligado: na sua vez o servidor escolhe por você em cerca de 1 s, sem esperar o cronômetro. Desligado: você tem pickSeconds para escolher; se o tempo acabar, o servidor escolhe do mesmo jeito (escolha automática por tempo esgotado), e o draft nunca para esperando ninguém. Nos dois casos a escolha automática pega o primeiro da sua fila (draft-queue) que ainda está livre e cabe numa formação; sem fila, o melhor disponível pela pontuação da temporada anterior (lesionado ou suspenso por último). Depois de 2 escolhas seguidas por tempo esgotado o modo liga sozinho, e sai quando você escolhe ou desliga. Vale antes do início também: quando todos os times estão no automático o draft é simulado (simulated no estado), com uma escolha a cada 1 a 2 s e sem pausa entre rodadas. Desligar na própria vez dá o tempo inteiro (pickSeconds) para escolher; ligar na pausa entre rodadas conta como pronto. A sala recebe auto_draft_changed {teamId, autoDraft, simulated}, também antes do início.',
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
