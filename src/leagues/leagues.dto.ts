import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { z } from 'zod';
import {
  DEFAULT_PICK_SECONDS,
  DEFAULT_ROSTER_SIZE,
  DEFAULT_TEAMS,
  isValidScoutPoints,
  MAX_PICK_SECONDS,
  MAX_ROSTER_SIZE,
  MAX_TEAMS,
  MIN_PICK_SECONDS,
  MIN_ROSTER_SIZE,
  MIN_TEAMS,
  ROUNDS_PER_SEASON,
} from './league-rules.js';

// ---------------------------------------------------------------------------
// Schemas (validação) e classes (Swagger) dos corpos
// ---------------------------------------------------------------------------

const leagueName = z.string().trim().min(3).max(40);
const teamName = z.string().trim().min(1).max(30);
const settingsFields = {
  size: z.number().int().min(MIN_TEAMS).max(MAX_TEAMS),
  startRound: z.number().int().min(1).max(ROUNDS_PER_SEASON),
  playoffFormat: z.enum(['semi', 'quarters']),
  pickSeconds: z.number().int().min(MIN_PICK_SECONDS).max(MAX_PICK_SECONDS),
  rosterSize: z.number().int().min(MIN_ROSTER_SIZE).max(MAX_ROSTER_SIZE),
  draftRoundBreak: z.boolean(),
};

export const createLeagueSchema = z.strictObject({
  name: leagueName,
  teamName: teamName.optional(),
  size: settingsFields.size.default(DEFAULT_TEAMS),
  startRound: settingsFields.startRound.optional(),
  playoffFormat: settingsFields.playoffFormat.default('semi'),
  pickSeconds: settingsFields.pickSeconds.default(DEFAULT_PICK_SECONDS),
  rosterSize: settingsFields.rosterSize.default(DEFAULT_ROSTER_SIZE),
  draftRoundBreak: settingsFields.draftRoundBreak.default(true),
});
export type CreateLeagueInput = z.infer<typeof createLeagueSchema>;

export const updateLeagueSchema = z
  .strictObject({
    name: leagueName.optional(),
    size: settingsFields.size.optional(),
    startRound: settingsFields.startRound.optional(),
    playoffFormat: settingsFields.playoffFormat.optional(),
    pickSeconds: settingsFields.pickSeconds.optional(),
    rosterSize: settingsFields.rosterSize.optional(),
    draftRoundBreak: settingsFields.draftRoundBreak.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'envie ao menos um campo');
export type UpdateLeagueInput = z.infer<typeof updateLeagueSchema>;

export const updateScoringSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        scoutCode: z.string().min(1).max(40),
        points: z
          .number()
          .refine(isValidScoutPoints, 'entre -10 e +10, com até 2 casas'),
      }),
    )
    .min(1)
    .refine(
      (items) => new Set(items.map((i) => i.scoutCode)).size === items.length,
      'scout repetido',
    ),
});
export type UpdateScoringInput = z.infer<typeof updateScoringSchema>;

export const joinLeagueSchema = z.strictObject({
  inviteCode: z.string().trim().min(6).max(20),
  teamName: teamName.optional(),
});
export type JoinLeagueInput = z.infer<typeof joinLeagueSchema>;

export const updateTeamSchema = z.strictObject({ name: teamName });

export const deleteLeagueSchema = z.strictObject({
  name: z.string().min(1).max(80),
});
export type DeleteLeagueInput = z.infer<typeof deleteLeagueSchema>;

export class DeleteLeagueDto {
  @ApiProperty({
    example: 'Liga dos Amigos',
    description:
      'Nome da liga digitado pelo comissário, para confirmar (maiúsculas e espaços nas pontas não importam)',
  })
  name: string;
}

export class CreateLeagueDto {
  @ApiProperty({ minLength: 3, maxLength: 40, example: 'Liga dos Amigos' })
  name: string;

  @ApiPropertyOptional({
    minLength: 1,
    maxLength: 30,
    example: 'Os Boleiros',
    description:
      'Nome do time do comissário. Sem ele, vale o nome do time padrão do perfil',
  })
  teamName?: string;

