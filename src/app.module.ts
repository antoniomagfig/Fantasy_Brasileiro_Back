import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER } from '@nestjs/core';
import { validateEnv } from './config/env.js';
import { DataModule } from './data/data.module.js';
import { ProviderErrorFilter } from './data/provider-error.filter.js';
import { HealthController } from './health/health.controller.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
    }),
    DataModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_FILTER, useClass: ProviderErrorFilter }],
})
export class AppModule {}
