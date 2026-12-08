import { execFileSync } from 'node:child_process';
import pg from 'pg';

/**
 * Recria o banco de teste e aplica as migrações do Prisma, do mesmo jeito
 * que `prisma migrate deploy` faria no Supabase. Fora do Supabase, a
 * migração de RLS cria imitações mínimas de auth e realtime.
 */
export default async function setup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'Defina TEST_DATABASE_URL (ex.: postgresql://postgres:postgres@localhost:5432/fantasy_test)',
    );
  }
  const parsed = new URL(url);
  const dbName = parsed.pathname.slice(1);
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Por segurança, o banco de teste deve terminar em _test (veio "${dbName}")`,
    );
  }

  const admin = new URL(url);
  admin.pathname = '/postgres';
  const client = new pg.Client({ connectionString: admin.toString() });
  await client.connect();
  await client.query(`drop database if exists "${dbName}" with (force)`);
  await client.query(`create database "${dbName}"`);
  await client.end();

  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    env: { ...process.env, DIRECT_URL: url, DATABASE_URL: url },
    stdio: 'inherit',
  });
}
