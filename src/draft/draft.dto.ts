import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { z } from 'zod';
import { ROSTER_SIZE } from '../leagues/league-rules.js';
import { MAX_QUEUE, POSITIONS } from './draft-rules.js';

// ---------------------------------------------------------------------------
// Corpos (Zod valida; a classe existe para o Swagger)
// ---------------------------------------------------------------------------

export const scheduleDraftSchema = z.strictObject({
  scheduledAt: z.iso.datetime({ offset: true }).nullable(),
});
export type ScheduleDraftInput = z.infer<typeof scheduleDraftSchema>;

export class ScheduleDraftDto {
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    example: '2026-12-20T20:00:00-03:00',
    description:
      'Quando o draft começa sozinho. null desmarca (o comissário ainda pode iniciar na mão).',
  })
  scheduledAt: string | null;
}

export const makePickSchema = z.strictObject({
  pickNo: z.number().int().min(1),
  playerId: z.uuid(),
});
export type MakePickInput = z.infer<typeof makePickSchema>;

export class MakePickDto {
  @ApiProperty({
    example: 1,
    description:
      'Número da escolha que o app acha que está na vez. Se a vez já passou, a resposta é NOT_ON_CLOCK.',
  })
  pickNo: number;

  @ApiProperty({ format: 'uuid' })
  playerId: string;
}

export const replaceQueueSchema = z.strictObject({
  playerIds: z
    .array(z.uuid())
    .max(MAX_QUEUE)
    .refine((ids) => new Set(ids).size === ids.length, 'jogador repetido'),
});
export type ReplaceQueueInput = z.infer<typeof replaceQueueSchema>;

export class ReplaceQueueDto {
  @ApiProperty({
    type: [String],
    format: 'uuid',
    maxItems: MAX_QUEUE,
    description:
      'Fila inteira, na ordem de preferência. Jogadores já escolhidos ou fora da Série A são descartados.',
  })
  playerIds: string[];
}

export const autoDraftSchema = z.strictObject({ enabled: z.boolean() });
export type AutoDraftInput = z.infer<typeof autoDraftSchema>;

export class AutoDraftDto {
  @ApiProperty({
    description:
      'Liga ou desliga o modo automático. Ligado, o time escolhe sozinho pela fila (ou pelos pontos da temporada anterior) assim que chega a vez.',
  })
  enabled: boolean;
}

// ---------------------------------------------------------------------------
// Respostas
// ---------------------------------------------------------------------------

export const DRAFT_STATES = [
  'not_scheduled',
  'scheduled',
  'live',
  'paused',
  'done',
] as const;
export type DraftState = (typeof DRAFT_STATES)[number];

export class DraftOrderItemDto {
  @ApiProperty({ example: 1, description: 'Posição sorteada (1 a N)' })
  slot: number;
  @ApiProperty({ format: 'uuid' }) teamId: string;
  @ApiProperty({ example: 'Os Boleiros' }) teamName: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  ownerId: string | null;
  @ApiProperty({
    description: 'Escolhe sozinho (modo automático ou abandonado)',
  })
  autoDraft: boolean;
}

export class CurrentPickDto {
  @ApiProperty({ example: 13 }) pickNo: number;
  @ApiProperty({
    example: 2,
    description: `Rodada do draft (1 a ${ROSTER_SIZE})`,
  })
  round: number;
  @ApiProperty({ format: 'uuid' }) teamId: string;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'Hora do servidor em que a vez expira; nulo com o draft pausado. Corrija pelo serverNow.',
  })
  deadline: string | null;
}

export class DraftPickDto {
  @ApiProperty({ example: 1 }) pickNo: number;
  @ApiProperty({ example: 1 }) round: number;
  @ApiProperty({ format: 'uuid' }) teamId: string;
  @ApiProperty({ format: 'uuid' }) playerId: string;
  @ApiProperty({ example: 'Arrascaeta' }) playerName: string;
  @ApiProperty({ enum: POSITIONS }) position: string;
  @ApiProperty({ nullable: true, type: String, example: 'FLA' })
  clubShortName: string | null;
  @ApiProperty({ enum: ['user', 'auto'] }) madeBy: 'user' | 'auto';
  @ApiProperty({ format: 'date-time' }) pickedAt: string;
}

export class DraftStateDto {
  @ApiProperty({ format: 'uuid' }) leagueId: string;
  @ApiProperty({ enum: DRAFT_STATES }) status: DraftState;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  scheduledAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  startedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  finishedAt: string | null;
  @ApiProperty({ example: 30 }) pickSeconds: number;
  @ApiProperty({ example: ROSTER_SIZE }) rosterSize: number;
  @ApiProperty({ example: 180, description: 'times × 18 (0 antes do início)' })
  totalPicks: number;
  @ApiProperty({ type: CurrentPickDto, nullable: true })
  currentPick: CurrentPickDto | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Tempo que sobrava na vez quando o draft foi pausado',
  })
  pausedRemainingMs: number | null;
  @ApiProperty({
    format: 'date-time',
    description: 'Relógio do servidor, para o app corrigir o cronômetro',
  })
  serverNow: string;
  @ApiProperty({
    type: [DraftOrderItemDto],
    description: 'Ordem sorteada; vazia antes do início',
  })
  order: DraftOrderItemDto[];
  @ApiProperty({ type: [DraftPickDto] }) picks: DraftPickDto[];
}

export class QueueItemDto {
  @ApiProperty({ example: 1 }) rank: number;
  @ApiProperty({ format: 'uuid' }) playerId: string;
  @ApiProperty({ example: 'Arrascaeta' }) name: string;
  @ApiProperty({ enum: POSITIONS }) position: string;
  @ApiProperty({ nullable: true, type: String, example: 'FLA' })
  clubShortName: string | null;
}

export class DraftQueueDto {
  @ApiProperty({ format: 'uuid' }) teamId: string;
  @ApiProperty() autoDraft: boolean;
  @ApiProperty({ type: [QueueItemDto] }) items: QueueItemDto[];
}

export class AutoDraftResultDto {
  @ApiProperty({ format: 'uuid' }) teamId: string;
  @ApiProperty() autoDraft: boolean;
}

/** Só para documentar no Swagger os eventos do canal draft:{league_id}. */
export class DraftEventDocDto {
  @ApiProperty({
    enum: [
      'draft_scheduled',
      'draft_started',
      'draft_start_failed',
      'pick_made',
      'auto_draft_changed',
      'draft_paused',
      'draft_resumed',
      'draft_finished',
    ],
  })
  event: string;

  @ApiPropertyOptional({
    description:
      'Todo evento leva leagueId, status, version (sobe a cada mudança do draft), serverNow e, quando houver, currentPick.',
  })
  payload?: Record<string, unknown>;
}
