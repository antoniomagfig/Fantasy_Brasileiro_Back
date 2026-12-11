import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { z } from 'zod';
import { ApiErrorDto } from '../common/api-error.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  ReplayAdvanceResultDto,
  ReplayResetResultDto,
  RoundProcessResultDto,
  RoundsTickResultDto,
} from '../competition/competition.dto.js';
import { ReplayService } from '../competition/replay.service.js';
import { RoundsService } from '../competition/rounds.service.js';
import { RoundPipe } from '../data/round.pipe.js';
import {
  CatalogSyncResultDto,
  RoundSyncResultDto,
} from '../sports/sync.dto.js';
import { AdminOverviewDto, AdminReplayResetDto } from './admin.dto.js';
import { AdminGuard } from './admin.guard.js';
import { AdminService } from './admin.service.js';

const replayResetSchema = z.strictObject({
  from: z.number().int().min(1).max(38),
});

/**
 * Painel dos admins da plataforma (ADMIN_USER_IDS), com o JWT do próprio
 * usuário. Espelha as rotas /v1/internal que fazem sentido no app, sem
 * precisar da chave de serviço fora do servidor. O mercado continua em
 * GET v1/market e PUT v1/admin/market.
 */
@ApiTags('admin')
@ApiBearerAuth()
@ApiUnauthorizedResponse({ type: ApiErrorDto })
@ApiForbiddenResponse({ type: ApiErrorDto, description: 'Não é admin' })
@UseGuards(AdminGuard)
@Controller('v1/admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly rounds: RoundsService,
    private readonly replay: ReplayService,
  ) {}

  @Get('overview')
  @ApiOperation({
    summary: 'Retrato do servidor para o painel do admin',
    description:
      'Configuração vinda do ambiente (só leitura, sem segredos), relógios, temporada e rodadas, mercado, ligas por fase e fila de push.',
  })
  @ApiOkResponse({ type: AdminOverviewDto })
  overview(): Promise<AdminOverviewDto> {
    return this.admin.overview();
  }

  @Post('sync/catalog')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Sincroniza temporada, clubes, jogadores e calendário',
    description:
      'O mesmo que POST v1/internal/sync/catalog. Leva alguns segundos (uma chamada ao provedor por rodada). Uma sincronização por vez: 409 SYNC_RUNNING se outra estiver rodando.',
  })
  @ApiOkResponse({ type: CatalogSyncResultDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'SYNC_RUNNING' })
  @ApiBadGatewayResponse({ description: 'O provedor de dados falhou' })
  syncCatalog(): Promise<CatalogSyncResultDto> {
    return this.admin.syncCatalog();
  }

  @Post('sync/rounds/:number')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Importa jogos e scouts de uma rodada',
    description:
      'O mesmo que POST v1/internal/ingest/rounds/:number. Recalcula os pontos das ligas se a rodada já travou. 409 SYNC_RUNNING se outra sincronização estiver rodando.',
  })
  @ApiParam({ name: 'number', type: Number, example: 12 })
  @ApiOkResponse({ type: RoundSyncResultDto })
  @ApiConflictResponse({ type: ApiErrorDto })
  @ApiBadGatewayResponse({ description: 'O provedor de dados falhou' })
  syncRound(
    @Param('number', ParseIntPipe, RoundPipe) number: number,
  ): Promise<RoundSyncResultDto> {
    return this.admin.syncRound(number);
  }

  @Post('rounds/tick')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Roda agora o ciclo das rodadas',
    description:
      'Trava, fecha e consolida o que já venceu, sem esperar o relógio (ROUNDS_CLOCK_MS). Não adianta nenhum horário.',
  })
  @ApiOkResponse({ type: RoundsTickResultDto })
  tick(): Promise<RoundsTickResultDto> {
    return this.rounds.tick();
  }

  @Post('rounds/:number/recompute')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Recalcula pontos, confrontos e classificação de uma rodada',
    description:
      'O mesmo que POST v1/internal/rounds/:number/recompute. Rodada ainda não travada ou já consolidada não muda.',
  })
  @ApiParam({ name: 'number', type: Number, example: 12 })
  @ApiOkResponse({ type: RoundProcessResultDto })
  recompute(
    @Param('number', ParseIntPipe, RoundPipe) number: number,
  ): Promise<RoundProcessResultDto> {
    return this.rounds.processRound(number);
  }

  @Post('replay/advance')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Replay: joga a próxima rodada',
    description:
      'Só com SEASON_REPLAY=true (403 REPLAY_DISABLED). O mesmo que POST v1/internal/replay/advance.',
  })
  @ApiOkResponse({ type: ReplayAdvanceResultDto })
  @ApiConflictResponse({ type: ApiErrorDto })
  replayAdvance(): Promise<ReplayAdvanceResultDto> {
    return this.replay.advance();
  }

  @Post('replay/reset')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Replay: reabre as rodadas a partir de `from`',
    description:
      'Só com SEASON_REPLAY=true (403 REPLAY_DISABLED). Recusa (409 REPLAY_ROUNDS_PLAYED) se alguma liga já jogou uma delas, então não apaga pontos de ninguém.',
  })
  @ApiBody({ type: AdminReplayResetDto })
  @ApiOkResponse({ type: ReplayResetResultDto })
  @ApiConflictResponse({ type: ApiErrorDto })
  replayReset(
    @Body(new ZodPipe(replayResetSchema))
    body: z.infer<typeof replayResetSchema>,
  ): Promise<ReplayResetResultDto> {
    return this.replay.reset(body.from);
  }
}
