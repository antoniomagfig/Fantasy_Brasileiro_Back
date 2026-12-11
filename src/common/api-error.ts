import { HttpException, HttpStatus } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';

/**
 * Códigos legíveis que o app usa para mostrar a mensagem certa.
 * Novos códigos entram aqui.
 */
export const ERROR_CODES = [
  'VALIDATION',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'SEASON_NOT_SYNCED',
  'LEAGUE_NOT_IN_SETUP',
  'LEAGUE_FULL',
  'LEAGUE_FINISHED',
  'PHASE_NOT_ALLOWED',
  'ALREADY_IN_LEAGUE',
  'INVALID_INVITE',
  'SIZE_BELOW_TEAMS',
  'ROUNDS_DONT_FIT',
  'PLAYOFF_FORMAT_NEEDS_8',
  'COMMISSIONER_CANNOT_LEAVE',
  'UNKNOWN_SCOUT',
  'START_ROUND_PASSED',
  'NO_OPEN_ROUND',
  'REPLAY_DISABLED',
  'REPLAY_ROUNDS_PLAYED',
  'AUTH_NOT_CONFIGURED',
  'NOT_ENOUGH_TEAMS',
  'DRAFT_ALREADY_STARTED',
  'DRAFT_NOT_LIVE',
  'DRAFT_NOT_PAUSED',
  'DRAFT_FINISHED',
  'ORDER_ALREADY_DRAWN',
  'ORDER_NOT_DRAWN',
  'SCHEDULE_IN_PAST',
  'NOT_ON_CLOCK',
  'NOT_YOUR_TURN',
  'PICK_EXPIRED',
  'PLAYER_TAKEN',
  'PLAYER_NOT_AVAILABLE',
  'FORMATION_IMPOSSIBLE',
  'INVALID_LINEUP',
  'LINEUP_VERSION_CONFLICT',
  'ROUND_LOCKED',
  'LEAGUE_NOT_ACTIVE',
  'TEAM_FROZEN',
  'WINDOW_CLOSED',
  'PLAYER_BLOCKED',
  'ROSTER_FULL',
  'NOT_ON_ROSTER',
  'TRADES_CLOSED',
  'TRADE_NOT_PENDING',
  'TRADE_INVALID',
  'CONFIRMATION_MISMATCH',
  'SYNC_RUNNING',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export class ApiErrorDto {
  @ApiProperty({ example: 409 })
  statusCode: number;

  @ApiProperty({ enum: ERROR_CODES, example: 'LEAGUE_FULL' })
  code: ErrorCode;

  @ApiProperty({ example: 'A liga já tem todos os times' })
  message: string;

  @ApiProperty({
    required: false,
    description: 'Detalhes de validação, quando houver',
    type: 'array',
    items: { type: 'object' },
  })
  details?: unknown[];
}

/** Erro com código legível para o app. */
export class ApiError extends HttpException {
  constructor(
    status: HttpStatus,
    readonly code: ErrorCode,
    message: string,
    details?: unknown[],
  ) {
    super({ statusCode: status, code, message, details }, status);
  }

  static notFound(message: string): ApiError {
    return new ApiError(HttpStatus.NOT_FOUND, 'NOT_FOUND', message);
  }

  static forbidden(message: string): ApiError {
    return new ApiError(HttpStatus.FORBIDDEN, 'FORBIDDEN', message);
  }

  static conflict(code: ErrorCode, message: string): ApiError {
    return new ApiError(HttpStatus.CONFLICT, code, message);
  }
}
