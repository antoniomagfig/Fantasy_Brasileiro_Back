import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { z } from 'zod';
import {
  DEFAULT_ROSTER_SIZE,
  MAX_ROSTER_SIZE,
  MIN_ROSTER_SIZE,
} from '../leagues/league-rules.js';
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
      'Horário combinado para o draft, só informativo: o draft não começa sozinho, quem começa é o comissário. null desmarca.',
  })
  scheduledAt: string | null;
}

export const draftReadySchema = z.strictObject({ ready: z.boolean() });
export type DraftReadyInput = z.infer<typeof draftReadySchema>;

export class DraftReadyDto {
  @ApiProperty({ description: 'true = "Estou pronto"; false desfaz' })
  ready: boolean;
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

export class DraftLobbyTeamDto {
  @ApiProperty({ format: 'uuid' }) teamId: string;
  @ApiProperty({ example: 'Os Boleiros' }) teamName: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  ownerId: string | null;
  @ApiProperty({ nullable: true, type: String, example: 'Antonio' })
  ownerName: string | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'Posição na ordem; nula antes do sorteio',
  })
  draftSlot: number | null;
  @ApiProperty({ description: 'Time do comissário' })
  isCommissioner: boolean;
  @ApiProperty({
    description:
      'Marcou "Estou pronto". Só informativo: o draft começa na hora marcada ou pelo comissário, com ou sem todos prontos.',
  })
  ready: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  readyAt: string | null;
  @ApiProperty({
    description:
      'Escolha automática ligada (ou time sem dono). Antes do início, é o "topo simular o draft": com todos ligados o draft roda sozinho (simulated).',
  })
  autoDraft: boolean;
}

export class CurrentPickDto {
  @ApiProperty({ example: 13 }) pickNo: number;
  @ApiProperty({
    example: 2,
    description: `Rodada do draft (1 ao tamanho do elenco, ${MIN_ROSTER_SIZE} a ${MAX_ROSTER_SIZE})`,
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
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'Quando o cronômetro da vez começa. Até lá a sala anuncia a escolha anterior (cerca de 3 s); o time na vez já pode escolher. Nulo com o draft pausado.',
  })
  clockStartsAt: string | null;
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
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Escudo do clube (URL do provedor; só para desenvolvimento)',
  })
  clubBadgeUrl: string | null;
  @ApiProperty({ enum: ['user', 'auto'] }) madeBy: 'user' | 'auto';
  @ApiProperty({ format: 'date-time' }) pickedAt: string;
}

export class DraftStateDto {
  @ApiProperty({ format: 'uuid' }) leagueId: string;
  @ApiProperty({
    enum: DRAFT_STATES,
    description:
      'not_scheduled: sem horário marcado (mesmo com a ordem sorteada ou times prontos); scheduled: horário marcado, esperando o comissário começar; live; paused; done',
  })
  status: DraftState;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'Horário marcado pelo comissário. Só informativo: o draft não começa sozinho, só quando o comissário manda (POST .../draft/start).',
  })
  scheduledAt: string | null;
  @ApiProperty({
    description:
      'O horário marcado já passou e o draft ainda espera o comissário começar',
  })
  waitingForCommissioner: boolean;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  startedAt: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  finishedAt: string | null;
  @ApiProperty({ example: 30 }) pickSeconds: number;
  @ApiProperty({
    example: DEFAULT_ROSTER_SIZE,
    minimum: MIN_ROSTER_SIZE,
    maximum: MAX_ROSTER_SIZE,
    description: 'Escolhas por time = tamanho do elenco da liga',
  })
  rosterSize: number;
  @ApiProperty({
    example: 180,
    description: 'times × rosterSize (0 antes do início)',
  })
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
    enum: ['commissioner', 'no_players', 'round_break'],
    nullable: true,
    type: String,
    description:
      'Motivo da pausa: commissioner (pausou), no_players (sem jogador para a escolha automática) ou round_break (fim de rodada: a próxima começa quando o comissário retoma ou quando todos os times com dono marcam pronto em PUT teams/:id/draft-ready). Nulo fora da pausa.',
  })
  pauseReason: 'commissioner' | 'no_players' | 'round_break' | null;
  @ApiProperty({
    description:
      'A liga pausa o draft no fim de cada rodada (configuração draftRoundBreak)',
  })
  roundBreak: boolean;
  @ApiProperty({
    description:
      'Draft simulado: todos os times estão no automático. As escolhas saem sozinhas, uma a cada 1 a 2 s, pelos favoritos de cada um (depois o melhor disponível), sem anúncio de 3 s e sem pausa entre rodadas. Antes do início, diz se todos já toparam (o comissário ainda é quem começa). Basta um dono desligar a escolha automática para o ritmo normal voltar.',
  })
  simulated: boolean;
  @ApiProperty({
    format: 'date-time',
    description: 'Relógio do servidor, para o app corrigir o cronômetro',
  })
  serverNow: string;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description:
      'Quando a ordem foi sorteada (pelo comissário, ao marcar a data ou no início); nulo = ainda não sorteada',
  })
  orderDrawnAt: string | null;
  @ApiProperty({
    type: [DraftOrderItemDto],
    description:
      'Ordem sorteada (slot 1 a N; snake: rodadas pares voltam do N ao 1). Aparece desde o sorteio, antes do início; vazia enquanto não houver sorteio. Time que entra depois do sorteio vai para o fim; não muda depois do início.',
  })
  order: DraftOrderItemDto[];
  @ApiProperty({
    type: [DraftLobbyTeamDto],
    description:
      'Sala de espera: todos os times da liga (mesmo antes do sorteio), na ordem do draft quando houver, com o "Estou pronto". Quem está online não fica no servidor: o app usa Presence do Supabase Realtime no canal draft:{league_id} (track com o teamId).',
  })
  teams: DraftLobbyTeamDto[];
  @ApiProperty({ type: [DraftPickDto] }) picks: DraftPickDto[];
}

export class QueueItemDto {
  @ApiProperty({ example: 1 }) rank: number;
  @ApiProperty({ format: 'uuid' }) playerId: string;
  @ApiProperty({ example: 'Arrascaeta' }) name: string;
  @ApiProperty({ enum: POSITIONS }) position: string;
  @ApiProperty({ nullable: true, type: String, example: 'FLA' })
  clubShortName: string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Escudo do clube (URL do provedor; só para desenvolvimento)',
  })
  clubBadgeUrl: string | null;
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
      'draft_order_drawn',
      'draft_scheduled',
      'draft_ready_changed',
      'draft_started',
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
