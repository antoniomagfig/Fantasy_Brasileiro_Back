import { randomUUID } from 'node:crypto';
import pg from 'pg';

export const testDatabaseUrl = (): string => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL ausente');
  return url;
};

/** Conexão como dono das tabelas (o mesmo papel que o NestJS usa). */
export async function connect(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: testDatabaseUrl() });
  await client.connect();
  return client;
}

/** Cria um usuário no "Supabase Auth"; o trigger cria o perfil. */
export async function createAuthUser(
  db: pg.Client,
  name: string,
  id: string = randomUUID(),
): Promise<string> {
  await db.query(
    `insert into auth.users (id, email, raw_user_meta_data)
     values ($1, $2, jsonb_build_object('name', $3::text))`,
    [id, `${name.toLowerCase()}-${id.slice(0, 6)}@example.com`, name],
  );
  return id;
}

/**
 * Roda fn como o app: papel authenticated com o JWT do usuário (ou anon
 * quando userId é null), numa transação desfeita no fim.
 */
export async function asUser<T>(
  db: pg.Client,
  userId: string | null,
  fn: () => Promise<T>,
  topic?: string,
): Promise<T> {
  await db.query('begin');
  try {
    await db.query(`set local role ${userId ? 'authenticated' : 'anon'}`);
    if (userId) {
      await db.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: userId, role: 'authenticated' }),
      ]);
    }
    if (topic) {
      await db.query(`select set_config('realtime.topic', $1, true)`, [topic]);
    }
    return await fn();
  } finally {
    await db.query('rollback');
  }
}

/** Espera um erro do Postgres com o código dado (23505, 23514, 42501...). */
export async function expectPgError(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  try {
    await promise;
  } catch (err) {
    expect((err as { code?: string }).code).toBe(code);
    return;
  }
  throw new Error(`Esperava erro ${code}, mas a consulta passou`);
}

export interface Fixture {
  seasonId: string;
  roundIds: string[];
  clubId: string;
  playerIds: string[];
}

/** Temporada mínima: 38 rodadas, 1 clube e alguns jogadores. */
export async function seedSports(
  db: pg.Client,
  players = 20,
): Promise<Fixture> {
  // Um ano só desta temporada: longe de 2026 (fixtures do Cartola) e de
  // 2031 (provedor de volume), e ainda sem uso no banco. Duas chamadas no
  // mesmo ano dividiriam clubes e jogadores entre testes.
  const {
    rows: [free],
  } = await db.query<{ year: number }>(
    `select y as year from generate_series(2040, 2100) y
      where not exists (select 1 from seasons s where s.year = y)
      order by random() limit 1`,
  );
  const year = free!.year;
  const {
    rows: [season],
  } = await db.query<{ id: string }>(
    `insert into seasons (year, provider) values ($1, 'test')
     on conflict (year) do update set provider = 'test' returning id`,
    [year],
  );
  const { rows: rounds } = await db.query<{ id: string }>(
    `insert into rounds (season_id, number)
     select $1, n from generate_series(1, 38) n
     on conflict (season_id, number) do update set number = excluded.number
     returning id`,
    [season!.id],
  );
  const {
    rows: [club],
  } = await db.query<{ id: string }>(
    `insert into clubs (season_id, name, short_name) values ($1, 'Teste FC', 'TFC') returning id`,
    [season!.id],
  );
  const { rows: playerRows } = await db.query<{ id: string }>(
    `insert into players (season_id, club_id, name, position)
     select $1, $2, 'Jogador ' || n,
            (array['GOL','ZAG','LAT','MEI','ATA'])[1 + n % 5]::player_position
       from generate_series(1, $3::int) n
     returning id`,
    [season!.id, club!.id, players],
  );
  return {
    seasonId: season!.id,
    roundIds: rounds.map((r) => r.id),
    clubId: club!.id,
    playerIds: playerRows.map((p) => p.id),
  };
}

let codeCounter = 0;
export const uniqueCode = (): string =>
  `T${Date.now().toString(36).toUpperCase().slice(-6)}${(codeCounter++).toString(36).toUpperCase()}`.slice(
    0,
    12,
  );

/** Liga com o comissário e um time para cada dono. */
export async function seedLeague(
  db: pg.Client,
  fx: Fixture,
  commissionerId: string,
  owners: string[],
  overrides: { size?: number; status?: string } = {},
): Promise<{ leagueId: string; teamIds: string[] }> {
  const {
    rows: [league],
  } = await db.query<{ id: string }>(
    `insert into leagues (name, season_id, commissioner_id, size, start_round, invite_code, tiebreak_seed, status, updated_at)
     values ('Liga Teste', $1, $2, $3, 1, $4, 1, $5::league_status, now()) returning id`,
    [
      fx.seasonId,
      commissionerId,
      overrides.size ?? 10,
      uniqueCode(),
      overrides.status ?? 'setup',
    ],
  );
  const teamIds: string[] = [];
  for (const [i, owner] of [commissionerId, ...owners].entries()) {
    const {
      rows: [team],
    } = await db.query<{ id: string }>(
      `insert into teams (league_id, owner_id, name, updated_at) values ($1, $2, $3, now()) returning id`,
      [league!.id, owner, `Time ${i + 1}`],
    );
    teamIds.push(team!.id);
  }
  return { leagueId: league!.id, teamIds };
}
