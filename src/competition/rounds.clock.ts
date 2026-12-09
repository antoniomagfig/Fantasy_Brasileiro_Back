import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import type { RoundsTickResultDto } from './competition.dto.js';
import { ROUNDS_LOCK_KEY, RoundsService } from './rounds.service.js';

/**
 * Relógio das rodadas: a cada ROUNDS_CLOCK_MS trava as rodadas com
 * locks_at vencido, fecha as que terminaram e consolida as que passaram da
 * janela de correção. Sem estado em memória: tudo vem do banco. Com várias
 * instâncias, o advisory lock deixa só uma rodar a volta.
 */
@Injectable()
export class RoundsClock
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(RoundsClock.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<RoundsTickResultDto | null> | null = null;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly prisma: PrismaService,
    private readonly rounds: RoundsService,
  ) {}

  onApplicationBootstrap(): void {
    const ms = this.config.get('ROUNDS_CLOCK_MS', { infer: true });
    if (!ms || !this.prisma.configured) return;
    this.timer = setInterval(() => void this.tick(), ms);
    this.timer.unref();
    this.logger.log(`Relógio das rodadas a cada ${ms} ms`);
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  tick(): Promise<RoundsTickResultDto | null> {
    if (!this.running) {
      this.running = this.run().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private async run(): Promise<RoundsTickResultDto | null> {
    try {
      // Lock de transação (funciona no pooler em modo transação): só marca
      // quem está na volta; cada rodada usa a própria transação, travada
      // pela linha da rodada.
      return await this.prisma.withAdvisoryLock(ROUNDS_LOCK_KEY, () =>
        this.rounds.tick(),
      );
    } catch (err) {
      this.logger.error(
        `Relógio das rodadas falhou: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }
}
