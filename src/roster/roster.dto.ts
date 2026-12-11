import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { z } from 'zod';
import { POSITIONS } from '../draft/draft-rules.js';
import { PlayerDto } from '../sports/sports.dto.js';
import {
  FREE_AGENTS_MAX_PAGE,
  FREE_AGENTS_PAGE,
  MARKET_MODES,
  MAX_TRADE_SIDE,
} from './roster-rules.js';

// ---------------------------------------------------------------------------
// Corpos e consultas (Zod valida; a classe existe para o Swagger)
// ---------------------------------------------------------------------------

export const freeAgentsQuerySchema = z.strictObject({
  position: z.enum(POSITIONS).optional(),
  clubId: z.uuid().optional(),
  q: z.string().trim().min(2).max(50).optional(),
  sort: z.enum(['name', 'prevSeasonPoints', 'gamesPlayed']).default('name'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(FREE_AGENTS_MAX_PAGE)
    .default(FREE_AGENTS_PAGE),
  offset: z.coerce.number().int().min(0).default(0),
});
export type FreeAgentsQuery = z.infer<typeof freeAgentsQuerySchema>;

export const marketModeSchema = z.strictObject({
  mode: z.enum(MARKET_MODES),
});
export type MarketModeInput = z.infer<typeof marketModeSchema>;

export class MarketModeDto {
  @ApiProperty({ enum: MARKET_MODES })
  mode: 'auto' | 'open' | 'closed';
}

export const signSchema = z.strictObject({
  addPlayerId: z.uuid(),
  dropPlayerId: z.uuid().optional(),
});
export type SignInput = z.infer<typeof signSchema>;

export class SignDto {
  @ApiProperty({ format: 'uuid', description: 'Free agent a contratar' })
  addPlayerId: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Jogador do elenco a dispensar na mesma operação (obrigatório com o elenco cheio)',
  })
  dropPlayerId?: string;
}

export const dropSchema = z.strictObject({ playerId: z.uuid() });
export type DropInput = z.infer<typeof dropSchema>;

export class DropDto {
  @ApiProperty({ format: 'uuid', description: 'Jogador do elenco a dispensar' })
  playerId: string;
}

export const transactionsQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.iso.datetime({ offset: true }).optional(),
});
export type TransactionsQuery = z.infer<typeof transactionsQuerySchema>;

const side = z.array(z.uuid()).min(1).max(MAX_TRADE_SIDE);

export const proposeTradeSchema = z.strictObject({
  receiverTeamId: z.uuid(),
  give: side,
  get: side,
  message: z.string().trim().min(1).max(280).optional(),
});
export type ProposeTradeInput = z.infer<typeof proposeTradeSchema>;

export class ProposeTradeDto {
  @ApiProperty({ format: 'uuid', description: 'Time que recebe a proposta' })
  receiverTeamId: string;

  @ApiProperty({
    type: [String],
    format: 'uuid',
    minItems: 1,
    maxItems: MAX_TRADE_SIDE,
    description: 'Jogadores do seu elenco que você oferece',
  })
  give: string[];

  @ApiProperty({
    type: [String],
    format: 'uuid',
    minItems: 1,
    maxItems: MAX_TRADE_SIDE,
    description: 'Jogadores do outro elenco que você quer',
  })
  get: string[];

  @ApiPropertyOptional({ maxLength: 280 })
  message?: string;
}

export const TRADE_STATUSES = [
  'pending',
  'accepted',
  'rejected',
  'cancelled',
  'invalidated',
  'expired',
] as const;

export const tradesQuerySchema = z.strictObject({
  status: z.enum(TRADE_STATUSES).optional(),
});
export type TradesQuery = z.infer<typeof tradesQuerySchema>;

// ---------------------------------------------------------------------------
// Respostas
// ---------------------------------------------------------------------------

export class FreeAgencyWindowDto {
  @ApiProperty({ description: 'Dá para contratar e dispensar agora' })
  open: boolean;

  @ApiProperty({
    enum: [
      'COMMISSIONER_CLOSED',
      'ROUND_IN_PROGRESS',
      'NOT_OPEN_YET',
      'NO_OPEN_ROUND',
    ],
    nullable: true,
    type: String,
    description: 'Por que está fechada',
  })
  reason: string | null;

