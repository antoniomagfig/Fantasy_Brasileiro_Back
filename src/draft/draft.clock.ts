import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { DraftService } from './draft.service.js';

/** Limite de ações por volta, para uma volta nunca prender o processo. */
const MAX_ACTIONS_PER_TICK = 200;

/**
 * Relógio do draft: a cada DRAFT_CLOCK_MS procura no banco escolhas com
 * prazo vencido. Não começa draft: o horário marcado é só informativo e
 * quem começa é o comissário.
 *
 * Não guarda estado em memória: o prazo está em drafts.pick_deadline. Se o
 * processo reiniciar no meio do draft, a primeira volta depois da subida
 * encontra a vez vencida e faz a escolha automática; a vez seguinte ganha o
 * tempo inteiro. Com várias instâncias, cada uma pega drafts diferentes
 * (for update skip locked).
 */
@Injectable()
export class DraftClock
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(DraftClock.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<number> | null = null;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly prisma: PrismaService,
    private readonly draft: DraftService,
  ) {}

  onApplicationBootstrap(): void {
    const ms = this.config.get('DRAFT_CLOCK_MS', { infer: true });
    if (!ms || !this.prisma.configured) return;
    this.timer = setInterval(() => void this.tick(), ms);
    this.timer.unref();
    this.logger.log(`Relógio do draft a cada ${ms} ms`);
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  /** Uma volta; se a anterior ainda roda, espera por ela. Devolve as ações. */
  tick(): Promise<number> {
    if (!this.running) {
      this.running = this.run().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private async run(): Promise<number> {
    let done = 0;
    try {
      while (done < MAX_ACTIONS_PER_TICK && (await this.draft.processDue())) {
        done++;
      }
    } catch (err) {
      this.logger.error(
        `Relógio do draft falhou: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return done;
  }
}
