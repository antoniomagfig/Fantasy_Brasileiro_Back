import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SchedulerRegistry } from '@nestjs/schedule';
import { CronJob } from 'cron';
import type { Env } from '../config/env.js';
import {
  FOOTBALL_DATA_PROVIDER,
  type FootballDataProvider,
} from '../data/football-data-provider.js';
import { PrismaService } from '../database/prisma.service.js';
import { SYNC_LOCK_KEY, SyncService } from './sync.service.js';

/**
 * Sincronização periódica (job "Calendário" do modelo), ligada por
 * SYNC_CRON. Com várias instâncias, o advisory lock deixa só uma rodar.
 */
@Injectable()
export class SyncScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(SyncScheduler.name);

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly registry: SchedulerRegistry,
    private readonly prisma: PrismaService,
    private readonly sync: SyncService,
    @Inject(FOOTBALL_DATA_PROVIDER)
    private readonly provider: FootballDataProvider,
  ) {}

  onApplicationBootstrap(): void {
    const cron = this.config.get('SYNC_CRON', { infer: true });
    if (!cron || !this.prisma.configured) return;
    const job = CronJob.from({
      cronTime: cron,
      onTick: () => void this.run(),
      timeZone: 'America/Sao_Paulo',
    });
    this.registry.addCronJob('sync', job);
    job.start();
    this.logger.log(`Sincronização agendada: ${cron}`);
  }

  async run(): Promise<void> {
    try {
      const ran = await this.prisma.withAdvisoryLock(
        SYNC_LOCK_KEY,
        async () => {
          await this.sync.syncCatalog();
          const { currentRound } = await this.provider.getRoundStatus();
          await this.sync.syncRound(currentRound);
          return true;
        },
      );
      if (!ran) this.logger.log('Outra instância já está sincronizando');
    } catch (err) {
      this.logger.error(
        `Sincronização falhou: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
