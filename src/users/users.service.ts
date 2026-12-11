import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { z } from 'zod';
import type { AuthUser } from '../auth/auth-user.js';
import type { Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Profile } from '../generated/prisma/client.js';
import type {
  MeDto,
  ProfileDto,
  PushTokenDto,
  pushTokenSchema,
  updateMeSchema,
} from './users.dto.js';

export const toProfileDto = (p: Profile): ProfileDto => ({
  id: p.id,
  displayName: p.displayName,
  defaultTeamName: p.defaultTeamName,
  avatarUrl: p.avatarUrl,
  timezone: p.timezone,
});

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * Perfil do usuário. O trigger do cadastro no Supabase Auth cria o
   * perfil; se faltar (conta criada antes da migração), cria aqui.
   */
  async ensureProfile(user: AuthUser): Promise<Profile> {
    const name = (
      user.signupName ||
      user.email?.split('@')[0] ||
      'Jogador'
    ).slice(0, 40);
    return this.prisma.db.profile.upsert({
      where: { id: user.id },
      create: {
        id: user.id,
        displayName: name,
        defaultTeamName: user.signupTeamName?.slice(0, 30) ?? null,
      },
      update: {},
    });
  }

  /**
   * Nome do time ao criar ou entrar numa liga sem mandar um: o padrão do
   * perfil, ou "Time de <nome>".
   */
  async teamNameFor(user: AuthUser, requested?: string): Promise<string> {
    if (requested) return requested;
    const profile = await this.ensureProfile(user);
    return (profile.defaultTeamName ?? `Time de ${profile.displayName}`).slice(
      0,
      30,
    );
  }

  async me(user: AuthUser): Promise<MeDto> {
    const profile = await this.ensureProfile(user);
    const leagues = await this.prisma.db.league.findMany({
      where: {
        OR: [
          { commissionerId: user.id },
          { teams: { some: { ownerId: user.id } } },
        ],
      },
      include: { teams: { where: { ownerId: user.id }, take: 1 } },
      orderBy: { createdAt: 'desc' },
    });
    return {
      profile: toProfileDto(profile),
      isAdmin: this.config
        .get('ADMIN_USER_IDS', { infer: true })
        .includes(user.id.toLowerCase()),
      leagues: leagues.map((l) => ({
        id: l.id,
        name: l.name,
        status: l.status,
        isCommissioner: l.commissionerId === user.id,
        teamId: l.teams[0]?.id ?? null,
        teamName: l.teams[0]?.name ?? null,
      })),
    };
  }

  async update(
    user: AuthUser,
    body: z.infer<typeof updateMeSchema>,
  ): Promise<ProfileDto> {
    await this.ensureProfile(user);
    const profile = await this.prisma.db.profile.update({
      where: { id: user.id },
      data: {
        displayName: body.displayName,
        defaultTeamName: body.defaultTeamName,
        avatarUrl: body.avatarUrl,
        timezone: body.timezone,
      },
    });
    return toProfileDto(profile);
  }

  /** Um token por aparelho: se outra pessoa logar no aparelho, ele muda de dono. */
  async registerPushToken(
    user: AuthUser,
    body: z.infer<typeof pushTokenSchema>,
  ): Promise<PushTokenDto> {
    await this.ensureProfile(user);
    const t = await this.prisma.db.pushToken.upsert({
      where: { expoToken: body.token },
      create: {
        userId: user.id,
        expoToken: body.token,
        platform: body.platform,
      },
      update: {
        userId: user.id,
        platform: body.platform,
        lastSeenAt: new Date(),
      },
    });
    return {
      token: t.expoToken,
      platform: t.platform,
      lastSeenAt: t.lastSeenAt.toISOString(),
    };
  }

  /** Idempotente: apagar um token que não existe não é erro. */
  async removePushToken(user: AuthUser, token: string): Promise<void> {
    await this.prisma.db.pushToken.deleteMany({
      where: { userId: user.id, expoToken: token },
    });
  }
}
