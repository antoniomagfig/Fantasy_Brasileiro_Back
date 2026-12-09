import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { PrismaService } from '../database/prisma.service.js';
import { lineupReminderPush } from './push-messages.js';
import { notify } from './notify.js';
import {
  ANDROID_CHANNEL,
  PUSH_SENDER,
  type PushMessage,
  type PushSender,
} from './expo-push.client.js';

/** Linhas por volta (uma requisição da Expo leva até 100 mensagens). */
const BATCH = 100;
/** Tentativas por notificação antes de desistir. */
export const MAX_ATTEMPTS = 3;
/** Uma linha pega por um envio que não terminou volta para a fila depois disso. */
const CLAIM_TIMEOUT = '1 minute';
/** Linhas que já saíram da fila são apagadas depois disso. */
const KEEP_FOR = '7 days';
/** Notificações da central são apagadas depois disso. */
const NOTIFICATIONS_KEEP_FOR = '90 days';
/** Intervalo da procura por rodadas que pedem lembrete. */
const REMINDER_EVERY_MS = 60_000;

interface Claimed {
  id: string;
  user_id: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  expires_at: Date;
  attempts: number;
}

export interface PushTickResult {
  /** Notificações que a Expo aceitou (ao menos um aparelho). */
  sent: number;
  /** Notificações que falharam nesta volta (voltam para a fila ou desistem). */
  failed: number;
  /** Tokens apagados porque o aparelho não está mais registrado. */
  tokensRemoved: number;
  /** Rodadas que tiveram o lembrete de escalação enfileirado. */
  reminders: number[];
}

/**
 * Envia as notificações da fila (push_outbox) pela Expo e enfileira o
 * lembrete de escalação antes da trava de cada rodada.
 *
 * Tudo fora das transações dos eventos: se a Expo cair, só as notificações
 * atrasam (até MAX_ATTEMPTS tentativas, sem passar de expires_at). Com
 * várias instâncias, cada uma pega linhas diferentes (skip locked) e o
 * lembrete é marcado na rodada com um update atômico.
 */
