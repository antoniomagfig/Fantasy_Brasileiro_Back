import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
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
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/decorators.js';
import { ApiErrorDto } from '../common/api-error.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { POSITIONS } from '../draft/draft-rules.js';
import { FreeAgencyService } from './free-agency.service.js';
import { MarketService } from './market.service.js';
import { FREE_AGENTS_MAX_PAGE, MAX_TRADE_SIDE } from './roster-rules.js';
import {
  DropDto,
  type DropInput,
  dropSchema,
  FreeAgencyWindowDto,
  FreeAgentPageDto,
  type FreeAgentsQuery,
  freeAgentsQuerySchema,
  MarketModeDto,
  type MarketModeInput,
  marketModeSchema,
  ProposeTradeDto,
  type ProposeTradeInput,
  proposeTradeSchema,
  RosterMoveResultDto,
  SignDto,
  type SignInput,
  signSchema,
  TRADE_STATUSES,
  TradeDto,
  type TradesQuery,
  tradesQuerySchema,
  TransactionDto,
  type TransactionsQuery,
  transactionsQuerySchema,
} from './roster.dto.js';
import { TradesService } from './trades.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

const WINDOW =
  'A janela abre no horário fixo depois do fechamento da rodada (10h de Brasília) e fecha na trava da próxima rodada; durante a rodada fica fechada. O admin da plataforma pode fechar o mercado de todas as ligas ou abrir sem esperar o horário fixo (PUT admin/market). Contratações por rodada são ilimitadas.';
const MOVE_CONFLICTS =
  'WINDOW_CLOSED (details traz reason, opensAt e closesAt), PLAYER_TAKEN (outro time confirmou antes), PLAYER_BLOCKED (você dispensou há menos de 24 h), PLAYER_NOT_AVAILABLE, ROSTER_FULL, NOT_ON_ROSTER, TEAM_FROZEN (eliminado no mata-mata), LEAGUE_NOT_ACTIVE ou PHASE_NOT_ALLOWED';
const ROSTER_EVENTS =
  'Realtime: player_added e player_dropped no canal league:{league_id}.';
const TRADE_EVENTS =
  'Realtime: trade_proposed (para quem recebe), trade_rejected e trade_cancelled (para o outro lado) no canal team:{team_id}; trade_accepted no league:{league_id} e no team:{proposer}.';

@ApiTags('free-agency')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: ApiErrorDto })
@ApiNotFoundResponse({
  type: ApiErrorDto,
  description: 'Liga ou time não existe, ou o usuário não é membro da liga',
})
@Controller('v1')
export class FreeAgencyController {
  constructor(
    private readonly freeAgency: FreeAgencyService,
    private readonly market: MarketService,
  ) {}

  @Get('market')
  @ApiOperation({
    summary: 'Estado do mercado',
    description: `Se a free agency e o aceite de trocas estão liberados agora (vale para todas as ligas), por quê, e o modo global escolhido pelo admin. ${WINDOW}`,
  })
  @ApiOkResponse({ type: FreeAgencyWindowDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'SEASON_NOT_SYNCED' })
  marketState(): Promise<FreeAgencyWindowDto> {
    return this.market.get();
  }

