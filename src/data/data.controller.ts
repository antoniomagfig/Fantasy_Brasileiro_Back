import { Controller, Get, Inject, Param, ParseIntPipe } from '@nestjs/common';
import {
  ApiBadGatewayResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { Public } from '../auth/decorators.js';
import {
  Club,
  Match,
  Player,
  PlayerRoundStats,
  RoundStatus,
} from './domain/models.js';
import {
  FOOTBALL_DATA_PROVIDER,
  type FootballDataProvider,
} from './football-data-provider.js';
import { RoundPipe } from './round.pipe.js';

/**
 * Leitura direta do provedor, já no formato interno. Serve para
 * conferir o adaptador. O app lê os dados importados pelas rotas /v1.
 * Sem login, para facilitar a conferência em desenvolvimento.
 */
@ApiTags('data')
@Public()
@ApiBadGatewayResponse({ description: 'O provedor de dados falhou' })
@Controller('data')
export class DataController {
  constructor(
    @Inject(FOOTBALL_DATA_PROVIDER)
    private readonly provider: FootballDataProvider,
  ) {}

  @Get('status')
  @ApiOperation({ summary: 'Temporada, rodada atual e horário da trava' })
  @ApiOkResponse({ type: RoundStatus })
  status(): Promise<RoundStatus> {
    return this.provider.getRoundStatus();
  }

  @Get('clubs')
  @ApiOperation({ summary: 'Clubes da Série A' })
  @ApiOkResponse({ type: [Club] })
  clubs(): Promise<Club[]> {
    return this.provider.getClubs();
  }

  @Get('players')
  @ApiOperation({ summary: 'Jogadores (sem técnicos)' })
  @ApiOkResponse({ type: [Player] })
  players(): Promise<Player[]> {
    return this.provider.getPlayers();
  }

  @Get('rounds/:round/matches')
  @ApiOperation({ summary: 'Partidas da rodada' })
  @ApiParam({ name: 'round', type: Number, example: 38 })
  @ApiOkResponse({ type: [Match] })
  matches(@Param('round', ParseIntPipe, RoundPipe) round: number) {
    return this.provider.getMatches(round);
  }

  @Get('rounds/:round/stats')
  @ApiOperation({ summary: 'Scouts por jogador na rodada' })
  @ApiParam({ name: 'round', type: Number, example: 38 })
  @ApiOkResponse({ type: [PlayerRoundStats] })
  stats(@Param('round', ParseIntPipe, RoundPipe) round: number) {
    return this.provider.getRoundStats(round);
  }
}
