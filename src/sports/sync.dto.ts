import { ApiProperty } from '@nestjs/swagger';

export class EntityCountsDto {
  @ApiProperty() created: number;
  @ApiProperty() updated: number;
  @ApiProperty({
    description: 'Ignorados (ex.: clube ou jogador desconhecido)',
  })
  skipped: number;
}

export class CatalogSyncResultDto {
  @ApiProperty({ example: 2026 }) season: number;
  @ApiProperty({ example: 38 }) currentRound: number;
  @ApiProperty({ type: EntityCountsDto }) clubs: EntityCountsDto;
  @ApiProperty({ type: EntityCountsDto }) players: EntityCountsDto;
  @ApiProperty({
    description: 'Jogadores que saíram da lista do provedor e viraram "left"',
  })
  playersLeft: number;
  @ApiProperty({
    type: EntityCountsDto,
    description: 'Partidas de todas as rodadas importadas',
  })
  matches: EntityCountsDto;
  @ApiProperty({ type: [Number], description: 'Rodadas importadas' })
  rounds: number[];
}

export class RoundSyncResultDto {
  @ApiProperty({ example: 2026 }) season: number;
  @ApiProperty({ example: 38 }) round: number;
  @ApiProperty({ type: EntityCountsDto }) matches: EntityCountsDto;
  @ApiProperty({ description: 'Participações gravadas (jogador × partida)' })
  appearances: number;
  @ApiProperty({ description: 'Linhas de scout gravadas' })
  scoutRows: number;
  @ApiProperty({
    description: 'Estatísticas ignoradas (jogador ou partida desconhecidos)',
  })
  skippedStats: number;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Nova trava da rodada',
  })
  locksAt: string | null;
}