  @Put('admin/market')
  @ApiOperation({
    summary: 'Admin abre ou fecha o mercado de todas as ligas',
    description:
      'Só para os admins da plataforma (ADMIN_USER_IDS). auto (padrão) segue o calendário. open abre sem esperar o horário fixo depois do fechamento da rodada. closed fecha contratações, dispensas e aceites de troca em todas as ligas até o admin mudar (propor troca continua liberado). Em qualquer modo, o mercado fecha enquanto a rodada está em andamento, e a escalação sempre trava antes do primeiro jogo. Realtime: market_changed no canal league:{league_id} de cada liga em andamento. Quando o mercado efetivamente abre ou fecha, os donos de time recebem notificação.',
  })
  @ApiBody({ type: MarketModeDto })
  @ApiOkResponse({ type: FreeAgencyWindowDto })
  @ApiBadRequestResponse({ type: ApiErrorDto })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'Não é admin' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'SEASON_NOT_SYNCED' })
  setMarket(
    @CurrentUser() user: AuthUser,
    @Body(new ZodPipe(marketModeSchema)) body: MarketModeInput,
  ): Promise<FreeAgencyWindowDto> {
    return this.market.setMode(user, body.mode);
  }

  @Get('leagues/:id/free-agents')
  @ApiOperation({
    summary: 'Free agents da liga e estado da janela',
    description: `Jogadores da Série A da temporada sem dono na liga, paginados por offset (padrão 50, máximo ${FREE_AGENTS_MAX_PAGE}). blockedUntil marca quem o seu time dispensou há menos de 24 h. ${WINDOW} ${ROSTER_EVENTS}`,
  })
  @ApiQuery({ name: 'position', required: false, enum: POSITIONS })
  @ApiQuery({ name: 'clubId', required: false, type: String })
  @ApiQuery({ name: 'q', required: false, description: 'Parte do nome' })
  @ApiQuery({
    name: 'sort',
    required: false,
    enum: ['name', 'prevSeasonPoints', 'gamesPlayed'],
  })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 50 })
  @ApiQuery({ name: 'offset', required: false, type: Number, example: 0 })
  @ApiOkResponse({ type: FreeAgentPageDto })
  freeAgents(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Query(new ZodPipe(freeAgentsQuerySchema)) query: FreeAgentsQuery,
  ): Promise<FreeAgentPageDto> {
    return this.freeAgency.list(user, id, query);
  }

  @Post('teams/:id/free-agency')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Contrata um free agent (com dispensa opcional)',
    description: `Sem waivers: quem confirmar primeiro leva. Com o elenco cheio, mande dropPlayerId para dispensar na mesma transação (se a contratação falhar, a dispensa também é desfeita). O dispensado fica 24 h sem poder voltar para este time. A escalação é ajustada: o contratado entra no banco, ou como titular se a posição dele ficou sem titular. ${WINDOW} ${ROSTER_EVENTS}`,
  })
  @ApiBody({ type: SignDto })
  @ApiOkResponse({ type: RosterMoveResultDto })
  @ApiBadRequestResponse({ type: ApiErrorDto })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'Não é o dono' })
  @ApiConflictResponse({ type: ApiErrorDto, description: MOVE_CONFLICTS })
  sign(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(signSchema)) body: SignInput,
  ): Promise<RosterMoveResultDto> {
    return this.freeAgency.sign(user, id, body);
  }

  @Post('teams/:id/drops')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Dispensa um jogador sem contratar',
    description: `O jogador volta na hora para a free agency dos outros times e fica 24 h bloqueado para este. Se era titular, o reserva da mesma posição assume. Propostas de troca pendentes com ele são invalidadas. ${WINDOW} ${ROSTER_EVENTS}`,
  })
  @ApiBody({ type: DropDto })
  @ApiOkResponse({ type: RosterMoveResultDto })
  @ApiBadRequestResponse({ type: ApiErrorDto })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'Não é o dono' })
  @ApiConflictResponse({ type: ApiErrorDto, description: MOVE_CONFLICTS })
  drop(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(dropSchema)) body: DropInput,
  ): Promise<RosterMoveResultDto> {
    return this.freeAgency.drop(user, id, body);
  }

  @Get('leagues/:id/transactions')
  @ApiOperation({
    summary: 'Histórico de movimentações da liga',
    description:
      'Draft, contratações, dispensas e trocas, do mais recente para o mais antigo. Para a próxima página, mande before = createdAt do último item.',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 50 })
  @ApiQuery({
    name: 'before',
    required: false,
    type: String,
    description: 'Data ISO: só movimentações anteriores',
  })
  @ApiOkResponse({ type: [TransactionDto] })
  transactions(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Query(new ZodPipe(transactionsQuerySchema)) query: TransactionsQuery,
  ): Promise<TransactionDto[]> {
    return this.freeAgency.transactions(user, id, query);
  }
}

