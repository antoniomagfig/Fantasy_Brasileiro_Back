import 'dotenv/config';
import { defineConfig } from 'prisma/config';

/**
 * Configuração da CLI do Prisma (migrações e geração do cliente).
 *
 * A CLI usa DIRECT_URL (pooler em modo sessão, porta 5432): migrações não
 * funcionam no modo transação. O app em execução usa DATABASE_URL (pooler
 * em modo transação, porta 6543), via src/database/prisma.service.ts.
 *
 * `prisma generate` não precisa de banco, por isso a URL pode faltar.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    url: process.env.DIRECT_URL ?? process.env.DATABASE_URL ?? '',
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL,
  },
});
