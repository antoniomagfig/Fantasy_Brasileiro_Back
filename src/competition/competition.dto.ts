import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { z } from 'zod';
import { POSITIONS } from '../draft/draft-rules.js';
import { FORMATIONS, type FormationCode } from '../sports/formations.js';
import { STARTERS } from './competition-rules.js';

const FORMATION_CODES = Object.keys(FORMATIONS) as FormationCode[];

// ---------------------------------------------------------------------------
// Corpos (Zod valida; a classe existe para o Swagger)
// ---------------------------------------------------------------------------

export const saveLineupSchema = z.strictObject({
  formation: z.enum(FORMATION_CODES as [FormationCode, ...FormationCode[]]),
  starters: z.array(z.uuid()).min(1).max(STARTERS),
  version: z.number().int().min(0),
});
export type SaveLineupInput = z.infer<typeof saveLineupSchema>;

export class SaveLineupDto {
  @ApiProperty({ enum: FORMATION_CODES, example: '4-3-3' })
  formation: FormationCode;

  @ApiProperty({
    type: [String],
    format: 'uuid',
    maxItems: STARTERS,
    description:
      'Titulares. Cada posição precisa ter o que a formação pede; só pode faltar quando o elenco não tem jogadores da posição (o buraco pontua 0). O resto do elenco vai para o banco.',
  })
  starters: string[];

  @ApiProperty({
    example: 3,
    description:
      'lineupVersion lida no GET. Se outra edição gravou antes, a resposta é 409 LINEUP_VERSION_CONFLICT e o app recarrega.',
  })
  version: number;
}

export const matchupsQuerySchema = z.strictObject({
  round: z.coerce.number().int().min(1).max(38).optional(),
});

// ---------------------------------------------------------------------------
// Respostas
// ---------------------------------------------------------------------------

export class RoundRefDto {
  @ApiProperty({ example: 12 }) number: number;
  @ApiProperty({
    enum: ['scheduled', 'locked', 'live', 'closed', 'settled'],
  })
  status: string;
  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Início do primeiro jogo não adiado: a escalação trava aqui',
  })
  locksAt: string | null;
}

export class LineupPlayerDto {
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
  @ApiProperty({
    enum: ['active', 'doubtful', 'injured', 'suspended', 'left'],
  })
  status: string;
}

export class LineupDto {
  @ApiProperty({ format: 'uuid' }) teamId: string;
  @ApiProperty({ format: 'uuid' }) leagueId: string;
  @ApiProperty({ enum: FORMATION_CODES }) formation: FormationCode;
  @ApiProperty({ description: 'Mande de volta no PUT' }) lineupVersion: number;
  @ApiProperty({
    description: 'O dono pode editar agora (rodada aberta, liga em andamento)',
  })
  editable: boolean;
  @ApiPropertyOptional({
    enum: ['ROUND_LOCKED', 'LEAGUE_NOT_ACTIVE', 'TEAM_FROZEN'],
    description: 'Por que não dá para editar',
  })
  lockedReason?: string;
  @ApiProperty({
    type: RoundRefDto,
    nullable: true,
    description: 'Rodada para a qual a escalação vale',
  })
  nextRound: RoundRefDto | null;
  @ApiProperty({ type: [LineupPlayerDto] }) starters: LineupPlayerDto[];
  @ApiProperty({ type: [LineupPlayerDto] }) bench: LineupPlayerDto[];
}

export class SubDto {
  @ApiProperty({ format: 'uuid', description: 'Titular que não jogou' })
  out: string;
  @ApiProperty({ format: 'uuid', description: 'Reserva que entrou' })
  in: string;
}

export class RoundPlayerDto extends LineupPlayerDto {
  @ApiProperty({ enum: ['starter', 'bench'] }) role: string;
  @ApiProperty({ example: 7.5 }) points: number;
  @ApiProperty({ description: 'Entrou em campo na rodada' }) played: boolean;
  @ApiProperty({
    description: 'Conta no total (titular que jogou ou reserva que entrou)',
  })
  counts: boolean;
  @ApiProperty({
    format: 'uuid',
    nullable: true,
    type: String,
    description: 'Reserva: titular que ele substituiu',
  })
  subbedInFor: string | null;
}

export class TeamRoundDto {
  @ApiProperty({ format: 'uuid' }) teamId: string;
  @ApiProperty({ example: 'Os Boleiros' }) teamName: string;
  @ApiProperty({ example: 12 }) round: number;
  @ApiProperty({ enum: FORMATION_CODES }) formation: FormationCode;
  @ApiProperty({ example: 54.3 }) points: number;
  @ApiProperty({
    enum: ['partial', 'final'],
    description: 'final depois do fechamento da rodada (com substituições)',
  })
  status: string;
  @ApiProperty({ type: [SubDto] }) subs: SubDto[];
  @ApiProperty({ type: [RoundPlayerDto] }) players: RoundPlayerDto[];
}

export class MatchupSideDto {
  @ApiProperty({ format: 'uuid' }) teamId: string;
  @ApiProperty({ example: 'Os Boleiros' }) teamName: string;
  @ApiProperty({ type: Number, nullable: true, example: 54.3 })
  points: number | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 1,
    description:
      'Mata-mata: posição na classificação da fase de liga (empate avança o menor). Nulo na fase de liga.',
  })
  seed: number | null;
}

