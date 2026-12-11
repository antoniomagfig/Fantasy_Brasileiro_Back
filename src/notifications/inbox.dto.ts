import { ApiProperty } from '@nestjs/swagger';
import { z } from 'zod';
import type { NotificationKind } from './push-messages.js';

const KINDS: NotificationKind[] = [
  'draft_turn',
  'trade_received',
  'trade_accepted',
  'trade_rejected',
  'lineup_reminder',
  'draft_scheduled',
  'draft_started',
  'team_joined',
  'team_removed',
  'league_deleted',
  'market_changed',
];

export const listNotificationsSchema = z.strictObject({
  /** id da última notificação da página anterior. */
  before: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(30),
});
export type ListNotificationsQuery = z.infer<typeof listNotificationsSchema>;

export class NotificationDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ enum: KINDS, enumName: 'NotificationKind' })
  kind: NotificationKind;

  @ApiProperty({ example: 'Proposta de troca' })
  title: string;

  @ApiProperty({
    example: 'Os Boleiros oferece Hulk por Arrascaeta (Liga dos Amigos).',
  })
  body: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: '/liga/2b0c…?aba=mercado&mercado=trocas',
    description: 'Rota do app que a notificação abre (a mesma do push)',
  })
  url: string | null;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'Liga da notificação; null quando é geral (lembrete de várias ligas, liga excluída, time removido)',
  })
  leagueId: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'Liga dos Amigos' })
  leagueName: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  readAt: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;
}

export class NotificationPageDto {
  @ApiProperty({ type: [NotificationDto] })
  items: NotificationDto[];

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'Passe em before para a próxima página; null no fim',
  })
  nextBefore: string | null;

  @ApiProperty({ example: 3 })
  unread: number;
}

export class UnreadCountDto {
  @ApiProperty({ example: 3 })
  unread: number;
}
