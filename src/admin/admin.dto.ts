import { ApiProperty } from '@nestjs/swagger';
import { FreeAgencyWindowDto } from '../roster/roster.dto.js';

export class AdminEnvironmentDto {
  @ApiProperty({ enum: ['development', 'test', 'production'] })
  nodeEnv: string;
  @ApiProperty({ example: 'cartola' }) dataProvider: string;
  @ApiProperty({ description: 'Modo replay (SEASON_REPLAY) ligado' })
  replay: boolean;
  @ApiProperty({ description: 'Swagger em /docs (SWAGGER_ENABLED)' })
  swagger: boolean;
  @ApiProperty({
    nullable: true,
    type: String,
    description:
      'Cron da sincronização automática (SYNC_CRON); null = desligada',
  })
  syncCron: string | null;
  @ApiProperty({
    description:
      'Chave de serviço configurada (as rotas /v1/internal funcionam). Só diz se existe, nunca o valor.',
  })
  serviceKeyConfigured: boolean;
  @ApiProperty({ description: 'Contas em ADMIN_USER_IDS' }) admins: number;
}

export class AdminClocksDto {
  @ApiProperty({ description: 'DRAFT_CLOCK_MS; 0 = desligado' })
  draftMs: number;
  @ApiProperty({ description: 'ROUNDS_CLOCK_MS; 0 = desligado' })
  roundsMs: number;
  @ApiProperty({ description: 'PUSH_CLOCK_MS; 0 = desligado' })
  pushMs: number;
  @ApiProperty({
    description: 'PUSH_LINEUP_REMINDER_MINUTES; 0 = sem lembrete',
  })
  lineupReminderMinutes: number;
}

export class AdminRoundDto {
  @ApiProperty({ example: 12 }) number: number;
  @ApiProperty({
    enum: ['scheduled', 'locked', 'live', 'closed', 'settled'],
  })
  status: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  locksAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  closedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  faOpensAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  settlesAt: string | null;
}

export class AdminRoundCountsDto {
  @ApiProperty() scheduled: number;
  @ApiProperty() locked: number;
  @ApiProperty() live: number;
  @ApiProperty() closed: number;
  @ApiProperty() settled: number;
}

export class AdminSeasonDto {
  @ApiProperty({ example: 2026 }) year: number;
  @ApiProperty({ example: 'cartola' }) provider: string;
  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Última vez que a sincronização mexeu na temporada',
  })
  updatedAt: string;
  @ApiProperty() clubs: number;
  @ApiProperty({ description: 'Jogadores ativos na lista do provedor' })
  players: number;
  @ApiProperty({ type: AdminRoundCountsDto }) rounds: AdminRoundCountsDto;
  @ApiProperty({
    type: AdminRoundDto,
    nullable: true,
    description: 'Rodada em andamento (travada ou ao vivo)',
  })
  current: AdminRoundDto | null;
  @ApiProperty({
    type: AdminRoundDto,
    nullable: true,
    description: 'Próxima rodada ainda não travada',
  })
  next: AdminRoundDto | null;
  @ApiProperty({
    type: AdminRoundDto,
    nullable: true,
    description: 'Última rodada fechada ou consolidada',
  })
  lastClosed: AdminRoundDto | null;
}

export class AdminLeagueCountsDto {
  @ApiProperty() setup: number;
  @ApiProperty() drafting: number;
  @ApiProperty() regular: number;
  @ApiProperty() playoffs: number;
  @ApiProperty() finished: number;
}

export class AdminPushDto {
  @ApiProperty({ description: 'Push na fila, ainda não enviados' })
  pending: number;
  @ApiProperty({ description: 'Push com erro nas últimas 24 h' })
  failedLastDay: number;
}

export class AdminOverviewDto {
  @ApiProperty({ type: String, format: 'date-time' }) serverNow: string;
  @ApiProperty({ type: AdminEnvironmentDto })
  environment: AdminEnvironmentDto;
  @ApiProperty({ type: AdminClocksDto }) clocks: AdminClocksDto;
  @ApiProperty({
    type: AdminSeasonDto,
    nullable: true,
    description: 'null se a temporada ainda não foi sincronizada',
  })
  season: AdminSeasonDto | null;
  @ApiProperty({
    type: FreeAgencyWindowDto,
    nullable: true,
    description: 'Estado do mercado; null sem temporada',
  })
  market: FreeAgencyWindowDto | null;
  @ApiProperty({ type: AdminLeagueCountsDto }) leagues: AdminLeagueCountsDto;
  @ApiProperty({ type: AdminPushDto }) push: AdminPushDto;
}

export class AdminReplayResetDto {
  @ApiProperty({ minimum: 1, maximum: 38, example: 1 }) from: number;
}
