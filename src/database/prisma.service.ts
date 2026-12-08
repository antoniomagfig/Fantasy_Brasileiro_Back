import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Env } from '../config/env.js';
import { Prisma, PrismaClient } from '../generated/prisma/client.js';

export type Tx = Prisma.TransactionClient;

/**
 * Cliente do Prisma com o adaptador do node-postgres, ligado em
 * DATABASE_URL (pooler do Supabase em modo transação). Conecta como o papel
 * dono das tabelas, que ignora a RLS: cada rota confere as permissões antes
 * de gravar.
 *
 * Sem DATABASE_URL o app sobe do mesmo jeito (saúde, Swagger e rotas de
 * dados do provedor funcionam) e as rotas que usam o banco respondem 503.
 */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private readonly client: PrismaClient | null;

  constructor(config: ConfigService<Env, true>) {
    const url = config.get('DATABASE_URL', { infer: true });
    this.client = url
      ? new PrismaClient({
          adapter: new PrismaPg({
            connectionString: withoutPrismaParams(url),
            max: config.get('DATABASE_POOL_MAX', { infer: true }),
          }),
        })
      : null;
    if (!url)
      this.logger.warn('DATABASE_URL ausente: rotas do banco darão 503');
  }

  get configured(): boolean {
    return this.client !== null;
  }

  /** O cliente; lança 503 se o banco não estiver configurado. */
  get db(): PrismaClient {
    if (!this.client) {
      throw new ServiceUnavailableException(
        'Banco de dados não configurado (DATABASE_URL)',
      );
    }
    return this.client;
  }

  /**
   * Transação interativa. Ações que mudam a liga travam a linha que manda
   * (select ... for update) logo no início, como descrito no modelo.
   */
  transaction<T>(fn: (tx: Tx) => Promise<T>, timeoutMs = 15_000): Promise<T> {
    return this.db.$transaction(fn, { maxWait: 5_000, timeout: timeoutMs });
  }

  /**
   * Roda fn só se conseguir o advisory lock da transação (outra instância
   * pode estar no mesmo job). Devolve null quando não conseguiu.
   */
  async withAdvisoryLock<T>(
    key: number,
    fn: () => Promise<T>,
    timeoutMs = 10 * 60_000,
  ): Promise<T | null> {
    // Lock de transação (xact) funciona também no pooler em modo transação,
    // onde um lock de sessão poderia ficar preso em outra conexão.
    return this.db.$transaction(
      async (tx) => {
        const [row] = await tx.$queryRaw<{ ok: boolean }[]>`
          select pg_try_advisory_xact_lock(${key}::bigint) as ok`;
        if (!row?.ok) return null;
        return fn();
      },
      { timeout: timeoutMs },
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.client?.$disconnect();
  }
}

/**
 * Tira os parâmetros que só o Prisma entende (pgbouncer, connection_limit...)
 * da URL antes de passá-la ao node-postgres.
 */
export function withoutPrismaParams(url: string): string {
  const parsed = new URL(url);
  for (const p of [
    'pgbouncer',
    'connection_limit',
    'pool_timeout',
    'schema',
    'statement_cache_size',
  ]) {
    parsed.searchParams.delete(p);
  }
  return parsed.toString();
}
