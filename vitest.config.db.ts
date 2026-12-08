import { defineConfig } from 'vitest/config';

/**
 * Testes contra um Postgres de verdade (migrações, restrições, RLS e rotas
 * que usam o banco). Exigem TEST_DATABASE_URL apontando para um banco cujo
 * nome termina em _test: ele é apagado e recriado a cada execução.
 */
export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['test/db/**/*.db-spec.ts'],
    globalSetup: ['./test/db/global-setup.ts'],
    // Os arquivos compartilham o mesmo banco.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
