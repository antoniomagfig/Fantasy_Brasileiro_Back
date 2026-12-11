import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { AdminModule } from './admin/admin.module.js';
import { AuthModule } from './auth/auth.module.js';
import { PrismaErrorFilter } from './common/prisma-error.filter.js';
import { validateEnv } from './config/env.js';
import { DataModule } from './data/data.module.js';
import { ProviderErrorFilter } from './data/provider-error.filter.js';
import { CompetitionModule } from './competition/competition.module.js';
import { DraftModule } from './draft/draft.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthController } from './health/health.controller.js';
import { LeaguesModule } from './leagues/leagues.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { RosterModule } from './roster/roster.module.js';
import { SportsModule } from './sports/sports.module.js';
import { UsersModule } from './users/users.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
    }),
    ScheduleModule.forRoot(),
    DatabaseModule,
    AuthModule,
    DataModule,
    UsersModule,
    LeaguesModule,
    DraftModule,
    CompetitionModule,
    RosterModule,
    SportsModule,
    NotificationsModule,
    AdminModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: ProviderErrorFilter },
    { provide: APP_FILTER, useClass: PrismaErrorFilter },
  ],
})
export class AppModule {}