export class MatchupDto {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ example: 12 }) round: number;
  @ApiProperty({ enum: ['league', 'quarter', 'semi', 'final'] })
  stage: string;
  @ApiProperty({
    enum: ['scheduled', 'live', 'final'],
    description: 'live da trava ao fechamento da rodada',
  })
  status: string;
  @ApiProperty({ type: MatchupSideDto }) home: MatchupSideDto;
  @ApiProperty({
    type: MatchupSideDto,
    nullable: true,
    description: 'null = folga do mandante',
  })
  away: MatchupSideDto | null;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Mata-mata: posição na chave da fase; vencedores de 2k-1 e 2k se enfrentam no slot k da fase seguinte',
  })
  bracketSlot: number | null;
  @ApiProperty({
    format: 'uuid',
    nullable: true,
    type: String,
    description:
      'null antes do fim, e na fase de liga em empate ou folga. No mata-mata o empate vai para a melhor campanha.',
  })
  winnerTeamId: string | null;
}

export class PlayoffStageDto {
  @ApiProperty({ enum: ['quarter', 'semi', 'final'] })
  stage: string;
  @ApiProperty({
    type: Number,
    nullable: true,
    example: 10,
    description:
      'Rodada do Brasileirão da fase; null até a tabela da fase de liga existir',
  })
  round: number | null;
  @ApiProperty({
    type: [MatchupDto],
    description: 'Vazia até a fase anterior (ou a fase de liga) terminar',
  })
  matchups: MatchupDto[];
}

export class PlayoffsDto {
  @ApiProperty({ enum: ['semi', 'quarters'] })
  format: string;
  @ApiProperty({ example: 4, description: 'Times que vão ao mata-mata' })
  teams: number;
  @ApiProperty({
    enum: ['setup', 'drafting', 'regular', 'playoffs', 'finished'],
  })
  leagueStatus: string;
  @ApiProperty({ type: [PlayoffStageDto] })
  stages: PlayoffStageDto[];
  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  championTeamId: string | null;
}

export class MatchupDetailDto {
  @ApiProperty({ type: MatchupDto }) matchup: MatchupDto;
  @ApiProperty({
    type: TeamRoundDto,
    nullable: true,
    description: 'null antes da trava da rodada',
  })
  home: TeamRoundDto | null;
  @ApiProperty({ type: TeamRoundDto, nullable: true })
  away: TeamRoundDto | null;
}

export class StandingDto {
  @ApiProperty({ example: 1 }) position: number;
  @ApiProperty({ format: 'uuid' }) teamId: string;
  @ApiProperty({ example: 'Os Boleiros' }) teamName: string;
  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  ownerId: string | null;
  @ApiProperty() played: number;
  @ApiProperty() wins: number;
  @ApiProperty() draws: number;
  @ApiProperty() losses: number;
  @ApiProperty({ description: '3 por vitória' }) tablePoints: number;
  @ApiProperty({ example: 412.6 }) fantasyPoints: number;
  @ApiProperty({
    type: Number,
    nullable: true,
    description:
      'Posição no confronto direto entre times empatados em pontos e pontos fantasy',
  })
  h2hRank: number | null;
}

export class RoundProcessResultDto {
  @ApiProperty({ example: 12 }) round: number;
  @ApiProperty({
    enum: ['scheduled', 'locked', 'live', 'closed', 'settled'],
  })
  status: string;
  @ApiProperty({ description: 'Ligas recalculadas' }) leagues: number;
  @ApiProperty({ description: 'A rodada fechou nesta chamada' })
  closed: boolean;
}

export class RoundsTickResultDto {
  @ApiProperty({ type: [Number] }) locked: number[];
  @ApiProperty({ type: [Number] }) closed: number[];
  @ApiProperty({ type: [Number] }) settled: number[];
}

export class ReplayResetResultDto {
  @ApiProperty({ example: 2026 }) season: number;
  @ApiProperty({ example: 1 }) from: number;
  @ApiProperty({ description: 'Rodadas reabertas', example: 38 })
  reopened: number;
}

export class ReplayAdvanceResultDto {
  @ApiProperty({ example: 1 }) round: number;
  @ApiProperty({ description: 'A rodada travou nesta chamada' })
  locked: boolean;
  @ApiProperty({ description: 'A rodada fechou nesta chamada' })
  closed: boolean;
  @ApiProperty({
    enum: ['scheduled', 'locked', 'live', 'closed', 'settled'],
  })
  status: string;
  @ApiProperty({ description: 'Ligas pontuadas' }) leagues: number;
  @ApiProperty({ description: 'Scouts importados da rodada' })
  scoutRows: number;
  @ApiProperty({ type: [String] }) warnings: string[];
}

/** Só para documentar no Swagger os eventos dos canais league: e live:. */
export class CompetitionEventDocDto {
  @ApiProperty({
    enum: [
      'round_locked',
      'round_closed',
      'scores_updated',
      'playoffs_updated',
      'league_finished',
    ],
    description:
      'round_locked, round_closed, playoffs_updated (chave do mata-mata mudou: recarregue /playoffs) e league_finished (championTeamId) no canal league:{league_id}; scores_updated no canal live:{league_id}.',
  })
  event: string;

  @ApiPropertyOptional({
    description:
      'round (número), status e, em scores_updated, os confrontos com placar.',
  })
  payload?: Record<string, unknown>;
}
