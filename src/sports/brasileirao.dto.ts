import { ApiProperty } from '@nestjs/swagger';
import { z } from 'zod';
import { ROUNDS_PER_SEASON } from '../leagues/league-rules.js';

export const brasileiraoRoundQuerySchema = z.strictObject({
  number: z.coerce.number().int().min(1).max(ROUNDS_PER_SEASON).optional(),
  top: z.coerce.number().int().min(1).max(50).default(10),
});
export type BrasileiraoRoundQuery = z.infer<typeof brasileiraoRoundQuerySchema>;

export class ClubStandingDto {
  @ApiProperty({ example: 1 }) position: number;
  @ApiProperty({ format: 'uuid' }) clubId: string;
  @ApiProperty({ example: 'FLA' }) shortName: string;
  @ApiProperty({ nullable: true, type: String }) badgeUrl: string | null;
  @ApiProperty({ example: 10 }) played: number;
  @ApiProperty({ example: 22 }) points: number;
  @ApiProperty() wins: number;
  @ApiProperty() draws: number;
  @ApiProperty() losses: number;
  @ApiProperty() goalsFor: number;
  @ApiProperty() goalsAgainst: number;
  @ApiProperty() goalDiff: number;
  @ApiProperty({
    type: [String],
    enum: ['V', 'E', 'D'],
    description: 'Últimos 5 resultados, do mais antigo ao mais recente',
  })
  lastResults: ('V' | 'E' | 'D')[];
}

export class BrasileiraoStandingsDto {
  @ApiProperty({ example: 2026 }) year: number;
  @ApiProperty({
    description:
      'Só jogos encerrados contam. Desempate: pontos, vitórias, saldo, gols marcados (sem confronto direto nem cartões).',
    type: [ClubStandingDto],
  })
  table: ClubStandingDto[];
}

export class BrasileiraoMatchDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ nullable: true, type: String, format: 'date-time' })
  kickoffAt: string | null;
  @ApiProperty({ enum: ['scheduled', 'live', 'finished', 'postponed'] })
  status: string;
  @ApiProperty({ example: 'FLA' }) homeShortName: string;
  @ApiProperty({ nullable: true, type: String }) homeBadgeUrl: string | null;
  @ApiProperty({ nullable: true, type: Number }) homeScore: number | null;
  @ApiProperty({ example: 'PAL' }) awayShortName: string;
  @ApiProperty({ nullable: true, type: String }) awayBadgeUrl: string | null;
  @ApiProperty({ nullable: true, type: Number }) awayScore: number | null;
  @ApiProperty({ nullable: true, type: String }) venue: string | null;
}

export class TopPlayerScoutDto {
  @ApiProperty({ example: 'G' }) shortCode: string;
  @ApiProperty({ example: 1 }) qty: number;
}

export class TopPlayerDto {
  @ApiProperty({ format: 'uuid' }) playerId: string;
  @ApiProperty({ example: 'Arrascaeta' }) name: string;
  @ApiProperty({ enum: ['GOL', 'ZAG', 'LAT', 'MEI', 'ATA'] }) position: string;
  @ApiProperty({ nullable: true, type: String, example: 'FLA' })
  clubShortName: string | null;
  @ApiProperty({ nullable: true, type: String }) clubBadgeUrl: string | null;
  @ApiProperty({ example: 14.5, description: 'Pontos pela tabela padrão' })
  points: number;
  @ApiProperty({
    type: [TopPlayerScoutDto],
    description: 'Scouts que valem para a posição, na ordem da tabela',
  })
  scouts: TopPlayerScoutDto[];
}

export class BrasileiraoRoundDto {
  @ApiProperty({ example: 2026 }) year: number;
  @ApiProperty({ example: 12 }) number: number;
  @ApiProperty({ enum: ['scheduled', 'locked', 'live', 'closed', 'settled'] })
  status: string;
  @ApiProperty({ example: 38 }) lastRound: number;
  @ApiProperty({ type: [BrasileiraoMatchDto] })
  matches: BrasileiraoMatchDto[];
  @ApiProperty({
    type: [TopPlayerDto],
    description:
      'Quem mais pontuou na rodada pela tabela padrão (jogo adiado não conta)',
  })
  topPlayers: TopPlayerDto[];
}
