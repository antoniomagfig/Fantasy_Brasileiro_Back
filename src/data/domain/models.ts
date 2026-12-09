import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MatchStatus, PlayerStatus, Position, Scout } from './enums.js';
import type { ScoutLine } from './enums.js';

/**
 * Ids são do provedor e vêm como texto, prefixados pelo nome dele
 * (ex.: "cartola:262"), para que dois provedores nunca colidam.
 */

export class Club {
  @ApiProperty({ example: 'cartola:262' })
  id: string;

  @ApiProperty({ example: 'Flamengo' })
  name: string;

  @ApiProperty({ example: 'FLA' })
  abbreviation: string;

  @ApiProperty({ example: 'flamengo' })
  slug: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example:
      'https://s3.glbimg.com/v1/AUTH_58d78b787ec34892b5aaa0c7a146155f/cartola_svg_119/escudo/30/04/38/0012c4f4e0-c3c8-4f1b-b4e7-ef0d3b0e5c3020230830043800',
    description: 'Escudo do clube, o maior tamanho que o provedor oferece',
  })
  badgeUrl: string | null;
}

export class Player {
  @ApiProperty({ example: 'cartola:39656' })
  id: string;

  @ApiProperty({ example: 'Alan Franco' })
  name: string;

  @ApiPropertyOptional({ example: 'Alan Steven Franco Palma' })
  fullName?: string;

  @ApiProperty({ example: 'cartola:282' })
  clubId: string;

  @ApiProperty({ enum: Position })
  position: Position;

  @ApiProperty({ enum: PlayerStatus })
  status: PlayerStatus;

  @ApiProperty({ description: 'Partidas disputadas na temporada', example: 30 })
  gamesPlayed: number;
}

export class Match {
  @ApiProperty({ example: 'cartola:346245' })
  id: string;

  @ApiProperty({ example: 38 })
  round: number;

  @ApiProperty({ example: 'cartola:262' })
  homeClubId: string;

  @ApiProperty({ example: 'cartola:315' })
  awayClubId: string;

  @ApiProperty({ nullable: true, type: Number, example: 2 })
  homeScore: number | null;

  @ApiProperty({ nullable: true, type: Number, example: 1 })
  awayScore: number | null;

  @ApiProperty({ example: '2026-12-03T00:30:00.000Z' })
  kickoff: string;

  @ApiProperty({ enum: MatchStatus })
  status: MatchStatus;

  @ApiPropertyOptional({ example: 'Maracanã' })
  venue?: string;
}

export class PlayerRoundStats {
  @ApiProperty({ example: 'cartola:39656' })
  playerId: string;

  @ApiProperty({ example: 'cartola:282' })
  clubId: string;

  @ApiProperty({ example: 38 })
  round: number;

  @ApiProperty({ enum: Position })
  position: Position;

  @ApiProperty({ description: 'Entrou em campo (pelo menos 1 minuto)' })
  played: boolean;

  @ApiProperty({
    description: 'Scouts da rodada no formato interno',
    type: 'object',
    additionalProperties: { type: 'number' },
    example: { [Scout.TACKLE]: 1, [Scout.YELLOW_CARD]: 1 },
  })
  scouts: ScoutLine;

  @ApiProperty({
    description:
      'Códigos do provedor que ainda não têm equivalente interno (para auditoria)',
    type: 'object',
    additionalProperties: { type: 'number' },
    example: {},
  })
  unmappedScouts: Record<string, number>;
}

export class RoundStatus {
  @ApiProperty({ example: 2026 })
  season: number;

  @ApiProperty({ example: 38 })
  currentRound: number;

  @ApiProperty({ description: 'Mercado aberto para escalação' })
  marketOpen: boolean;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Quando a rodada atual trava (ISO 8601)',
    example: '2026-12-03T00:29:00.000Z',
  })
  locksAt: string | null;

  @ApiProperty({ description: 'Temporada encerrada' })
  seasonOver: boolean;
}