  @ApiProperty({
    enum: ['auto', 'open', 'closed'],
    description:
      'Modo escolhido pelo comissário: auto segue o calendário, open abre sem esperar o horário fixo, closed fecha até ele mudar',
  })
  mode: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Abertura no horário fixo depois do fechamento da rodada',
  })
  opensAt: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Fecha na trava da próxima rodada',
  })
  closesAt: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  serverNow: string;
}

export class FreeAgentDto extends PlayerDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'Seu time dispensou este jogador: só pode contratá-lo de novo depois disso',
  })
  blockedUntil: string | null;
}

export class FreeAgentPageDto {
  @ApiProperty({ type: FreeAgencyWindowDto }) window: FreeAgencyWindowDto;
  @ApiProperty({
    format: 'uuid',
    nullable: true,
    type: String,
    description: 'Seu time na liga (null para o comissário sem time)',
  })
  myTeamId: string | null;
  @ApiProperty({ example: 18 }) rosterSize: number;
  @ApiProperty({
    nullable: true,
    type: Number,
    example: 17,
    description: 'Jogadores no seu elenco',
  })
  myRosterCount: number | null;
  @ApiProperty({ type: [FreeAgentDto] }) items: FreeAgentDto[];
  @ApiProperty({ example: 420 }) total: number;
  @ApiProperty({ example: 50 }) limit: number;
  @ApiProperty({ example: 0 }) offset: number;
}

export class RosterPlayerRefDto {
  @ApiProperty({ format: 'uuid' }) playerId: string;
  @ApiProperty({ example: 'Arrascaeta' }) name: string;
  @ApiProperty({ enum: POSITIONS }) position: string;
  @ApiProperty({ nullable: true, type: String, example: 'FLA' })
  clubShortName: string | null;
}

export class RosterMoveResultDto {
  @ApiProperty({ format: 'uuid' }) teamId: string;
  @ApiProperty({ type: RosterPlayerRefDto, nullable: true })
  added: RosterPlayerRefDto | null;
  @ApiProperty({ type: RosterPlayerRefDto, nullable: true })
  dropped: RosterPlayerRefDto | null;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'O dispensado não volta para este time antes disso',
  })
  droppedBlockedUntil: string | null;
  @ApiProperty({ example: 18 }) rosterCount: number;
  @ApiProperty({ example: 18 }) rosterSize: number;
  @ApiProperty({
    description:
      'Nova versão da escalação (ajustada automaticamente); o app recarrega o GET da escalação',
  })
  lineupVersion: number;
}

export class TransactionDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({
    enum: ['draft', 'add', 'drop', 'trade_in', 'trade_out', 'commissioner'],
  })
  type: string;
  @ApiProperty({ format: 'uuid' }) teamId: string;
  @ApiProperty({ example: 'Os Boleiros' }) teamName: string;
  @ApiProperty({ type: RosterPlayerRefDto }) player: RosterPlayerRefDto;
  @ApiProperty({ nullable: true, type: Number, example: 12 })
  round: number | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  tradeId: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
}

export class TradeItemDto extends RosterPlayerRefDto {
  @ApiProperty({ format: 'uuid', description: 'Time que entrega o jogador' })
  fromTeamId: string;
}

export class TradeSideDto {
  @ApiProperty({ format: 'uuid' }) teamId: string;
  @ApiProperty({ example: 'Os Boleiros' }) teamName: string;
  @ApiProperty({
    type: [TradeItemDto],
    description: 'Jogadores que este time entrega',
  })
  gives: TradeItemDto[];
}

export class TradeDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) leagueId: string;
  @ApiProperty({ enum: TRADE_STATUSES }) status: string;
  @ApiProperty({ type: TradeSideDto }) proposer: TradeSideDto;
  @ApiProperty({ type: TradeSideDto }) receiver: TradeSideDto;
  @ApiProperty({ nullable: true, type: String }) message: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  respondedAt: string | null;
  @ApiProperty({
    enum: ['proposer', 'receiver', 'none'],
    description:
      'Seu lado: proposer pode cancelar, receiver pode aceitar ou recusar (enquanto pending)',
  })
  myRole: string;
}
