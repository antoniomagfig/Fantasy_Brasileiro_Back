import { ApiProperty } from '@nestjs/swagger';
import { z } from 'zod';

export class RoundDto {
  @ApiProperty({ example: 12 }) number: number;
  @ApiProperty({ enum: ['scheduled', 'locked', 'live', 'closed', 'settled'] })
  status: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Início do primeiro jogo que vale',
  })
  locksAt: string | null;
  @ApiProperty({ nullable: true, type: String }) faOpensAt: string | null;
}

export class CurrentSeasonDto {
  @ApiProperty({ example: 2026 }) year: number;
  @ApiProperty({ example: 'cartola' }) provider: string;
  @ApiProperty({
    type: RoundDto,
    nullable: true,
    description:
      'Primeira rodada ainda não travada (nula com a temporada encerrada)',
  })
  nextRound: RoundDto | null;
  @ApiProperty({
    description: 'Hora do servidor, para o app corrigir o relógio',
  })
  serverNow: string;
  @ApiProperty({
    description:
      'Modo replay ligado (SEASON_REPLAY): calendário simulado, só em desenvolvimento',
  })
  replay: boolean;
}

export class ClubDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 'FLA' }) name: string;
  @ApiProperty({ example: 'FLA' }) shortName: string;
  @ApiProperty({ nullable: true, type: String, example: 'flamengo' }) slug:
    string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Escudo do clube (URL do provedor; só para desenvolvimento)',
  })
  badgeUrl: string | null;
}

export class PlayerDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 'Arrascaeta' }) name: string;
  @ApiProperty({ nullable: true, type: String }) fullName: string | null;
  @ApiProperty({ enum: ['GOL', 'ZAG', 'LAT', 'MEI', 'ATA'] }) position: string;
  @ApiProperty({ enum: ['active', 'doubtful', 'injured', 'suspended', 'left'] })
  status: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) clubId:
    string | null;
  @ApiProperty({ nullable: true, type: String, example: 'FLA' }) clubShortName:
    string | null;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Escudo do clube (URL do provedor; só para desenvolvimento)',
  })
  clubBadgeUrl: string | null;
  @ApiProperty({ example: 30 }) gamesPlayed: number;
  @ApiProperty({
    example: 182.4,
    description:
      'Pontos na temporada anterior (critério da escolha automática)',
  })
  prevSeasonPoints: number;
}

export class PlayerPageDto {
  @ApiProperty({ type: [PlayerDto] }) items: PlayerDto[];
  @ApiProperty({
    example: 812,
    description:
      'Total que bate com os filtros (não só a página). Peça a próxima página com offset += limit até offset >= total.',
  })
  total: number;
  @ApiProperty({ example: 50 }) limit: number;
  @ApiProperty({ example: 0 }) offset: number;
}

export class ScoutTypeDto {
  @ApiProperty({ example: 'GOAL' }) code: string;
  @ApiProperty({ example: 'G' }) shortCode: string;
  @ApiProperty({ example: 'Gol' }) name: string;
  @ApiProperty({ example: 8 }) defaultPoints: number;
  @ApiProperty({ enum: ['GOL', 'ZAG', 'LAT', 'MEI', 'ATA'], isArray: true })
  positions: string[];
}

export const playersQuerySchema = z.strictObject({
  position: z.enum(['GOL', 'ZAG', 'LAT', 'MEI', 'ATA']).optional(),
  clubId: z.uuid().optional(),
  q: z.string().trim().min(2).max(50).optional(),
  includeLeft: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  availableInLeague: z.uuid().optional(),
  sort: z.enum(['name', 'prevSeasonPoints', 'gamesPlayed']).default('name'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type PlayersQuery = z.infer<typeof playersQuerySchema>;
