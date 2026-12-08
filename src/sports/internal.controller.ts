import {
  Controller,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { Internal } from '../auth/decorators.js';
import { ApiErrorDto } from '../common/api-error.js';
import { RoundPipe } from '../data/round.pipe.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { z } from 'zod';
import {
  CatalogSyncResultDto,
  RoundsSyncResultDto,
  RoundSyncResultDto,
} from './sync.dto.js';
import { SyncService } from './sync.service.js';

const roundsQuerySchema = z
  .strictObject({
    from: z.coerce.number().int().min(1).max(38).default(1),
    to: z.coerce.number().int().min(1).max(38).optional(),
  })
  .refine((q) => q.to === undefined || q.from <= q.to, '"from" maior que "to"');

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

  @Post('ingest/rounds')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Importa jogos e scouts de um intervalo de rodadas',
    description:
      'Uma rodada de cada vez, cada uma com transações curtas, com log de progresso no servidor. Idempotente: rodadas que falharem voltam em `failed` e podem ser importadas de novo. Sem `to`, vai até a rodada atual do provedor. As 38 rodadas levam um ou dois minutos; se o cliente HTTP desistir antes, a importação continua no servidor (ou use `npm run sync:rounds`, que chama rodada a rodada).',
  })
  @ApiQuery({ name: 'from', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'to', required: false, type: Number, example: 38 })
  @ApiOkResponse({ type: RoundsSyncResultDto })
  rounds(
    @Query(new ZodPipe(roundsQuerySchema))
    query: z.infer<typeof roundsQuerySchema>,
  ): Promise<RoundsSyncResultDto> {
    return this.sync.syncRounds(query.from, query.to);
  }
}