@Injectable()
export class PushDispatcher
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(PushDispatcher.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<PushTickResult> | null = null;
  private lastReminderCheck = 0;
  private lastError: string | null = null;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly prisma: PrismaService,
    @Inject(PUSH_SENDER) private readonly sender: PushSender,
  ) {}

  onApplicationBootstrap(): void {
    const ms = this.config.get('PUSH_CLOCK_MS', { infer: true });
    if (!ms || !this.prisma.configured) return;
    this.timer = setInterval(() => void this.tick(), ms);
    this.timer.unref();
    this.logger.log(`Envio de push a cada ${ms} ms`);
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  /** Uma volta; se a anterior ainda roda, espera por ela. */
  tick(options: { reminders?: boolean } = {}): Promise<PushTickResult> {
    if (!this.running) {
      this.running = this.run(options).finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private async run(options: { reminders?: boolean }): Promise<PushTickResult> {
    const result: PushTickResult = {
      sent: 0,
      failed: 0,
      tokensRemoved: 0,
      reminders: [],
    };
    try {
      const now = Date.now();
      if (
        options.reminders ??
        now - this.lastReminderCheck >= REMINDER_EVERY_MS
      ) {
        this.lastReminderCheck = now;
        result.reminders = await this.enqueueLineupReminders();
        await this.pruneNotifications();
      }
      await this.sendPending(result);
      this.lastError = null;
    } catch (err) {
      // Sem a migração, ou banco fora: loga uma vez por mensagem diferente.
      const msg = err instanceof Error ? err.message : String(err);
      if (msg !== this.lastError) {
        this.logger.error(`Envio de push falhou: ${msg}`);
      }
      this.lastError = msg;
    }
    return result;
  }

  // -------------------------------------------------------------------------
  // Envio
  // -------------------------------------------------------------------------

  private async sendPending(result: PushTickResult): Promise<void> {
    const db = this.prisma.db;
    // Tira da fila o que venceu ou esgotou as tentativas, e apaga o antigo.
    await db.$executeRawUnsafe(`
      update public.push_outbox
         set sent_at = now(), last_error = coalesce(last_error, 'expirou')
       where sent_at is null
         and (expires_at <= now()
              or (attempts >= ${MAX_ATTEMPTS}
                  and claimed_at < now() - interval '${CLAIM_TIMEOUT}'))`);
    await db.$executeRawUnsafe(`
      delete from public.push_outbox
       where created_at < now() - interval '${KEEP_FOR}'`);

    const claimed = await db.$queryRawUnsafe<Claimed[]>(`
      update public.push_outbox o
         set claimed_at = now(), attempts = o.attempts + 1
       where o.id in (
         select id from public.push_outbox
          where sent_at is null
            and expires_at > now()
            and attempts < ${MAX_ATTEMPTS}
            and (claimed_at is null
                 or claimed_at < now() - interval '${CLAIM_TIMEOUT}')
          order by created_at
          limit ${BATCH}
          for update skip locked)
      returning o.id, o.user_id, o.title, o.body, o.data, o.expires_at,
                o.attempts`);
    if (claimed.length === 0) return;

    const tokens = await db.pushToken.findMany({
      where: { userId: { in: [...new Set(claimed.map((c) => c.user_id))] } },
      select: { userId: true, expoToken: true },
    });
    const byUser = new Map<string, string[]>();
    for (const t of tokens) {
      byUser.set(t.userId, [...(byUser.get(t.userId) ?? []), t.expoToken]);
    }

    const messages: PushMessage[] = [];
    const owner: Claimed[] = [];
    const noToken: string[] = [];
    for (const c of claimed) {
      const userTokens = byUser.get(c.user_id) ?? [];
      if (userTokens.length === 0) noToken.push(c.id);
      const ttl = Math.max(
        1,
        Math.floor((c.expires_at.getTime() - Date.now()) / 1000),
      );
      for (const to of userTokens) {
        messages.push({
          to,
          title: c.title,
          body: c.body,
          data: c.data,
          ttl,
          priority: 'high',
          sound: 'default',
          channelId: ANDROID_CHANNEL,
        });
        owner.push(c);
      }
    }
    if (noToken.length > 0) {
      await this.finish(noToken, 'sem token');
    }
    if (messages.length === 0) return;

    let tickets;
    try {
      tickets = await this.sender.send(messages);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Expo fora: ${msg}`);
      const ids = [...new Set(owner.map((c) => c.id))];
      // Volta para a fila (claimed_at nulo); a última tentativa desiste.
      await db.$executeRaw`
        update public.push_outbox
           set claimed_at = null, last_error = ${msg.slice(0, 500)},
               sent_at = case when attempts >= ${MAX_ATTEMPTS} then now() end
         where id = any(${ids}::uuid[])`;
      result.failed += ids.length;
      return;
    }

    const ok = new Set<string>();
    const errors = new Map<string, string>();
    const dead = new Set<string>();
    tickets.forEach((t, i) => {
      const c = owner[i]!;
      if (t.status === 'ok') {
        ok.add(c.id);
        return;
      }
      const code = t.details?.error ?? t.message;
      errors.set(c.id, code);
      if (t.details?.error === 'DeviceNotRegistered') {
        dead.add(messages[i]!.to);
      }
    });
    if (dead.size > 0) {
      const removed = await db.pushToken.deleteMany({
        where: { expoToken: { in: [...dead] } },
      });
      result.tokensRemoved += removed.count;
    }
    // Erro de ticket é do aparelho, não da Expo: tentar de novo não ajuda.
    const done = [...new Set(owner.map((c) => c.id))];
    for (const id of done) {
      await this.finish([id], ok.has(id) ? null : (errors.get(id) ?? null));
      if (ok.has(id)) result.sent++;
      else result.failed++;
    }
  }

  private async finish(ids: string[], error: string | null): Promise<void> {
    await this.prisma.db.$executeRaw`
      update public.push_outbox
         set sent_at = now(), claimed_at = null, last_error = ${error}
       where id = any(${ids}::uuid[])`;
  }

  /** Apaga da central as notificações com mais de 90 dias. */
  private async pruneNotifications(): Promise<void> {
    await this.prisma.db.$executeRawUnsafe(`
      delete from public.notifications
       where created_at < now() - interval '${NOTIFICATIONS_KEEP_FOR}'`);
  }

  // -------------------------------------------------------------------------
  // Lembrete de escalação
  // -------------------------------------------------------------------------

  /**
   * Rodadas que travam dentro de PUSH_LINEUP_REMINDER_MINUTES e ainda não
   * tiveram lembrete: marca a rodada e enfileira, na mesma transação, uma
   * notificação por dono de time com confronto nela (ligas em andamento,
   * time não eliminado). Quem está em várias ligas recebe uma só.
   */
  async enqueueLineupReminders(): Promise<number[]> {
    const minutes = this.config.get('PUSH_LINEUP_REMINDER_MINUTES', {
      infer: true,
    });
    if (!minutes) return [];
    return this.prisma.transaction(async (tx) => {
      const rounds = await tx.$queryRaw<
        { id: string; number: number; locks_at: Date }[]
      >`
        update public.rounds set lineup_reminder_at = now()
         where status = 'scheduled'
           and lineup_reminder_at is null
           and locks_at > now()
           and locks_at <= now() + ${minutes} * interval '1 minute'
        returning id, number, locks_at`;
      for (const round of rounds) {
        const rows = await tx.$queryRaw<
          {
            user_id: string;
            timezone: string;
            league_id: string;
            league_name: string;
          }[]
        >`
          select distinct p.id as user_id, p.timezone, l.id as league_id,
                 l.name as league_name
            from public.matchups m
            join public.teams t
              on t.id = m.home_team_id or t.id = m.away_team_id
            join public.leagues l on l.id = m.league_id
            join public.profiles p on p.id = t.owner_id
           where m.round_id = ${round.id}::uuid
             and t.eliminated_at is null
             and l.status in ('regular', 'playoffs')
           order by l.name`;
        const byUser = new Map<
          string,
          { timezone: string; leagues: { id: string; name: string }[] }
        >();
        for (const r of rows) {
          const u = byUser.get(r.user_id) ?? {
            timezone: r.timezone,
            leagues: [],
          };
          u.leagues.push({ id: r.league_id, name: r.league_name });
          byUser.set(r.user_id, u);
        }
        for (const [userId, u] of byUser) {
          await notify(
            tx,
            [userId],
            lineupReminderPush({
              roundNumber: round.number,
              locksAt: round.locks_at,
              timeZone: u.timezone,
              leagues: u.leagues,
            }),
            { pushUntil: round.locks_at },
          );
        }
      }
      return rounds.map((r) => r.number);
    }, 60_000);
  }
}
