import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SignJWT } from 'jose';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { DraftClock as DraftClockType } from '../../src/draft/draft.clock.js';
import { CARTOLA_ROUTES, cartolaFixture } from '../fixtures/cartola/index.js';
import {
  connect,
  createAuthUser,
  type Fixture,
  seedSports,
  testDatabaseUrl,
} from './helpers.js';

const JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';
const SERVICE_KEY = 'chave-de-servico-de-teste';

async function token(sub: string) {
  return new SignJWT({ role: 'authenticated' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

/**
 * Modo replay: uma temporada que já acabou (todas as rodadas consolidadas)
 * volta a ser jogável, do criar liga até o campeão.
 */
describe('modo replay (banco)', () => {
  let app: INestApplication<App>;
  let http: ReturnType<typeof request>;
  let db: pg.Client;
  let fx: Fixture;
  let clock: DraftClockType;
  const users: { id: string; auth: string }[] = [];
  const auth = (i: number) => ({ Authorization: `Bearer ${users[i]!.auth}` });
  const service = { Authorization: `Bearer ${SERVICE_KEY}` };
  const matchIds: string[] = [];
  let leagueId: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl();
    process.env.SUPABASE_JWT_SECRET = JWT_SECRET;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    process.env.DRAFT_CLOCK_MS = '0';
    process.env.ROUNDS_CLOCK_MS = '0';
    process.env.PUSH_CLOCK_MS = '0';
    process.env.SEASON_REPLAY = 'true';
    delete process.env.SUPABASE_URL;
    delete process.env.SYNC_CRON;
    vi.resetModules();
    const { AppModule } = await import('../../src/app.module.js');
    const { DraftClock } = await import('../../src/draft/draft.clock.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await app.init();
    http = request(app.getHttpServer());
    clock = app.get<DraftClockType>(DraftClock);
    db = await connect();
    for (let i = 0; i < 4; i++) {
      const id = await createAuthUser(db, `r${i}`);
      users.push({ id, auth: await token(id) });
    }

    // Temporada encerrada: a atual, com as 38 rodadas consolidadas e um
    // jogo terminado em cada uma das 5 primeiras.
    fx = await seedSports(db, 200);
    await db.query(
      `update players set prev_season_points = (random() * 200)::numeric(7,2)
        where season_id = $1`,
      [fx.seasonId],
    );
    await db.query('update seasons set is_current = false');
    await db.query('update seasons set is_current = true where id = $1', [
      fx.seasonId,
    ]);
    await db.query(
      `update rounds
          set status = 'settled',
              locks_at = now() - (40 - number) * interval '1 day',
              closed_at = now() - (39 - number) * interval '1 day',
              settles_at = now() - (37 - number) * interval '1 day'
        where season_id = $1`,
      [fx.seasonId],
    );
    const {
      rows: [rival],
    } = await db.query<{ id: string }>(
      `insert into clubs (season_id, name, short_name) values ($1, 'Rival FC', 'RIV') returning id`,
      [fx.seasonId],
    );
    for (let n = 1; n <= 5; n++) {
      const {
        rows: [m],
      } = await db.query<{ id: string }>(
        `insert into matches (season_id, round_id, home_club_id, away_club_id, kickoff_at, status)
         values ($1, $2, $3, $4, now() - (40 - $5::int) * interval '1 day', 'finished')
         returning id`,
        [fx.seasonId, fx.roundIds[n - 1], fx.clubId, rival!.id, n],
      );
      matchIds.push(m!.id);
    }
  }, 120_000);

  afterAll(async () => {
    vi.restoreAllMocks();
    delete process.env.SEASON_REPLAY;
    await app.close();
    await db.end();
  });

  it('temporada encerrada: criar liga explica que não há rodada aberta', async () => {
    await http
      .post('/v1/leagues')
      .set(auth(0))
      .send({ name: 'Liga Replay', teamName: 'Time 1', size: 4 })
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('NO_OPEN_ROUND'));
    const season = await http
      .get('/v1/seasons/current')
      .set(auth(0))
      .expect(200);
    expect(season.body).toMatchObject({ nextRound: null, replay: true });
    await http.post('/v1/internal/replay/advance').set(service).expect(409);
  });

  it('rotas do replay exigem a chave de serviço', async () => {
    await http.post('/v1/internal/replay/reset').set(auth(0)).expect(403);
  });

  it('reset reabre as rodadas sem horário de trava', async () => {
    const res = await http
      .post('/v1/internal/replay/reset')
      .set(service)
      .expect(200);
    expect(res.body).toMatchObject({ from: 1, reopened: 38 });
    const season = await http
      .get('/v1/seasons/current')
      .set(auth(0))
      .expect(200);
    expect(season.body.nextRound).toMatchObject({ number: 1, locksAt: null });
  });

  it('cria a liga na rodada 1 e faz o draft', async () => {
    const res = await http
      .post('/v1/leagues')
      .set(auth(0))
      .send({ name: 'Liga Replay', teamName: 'Time 1', size: 4 })
      .expect(201);
    leagueId = res.body.id;
    expect(res.body.settings.startRound).toBe(1);
    for (let i = 1; i < 4; i++) {
      await http
        .post('/v1/leagues/join')
        .set(auth(i))
        .send({ inviteCode: res.body.inviteCode, teamName: `Time ${i + 1}` })
        .expect(200);
    }
    await db.query('update teams set auto_draft = true where league_id = $1', [
      leagueId,
    ]);
    await http
      .post(`/v1/leagues/${leagueId}/draft/order`)
      .set(auth(0))
      .expect(200);
    await http
      .post(`/v1/leagues/${leagueId}/draft/start`)
      .set(auth(0))
      .expect(200);
    for (let i = 0; i < 4 * 18; i++) {
      await db.query(
        `update drafts set pick_deadline = now() - interval '5 seconds' where league_id = $1`,
        [leagueId],
      );
      await clock.tick();
    }
    const { rows } = await db.query(
      'select status from leagues where id = $1',
      [leagueId],
    );
    expect(rows[0].status).toBe('regular');
  }, 60_000);

  it('advance joga a rodada com os scouts já importados', async () => {
    const team = (
      await db.query<{ id: string }>(
        `select id from teams where league_id = $1 order by created_at limit 1`,
        [leagueId],
      )
    ).rows[0]!.id;
    const lineup = await http
      .get(`/v1/teams/${team}/lineup`)
      .set(auth(0))
      .expect(200);
    expect(lineup.body.editable).toBe(true);
    const striker = (
      lineup.body.starters as { playerId: string; position: string }[]
    ).find((s) => s.position !== 'GOL')!;
    await db.query(
      `insert into player_match_appearances (match_id, player_id, club_id, played)
       values ($1, $2, $3, true)`,
      [matchIds[0], striker.playerId, fx.clubId],
    );
    await db.query(
      `insert into player_match_scouts (match_id, player_id, scout_code, qty)
       values ($1, $2, 'GOAL', 1)`,
      [matchIds[0], striker.playerId],
    );

    const res = await http
      .post('/v1/internal/replay/advance')
      .set(service)
      .expect(200);
    expect(res.body).toMatchObject({
      round: 1,
      locked: true,
      closed: true,
      status: 'closed',
      leagues: 1,
      scoutRows: 1,
      warnings: [],
    });
    const { rows: scores } = await db.query<{ points: string }>(
      `select points from team_round_scores s join rounds r on r.id = s.round_id
        where s.team_id = $1 and r.number = 1`,
      [team],
    );
    expect(Number(scores[0]!.points)).toBeGreaterThan(0);
    const standings = await http
      .get(`/v1/leagues/${leagueId}/standings`)
      .set(auth(0))
      .expect(200);
    expect(
      (standings.body as { played: number }[]).every((s) => s.played === 1),
    ).toBe(true);
    // A próxima rodada abre para escalar.
    const after = await http
      .get(`/v1/teams/${team}/lineup`)
      .set(auth(0))
      .expect(200);
    expect(after.body).toMatchObject({
      editable: true,
      nextRound: { number: 2 },
    });
  });

  it('segue até o campeão; sem scouts avisa', async () => {
    const two = await http
      .post('/v1/internal/replay/advance')
      .set(service)
      .expect(200);
    expect(two.body).toMatchObject({ round: 2, closed: true, scoutRows: 0 });
    expect(two.body.warnings.join(' ')).toMatch(/Sem scouts/);
    for (let n = 3; n <= 5; n++) {
      const r = await http
        .post('/v1/internal/replay/advance')
        .set(service)
        .expect(200);
      expect(r.body).toMatchObject({ round: n, closed: true });
    }
    const { rows } = await db.query(
      'select status, champion_team_id from leagues where id = $1',
      [leagueId],
    );
    expect(rows[0].status).toBe('finished');
    expect(rows[0].champion_team_id).not.toBeNull();
  });

  it('reset não volta rodadas que alguma liga já jogou', async () => {
    await http
      .post('/v1/internal/replay/reset?from=1')
      .set(service)
      .expect(409)
      .expect((r) => expect(r.body.code).toBe('REPLAY_ROUNDS_PLAYED'));
    await http
      .post('/v1/internal/replay/reset?from=6')
      .set(service)
      .expect(200)
      .expect((r) => expect(r.body.reopened).toBe(33));
  });

  it('a sincronização não recoloca o horário de trava', async () => {
    // Fixtures do Cartola com outro ano, para não mexer na temporada 2026
    // que o teste da API importa.
    const year = 2035;
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const url = new URL(
        typeof input === 'string' || input instanceof URL ? input : input.url,
      );
      const name = CARTOLA_ROUTES[url.pathname];
      if (!name) return Promise.resolve(new Response(null, { status: 204 }));
      const body = cartolaFixture<Record<string, unknown>>(name);
      if (url.pathname === '/mercado/status') body.temporada = year;
      // Partidas do Cartola têm id global (sem ano): com os ids das
      // fixtures, esta sincronização "acharia" as partidas de 2026 do teste
      // da API e as moveria para 2035 (ou, rodando antes, faria o teste da
      // API achar as dele já importadas). Ids próprios evitam a colisão.
      if (Array.isArray(body.partidas)) {
        body.partidas = (body.partidas as { partida_id: number }[]).map(
          (p) => ({ ...p, partida_id: p.partida_id + 1_000_000 }),
        );
      }
      return Promise.resolve(Response.json(body));
    });
    const res = await http
      .post('/v1/internal/sync/catalog')
      .set(service)
      .expect(200);
    expect(res.body).toMatchObject({ season: year, rounds: [38] });
    const { rows } = await db.query(
      `select count(*)::int n from rounds r join seasons s on s.id = r.season_id
        where s.year = $1 and r.locks_at is not null`,
      [year],
    );
    expect(rows[0].n).toBe(0);
  });
});
