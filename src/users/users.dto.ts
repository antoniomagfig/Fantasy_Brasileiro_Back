import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { z } from 'zod';

const isTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const updateMeSchema = z
  .strictObject({
    displayName: z.string().trim().min(1).max(40).optional(),
    defaultTeamName: z.string().trim().min(1).max(30).nullable().optional(),
    avatarUrl: z.url().max(500).nullable().optional(),
    timezone: z
      .string()
      .refine(isTimeZone, 'fuso horário desconhecido')
      .optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'envie ao menos um campo');

export const pushTokenSchema = z.strictObject({
  token: z.string().trim().min(1).max(200),
  platform: z.enum(['ios', 'android', 'web']),
});

export class ProfileDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Antonio' })
  displayName: string;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Os Boleiros',
    description:
      'Nome do time padrão: usado ao criar ou entrar numa liga sem mandar teamName',
  })
  defaultTeamName: string | null;

  @ApiProperty({ nullable: true, type: String })
  avatarUrl: string | null;

  @ApiProperty({ example: 'America/Sao_Paulo' })
  timezone: string;
}

export class MyLeagueDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'Liga dos Amigos' })
  name: string;

  @ApiProperty({
    enum: ['setup', 'drafting', 'regular', 'playoffs', 'finished'],
  })
  status: string;

  @ApiProperty({ description: 'O usuário é o comissário' })
  isCommissioner: boolean;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  teamId: string | null;

  @ApiProperty({ nullable: true, type: String, example: 'Os Boleiros' })
  teamName: string | null;
}

export class MeDto {
  @ApiProperty({ type: ProfileDto })
  profile: ProfileDto;

  @ApiProperty({
    description:
      'Admin da plataforma (ADMIN_USER_IDS): abre e fecha o mercado de todas as ligas',
  })
  isAdmin: boolean;

  @ApiProperty({ type: [MyLeagueDto] })
  leagues: MyLeagueDto[];
}

export class UpdateMeDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 40 })
  displayName?: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    minLength: 1,
    maxLength: 30,
    description: 'Nome do time padrão (null apaga)',
  })
  defaultTeamName?: string | null;

  @ApiPropertyOptional({ nullable: true, type: String, format: 'uri' })
  avatarUrl?: string | null;

  @ApiPropertyOptional({
    example: 'America/Sao_Paulo',
    description: 'Fuso IANA',
  })
  timezone?: string;
}

export class PushTokenBodyDto {
  @ApiProperty({ example: 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]' })
  token: string;

  @ApiProperty({ enum: ['ios', 'android', 'web'] })
  platform: 'ios' | 'android' | 'web';
}

export class PushTokenDto extends PushTokenBodyDto {
  @ApiProperty()
  lastSeenAt: string;
}
