import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { DataController } from './data.controller.js';
import { FOOTBALL_DATA_PROVIDER } from './football-data-provider.js';
import type { FootballDataProvider } from './football-data-provider.js';
import { CartolaClient } from './providers/cartola/cartola.client.js';
import { CartolaProvider } from './providers/cartola/cartola.provider.js';

/**
 * Módulo de dados de futebol. O resto do app injeta FOOTBALL_DATA_PROVIDER
 * e não sabe qual provedor está por trás. Para adicionar um provedor:
 * implemente FootballDataProvider, registre a classe aqui e inclua o
 * nome em DATA_PROVIDERS (src/config/env.ts).
 */
@Module({
  controllers: [DataController],
  providers: [
    CartolaClient,
    CartolaProvider,
    {
      provide: FOOTBALL_DATA_PROVIDER,
      inject: [ConfigService, CartolaProvider],
      useFactory: (
        config: ConfigService<Env, true>,
        cartola: CartolaProvider,
      ): FootballDataProvider => {
        const name = config.get('DATA_PROVIDER', { infer: true });
        switch (name) {
          case 'cartola':
            return cartola;
          default:
            throw new Error(`Provedor de dados desconhecido: ${String(name)}`);
        }
      },
    },
  ],
  exports: [FOOTBALL_DATA_PROVIDER],
})
export class DataModule {}