  @ApiPropertyOptional({
    minimum: MIN_TEAMS,
    maximum: MAX_TEAMS,
    default: DEFAULT_TEAMS,
  })
  size?: number;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: ROUNDS_PER_SEASON,
    description:
      'Rodada do Brasileirão em que a fase de liga começa. Padrão: a primeira ainda aberta.',
  })
  startRound?: number;

  @ApiPropertyOptional({
    enum: ['semi', 'quarters'],
    default: 'semi',
    description: 'quarters só com 8 times ou mais',
  })
  playoffFormat?: 'semi' | 'quarters';

  @ApiPropertyOptional({
    minimum: MIN_PICK_SECONDS,
    maximum: MAX_PICK_SECONDS,
    default: DEFAULT_PICK_SECONDS,
  })
  pickSeconds?: number;

  @ApiPropertyOptional({
    minimum: MIN_ROSTER_SIZE,
    maximum: MAX_ROSTER_SIZE,
    default: DEFAULT_ROSTER_SIZE,
    description:
      'Jogadores no elenco: 11 titulares + 4 a 7 reservas. É o número de escolhas de cada time no draft e o teto do elenco na free agency (contratações sem limite por rodada). Só muda antes do draft.',
  })
  rosterSize?: number;

  @ApiPropertyOptional({
    default: true,
    description:
      'Pausa no fim de cada rodada do draft: a próxima começa quando o comissário retoma ou quando todos marcam pronto. Pode mudar até no meio do draft.',
  })
  draftRoundBreak?: boolean;
}

export class UpdateLeagueDto {
  @ApiPropertyOptional({ minLength: 3, maxLength: 40 })
  name?: string;

  @ApiPropertyOptional({ minimum: MIN_TEAMS, maximum: MAX_TEAMS })
  size?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: ROUNDS_PER_SEASON })
  startRound?: number;

  @ApiPropertyOptional({ enum: ['semi', 'quarters'] })
  playoffFormat?: 'semi' | 'quarters';

  @ApiPropertyOptional({ minimum: MIN_PICK_SECONDS, maximum: MAX_PICK_SECONDS })
  pickSeconds?: number;

  @ApiPropertyOptional({
    minimum: MIN_ROSTER_SIZE,
    maximum: MAX_ROSTER_SIZE,
    description:
      'Jogadores no elenco: 11 titulares + 4 a 7 reservas. É o número de escolhas de cada time no draft e o teto do elenco na free agency (contratações sem limite por rodada). Só muda antes do draft.',
  })
  rosterSize?: number;

  @ApiPropertyOptional({
    default: true,
    description:
      'Pausa no fim de cada rodada do draft: a próxima começa quando o comissário retoma ou quando todos marcam pronto. Pode mudar até no meio do draft.',
  })
  draftRoundBreak?: boolean;
}

export class ScoringValueDto {
  @ApiProperty({ example: 'GOAL' })
  scoutCode: string;

  @ApiProperty({ minimum: -10, maximum: 10, example: 8 })
  points: number;
}

export class UpdateScoringDto {
  @ApiProperty({ type: [ScoringValueDto], minItems: 1 })
  items: ScoringValueDto[];
}

export class JoinLeagueDto {
  @ApiProperty({
    example: 'K7QM4ZPA',
    description: 'Convite da liga ou código de repasse de um time',
  })
  inviteCode: string;

  @ApiPropertyOptional({
    minLength: 1,
    maxLength: 30,
    example: 'Furacão do Bairro',
    description:
      'Sem ele, vale o nome do time padrão do perfil. Ignorado quando o código é de repasse (o time já tem nome)',
  })
  teamName?: string;
}

export class UpdateTeamDto {
  @ApiProperty({ minLength: 1, maxLength: 30 })
  name: string;
}

// ---------------------------------------------------------------------------
// Respostas
// ---------------------------------------------------------------------------

export class LeagueSettingsDto {
  @ApiProperty({ example: 10 })
  size: number;