@ApiTags('trades')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: ApiErrorDto })
@ApiNotFoundResponse({
  type: ApiErrorDto,
  description: 'Liga, time ou troca não existe, ou o usuário não pode vê-la',
})
@Controller('v1')
export class TradesController {
  constructor(private readonly trades: TradesService) {}

  @Post('leagues/:id/trades')
  @ApiOperation({
    summary: 'Propõe uma troca',
    description: `give = jogadores do seu elenco; get = do elenco do outro time (1 a ${MAX_TRADE_SIDE} por lado, quantidades diferentes valem se os dois elencos couberem no tamanho da liga). Só na fase de liga. A proposta expira na trava da próxima rodada e é invalidada se algum jogador sair do elenco antes do aceite. ${TRADE_EVENTS}`,
  })
  @ApiBody({ type: ProposeTradeDto })
  @ApiCreatedResponse({ type: TradeDto })
  @ApiBadRequestResponse({ type: ApiErrorDto })
  @ApiForbiddenResponse({
    type: ApiErrorDto,
    description: 'Você não tem time na liga',
  })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'TRADES_CLOSED (mata-mata), NOT_ON_ROSTER, ROSTER_FULL, TEAM_FROZEN, LEAGUE_NOT_ACTIVE, PLAYER_NOT_AVAILABLE (time sem dono) ou PHASE_NOT_ALLOWED',
  })
  propose(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Body(new ZodPipe(proposeTradeSchema)) body: ProposeTradeInput,
  ): Promise<TradeDto> {
    return this.trades.propose(user, id, body);
  }

  @Get('leagues/:id/trades')
  @ApiOperation({
    summary: 'Trocas da liga',
    description:
      'As propostas do seu time (enviadas e recebidas, em qualquer estado) e as trocas aceitas da liga, das mais novas para as mais antigas.',
  })
  @ApiQuery({ name: 'status', required: false, enum: TRADE_STATUSES })
  @ApiOkResponse({ type: [TradeDto] })
  list(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
    @Query(new ZodPipe(tradesQuerySchema)) query: TradesQuery,
  ): Promise<TradeDto[]> {
    return this.trades.list(user, id, query);
  }

  @Get('trades/:id')
  @ApiOperation({ summary: 'Uma troca' })
  @ApiOkResponse({ type: TradeDto })
  get(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<TradeDto> {
    return this.trades.get(user, id);
  }

  @Post('trades/:id/accept')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Aceita a troca (quem recebeu a proposta)',
    description: `Vale na hora, sem veto. Os jogadores trocam de elenco numa transação e a escalação dos dois times é ajustada (quem chega entra no banco, ou como titular onde faltar). Fora de rodada em andamento. ${TRADE_EVENTS}`,
  })
  @ApiOkResponse({ type: TradeDto })
  @ApiForbiddenResponse({
    type: ApiErrorDto,
    description: 'Quem propôs não aceita a própria proposta',
  })
  @ApiConflictResponse({
    type: ApiErrorDto,
    description:
      'TRADE_NOT_PENDING, TRADE_INVALID (um jogador saiu do elenco; a proposta vira invalidated), ROSTER_FULL, ROUND_LOCKED, TRADES_CLOSED, TEAM_FROZEN ou LEAGUE_NOT_ACTIVE',
  })
  accept(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<TradeDto> {
    return this.trades.accept(user, id);
  }

  @Post('trades/:id/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'Recusa a troca (quem recebeu a proposta)' })
  @ApiOkResponse({ type: TradeDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'TRADE_NOT_PENDING' })
  reject(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<TradeDto> {
    return this.trades.reject(user, id);
  }

  @Post('trades/:id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancela a proposta (quem propôs)' })
  @ApiOkResponse({ type: TradeDto })
  @ApiForbiddenResponse({ type: ApiErrorDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'TRADE_NOT_PENDING' })
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<TradeDto> {
    return this.trades.cancel(user, id);
  }
}
