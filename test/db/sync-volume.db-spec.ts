import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import { FOOTBALL_DATA_PROVIDER } from '../../src/data/football-data-provider.js';
import { SyncService } from '../../src/sports/sync.service.js';
import { connect, testDatabaseUrl } from './helpers.js';
import { VolumeProvider } from './volume-provider.js';

/** Latência simulada por consulta, como pelo pooler do Supabase. */
const LATENCY_MS = 25;

/**
 * Sincronização com o volume de uma temporada real, com latência em cada
 * consulta. A versão anterior fazia uma consulta por linha numa transação
 * só e estourava os 120 s do Prisma contra o Supabase (P2028); aqui o
 * número de consultas tem que ficar fixo, seja qual for o volume.
 */
describe('sincronização com volume real e banco remoto', () => {
  let app: INestApplication;
  let sync: SyncService;
  let db: pg.Client;
  const provider = new VolumeProvider();
  let queries = 0;

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl();
    delete process.env.SYNC_CRON;
    // Relógios do draft e das rodadas desligados: eles rodam no mesmo
    // processo e, com drafts ao vivo deixados por outros arquivos no banco
    // compartilhado, faziam escolhas automáticas durante a medição. As
    // consultas deles entravam na conta e o limite estourava (189 e 197 no
    // CI) sem nenhuma consulta a mais da sincronização. Aqui só a
    // sincronização é medida.
    process.env.DRAFT_CLOCK_MS = '0';
    process.env.ROUNDS_CLOCK_MS = '0';
    const { AppModule } = await import('../../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(FOOTBALL_DATA_PROVIDER)
      .useValue(provider)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
    sync = app.get(SyncService);
    db = await connect();

    // Conta e atrasa toda consulta do app (o adaptador do Prisma usa pg).
    const original = Reflect.get(pg.Client.prototype, 'query') as (
      ...a: unknown[]
    ) => unknown;
    vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
      this: pg.Client,
      ...args: unknown[]
    ) {
      if (this !== db) queries++;
      const run = () => original.apply(this, args);
      if (this === db || typeof args.at(-1) === 'function')
        return run() as never;
      return new Promise((resolve) => setTimeout(resolve, LATENCY_MS)).then(
        run,
      ) as never;
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
    await db.end();
  });

  const measure = async <T>(fn: () => Promise<T>) => {
    queries = 0;
    const start = Date.now();
    const result = await fn();
    return { result, queries, ms: Date.now() - start };
  };

  const count = async (sql: string, params: unknown[] = []) =>
    Number((await db.query(sql, params)).rows[0].n);

  it('catálogo: 20 clubes, 800 jogadores e 380 partidas com poucas consultas', async () => {
    const { result, queries: q, ms } = await measure(() => sync.syncCatalog());
    expect(result).toMatchObject({
      season: 2031,
      clubs: { created: 20, updated: 0, skipped: 0 },
      players: { created: 800, updated: 0, skipped: 0 },
      matches: { created: 380, updated: 0, skipped: 0 },
      playersLeft: 0,
    });
    expect(result.rounds).toHaveLength(38);
    // Antes: mais de 2.000 consultas. Agora um número fixo por etapa.
    expect(q).toBeGreaterThan(0); // o contador funciona
    expect(q).toBeLessThan(60);
    expect(ms).toBeLessThan(15_000);
    process.stderr.write(`\ncatálogo: ${q} consultas em ${ms} ms\n`);

    const season = `(select id from seasons where year = 2031)`;
    expect(
      await count(`select count(*) n from players where season_id = ${season}`),
    ).toBe(800);
    expect(
      await count(
        `select count(*) n from provider_refs where provider = 'volume'`,
      ),
    ).toBe(1200);
    // Trava = primeiro jogo que vale; o adiado (das 18h) não conta.
    const { rows } = await db.query(
      `select locks_at from rounds where season_id = ${season} and number = 1`,
    );
    expect(rows[0].locks_at.toISOString()).toBe('2031-04-05T19:00:00.000Z');
  });

  it('rodar de novo atualiza sem duplicar', async () => {
    const { result, queries: q } = await measure(() => sync.syncCatalog());
    expect(result).toMatchObject({
      clubs: { created: 0, updated: 20 },
      players: { created: 0, updated: 800 },
      matches: { created: 0, updated: 380 },
      playersLeft: 0,
    });
    expect(q).toBeLessThan(60);
    expect(
      await count(
        `select count(*) n from provider_refs where provider = 'volume'`,
      ),
    ).toBe(1200);
  });

  it('rodada: 440 participações e 1.320 scouts com poucas consultas', async () => {
    const { result, queries: q } = await measure(() => sync.syncRound(1));
    // 2 dos 20 clubes estão no jogo adiado; continuam valendo para a rodada.
    expect(result).toMatchObject({
      round: 1,
      appearances: 440,
      scoutRows: 1320,
      skippedStats: 0,
      matches: { created: 0, updated: 10 },
    });
    expect(q).toBeLessThan(30);
    process.stderr.write(`\nrodada: ${q} consultas\n`);
    const round1 = `(select m.id from matches m join rounds r on r.id = m.round_id
                      join seasons s on s.id = r.season_id where s.year = 2031 and r.number = 1)`;
    expect(
      await count(
        `select count(*) n from player_match_scouts where match_id in ${round1}`,
      ),
    ).toBe(1320);
    expect(
      await count(
        `select count(*) n from player_match_appearances where match_id in ${round1} and played`,
      ),
    ).toBe(280);
  });

  it('correção de scout apaga o que o provedor não manda mais', async () => {
    provider.scoutVersion = 2;
    const { result } = await measure(() => sync.syncRound(1));
    expect(result.scoutRows).toBe(880);
    const round1 = `(select m.id from matches m join rounds r on r.id = m.round_id
                      join seasons s on s.id = r.season_id where s.year = 2031 and r.number = 1)`;
    expect(
      await count(
        `select count(*) n from player_match_scouts where match_id in ${round1}`,
      ),
    ).toBe(880);
    provider.scoutVersion = 1;
  });

  it('jogador que some do provedor vira "left"', async () => {
    const full = provider.getPlayers.bind(provider);
    vi.spyOn(provider, 'getPlayers').mockImplementation(async () =>
      (await full()).slice(10),
    );
    const { result } = await measure(() => sync.syncCatalog());
    expect(result.playersLeft).toBe(10);
    expect(
      await count(
        `select count(*) n from players where status = 'left' and season_id = (select id from seasons where year = 2031)`,
      ),
    ).toBe(10);
  });

  it('intervalo de rodadas: uma de cada vez, com consultas por rodada fixas', async () => {
    const { result, queries: q } = await measure(() => sync.syncRounds(2, 6));
    expect(result).toMatchObject({ season: 2031, from: 2, to: 6, failed: [] });
    expect(result.rounds.map((r) => r.round)).toEqual([2, 3, 4, 5, 6]);
    expect(result.totals).toMatchObject({
      appearances: 2200,
      scoutRows: 6600,
      skippedStats: 0,
    });
    // Preparação + cerca de 20 por rodada, sem crescer com o volume.
    expect(q).toBeLessThan(10 + 5 * 25);
  });

  it('falha numa rodada não para as outras', async () => {
    const original = provider.getRoundStats.bind(provider);
    const spy = vi
      .spyOn(provider, 'getRoundStats')
      .mockImplementation((round) =>
        round === 8
          ? Promise.reject(new Error('provedor fora do ar'))
          : original(round),
      );
    const result = await sync.syncRounds(7, 9);
    spy.mockRestore();
    expect(result.rounds.map((r) => r.round)).toEqual([7, 9]);
    expect(result.failed).toEqual([
      { round: 8, message: 'provedor fora do ar' },
    ]);
    // Rodar de novo só a que falhou resolve (idempotente).
    const again = await sync.syncRounds(8, 8);
    expect(again.failed).toEqual([]);
    expect(again.totals.scoutRows).toBe(1320);
  });
});