  @ApiProperty({ example: 12 })
  startRound: number;

  @ApiProperty({
    description: 'Última rodada da liga (final do mata-mata)',
    example: 22,
  })
  endRound: number;

  @ApiProperty({ description: 'Rodadas da fase de liga', example: 9 })
  leaguePhaseRounds: number;

  @ApiProperty({ enum: ['semi', 'quarters'] })
  playoffFormat: 'semi' | 'quarters';

  @ApiProperty({ example: 30 })
  pickSeconds: number;

  @ApiProperty({
    minimum: MIN_ROSTER_SIZE,
    maximum: MAX_ROSTER_SIZE,
    example: 18,
    description:
      'Jogadores no elenco (11 titulares + reservas) e escolhas por time no draft',
  })
  rosterSize: number;

  @ApiProperty({ example: 7, description: 'Reservas: rosterSize - 11' })
  benchSize: number;

  @ApiProperty({
    description: 'Pausa no fim de cada rodada do draft',
  })
  draftRoundBreak: boolean;
}

export class TeamDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Os Boleiros' })
  name: string;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    type: String,
    description: 'Nulo = time abandonado',
  })
  ownerId: string | null;

  @ApiProperty({ nullable: true, type: String, example: 'Antonio' })
  ownerName: string | null;

  @ApiProperty({
    nullable: true,
    type: Number,
    description:
      'Posição na ordem do draft; preenchida desde o sorteio, que pode ser antes do início',
  })
  draftSlot: number | null;

  @ApiProperty({ description: 'Time do usuário que fez a requisição' })
  isMine: boolean;

  @ApiProperty({ description: 'Time do comissário' })
  isCommissioner: boolean;

  @ApiProperty({
    description:
      'Fora do mata-mata ou eliminado nele: elenco e escalação congelados',
  })
  eliminated: boolean;
}

export class LeagueDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Liga dos Amigos' })
  name: string;

  @ApiProperty({ example: 2026 })
  seasonYear: number;

  @ApiProperty({
    enum: ['setup', 'drafting', 'regular', 'playoffs', 'finished'],
  })
  status: string;

  @ApiProperty({ format: 'uuid' })
  commissionerId: string;

  @ApiProperty({ description: 'O usuário é o comissário' })
  isCommissioner: boolean;

  @ApiProperty({ example: 'K7QM4ZPA', description: 'Convite para novos times' })
  inviteCode: string;

  @ApiProperty({ type: LeagueSettingsDto })
  settings: LeagueSettingsDto;

  @ApiProperty({ type: [TeamDto] })
  teams: TeamDto[];

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    type: String,
    description: 'Vencedor da final; preenchido quando a liga termina',
  })
  championTeamId: string | null;

  @ApiProperty()
  createdAt: string;
}

export class ScoringItemDto {
  @ApiProperty({ example: 'GOAL' })
  scoutCode: string;

  @ApiProperty({ example: 'G' })
  shortCode: string;

  @ApiProperty({ example: 'Gol' })
  name: string;

  @ApiProperty({ example: 8 })
  points: number;

  @ApiProperty({ example: 8 })
  defaultPoints: number;

  @ApiProperty({
    enum: ['GOL', 'ZAG', 'LAT', 'MEI', 'ATA'],
    isArray: true,
    description: 'Posições que pontuam com este scout',
  })
  positions: string[];
}

export class InviteCodeDto {
  @ApiProperty({ example: 'K7QM4ZPA' })
  inviteCode: string;
}

export class HandoverDto {
  @ApiProperty({ format: 'uuid' })
  teamId: string;

  @ApiProperty({
    example: 'H3XW9RTB',
    description: 'Código de uso único; quem entrar com ele assume o time',
  })
  handoverCode: string;
}

export class JoinResultDto {
  @ApiProperty({ format: 'uuid' })
  leagueId: string;

  @ApiProperty({ format: 'uuid' })
  teamId: string;

  @ApiProperty({
    description: 'Entrou por repasse, assumindo um time existente',
  })
  tookOver: boolean;
}
