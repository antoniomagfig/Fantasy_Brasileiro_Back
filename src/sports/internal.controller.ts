import {
  Controller,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
} from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Internal } from '../auth/decorators.js';
import { ApiErrorDto } from '../common/api-error.js';
import { RoundPipe } from '../data/round.pipe.js';
import { CatalogSyncResultDto, RoundSyncResultDto } from './sync.dto.js';
import { SyncService } from './sync.service.js';

/** Operação e jobs: exigem a chave de serviço no Authorization (Bearer). */
@ApiTags('internal')
@ApiBearerAuth()
@Internal()
@ApiForbiddenResponse({
  type: ApiErrorDto,
  description: 'Sem a chave de serviço',
})
@ApiBadGatewayResponse({ description: 'O provedor de dados falhou' })
@Controller('v1/internal')
export class InternalController {
  constructor(private readonly sync: SyncService) {}

  @Post('sync/catalog')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Importa temporada, clubes, jogadores e o calendário das 38 rodadas',
  })
  @ApiOkResponse({ type: CatalogSyncResultDto })
  catalog(): Promise<CatalogSyncResultDto> {
    return this.sync.syncCatalog();
  }

  @Post('ingest/rounds/:number')
  @HttpCode(200)
  @ApiOperation({ summary: 'Importa jogos e scouts de uma rodada' })
  @ApiParam({ name: 'number', type: Number, example: 38 })
  @ApiOkResponse({ type: RoundSyncResultDto })
  round(
    @Param('number', ParseIntPipe, RoundPipe) round: number,
  ): Promise<RoundSyncResultDto> {
    return this.sync.syncRound(round);
  }
}
