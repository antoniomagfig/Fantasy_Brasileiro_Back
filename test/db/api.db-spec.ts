import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SignJWT } from 'jose';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { mockCartolaFetch } from '../fixtures/cartola/index.js';
import { connect, createAuthUser, testDatabaseUrl } from './helpers.js';

const JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';
const SERVICE_KEY = 'chave-de-servico-de-teste';

/** Access token no formato do Supabase Auth (HS256 legado). */
async function token(sub: string, opts: { aud?: string; exp?: string } = {}) {
  return new SignJWT({
    role: 'authenticated',
    email: `${sub.slice(0, 6)}@example.com`,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setAudience(opts.aud ?? 'authenticated')
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? '1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

describe('API com banco (Cartola simulado)', () => {
  let app: INestApplication<App>;
  let db: pg.Client;
  let http: ReturnType<typeof request>;
  const users: Record<string, { id: string; auth: string }> = {};

  const as = (name: string) => ({
    Authorization: `Bearer ${users[name]!.auth}`,
  });

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl();
    process.env.SUPABASE_JWT_SECRET = JWT_SECRET;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    delete process.env.SUPABASE_URL;
    delete process.env.SYNC_CRON;

    const { AppModule } = await import('../../src/app.module.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    http = request(app.getHttpServer());

    db = await connect();
    for (const name of ['ana', 'bia', 'caio', 'duda', 'edu']) {
      const id = await createAuthUser(db, name);
      users[name] = { id, auth: await token(id) };
    }
  });

  beforeEach(() => {
    mockCartolaFetch();
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await app.close();
    await db.end();
  });

  describe('autenticação', () => {
    it('sem token: 401', () =>
      http
        .get('/v1/me')
        .expect(401)
        .expect((r) => expect(r.body.code).toBe('UNAUTHORIZED')));

    it('token com audiência errada: 401', async () => {
      const bad = await token(users.ana!.id, { aud: 'anon' });
      await http
        .get('/v1/me')
        .set('Authorization', `Bearer ${bad}`)
        .expect(401);
    });

    it('token expirado: 401', async () => {
      const old = await token(users.ana!.id, { exp: '-1m' });
      await http
        .get('/v1/me')
        .set('Authorization', `Bearer ${old}`)
        .expect(401)
        .expect((r) => expect(r.body.message).toBe('Token expirado'));
    });

    it('rotas públicas continuam sem login', () =>
      http.get('/health').expect(200));

    it('rota interna exige a chave de serviço, não o JWT', async () => {
      await http.post('/v1/internal/sync/catalog').set(as('ana')).expect(403);
    });
  });

  describe('perfil', () => {
    it('GET /v1/me devolve o perfil criado pelo cadastro', () =>
      http
        .get('/v1/me')
        .set(as('ana'))
        .expect(200)
        .expect((r) => {
          expect(r.body.profile).toMatchObject({
            id: users.ana!.id,
            displayName: 'ana',
          });
          expect(r.body.leagues).toEqual([]);
        }));

    it('PATCH /v1/me valida e grava', async () => {
      await http
        .patch('/v1/me')
        .set(as('ana'))
        .send({ timezone: 'Marte/Olympus' })
        .expect(400);
      await http
        .patch('/v1/me')
        .set(as('ana'))
        .send({ displayName: 'Ana Paula', timezone: 'America/Manaus' })
        .expect(200)
        .expect((r) =>
          expect(r.body).toMatchObject({
            displayName: 'Ana Paula',
            timezone: 'America/Manaus',
          }),
        );
    });

    it('cadastro guarda o nome do time padrão; PATCH muda e apaga', async () => {
      const { rows } = await db.query<{ id: string }>(
        `insert into auth.users (id, email, raw_user_meta_data)
         values (gen_random_uuid(), 'fabi@example.com',
                 '{"display_name": "Fabi", "team_name": "  Fabi FC  "}')
         returning id`,
      );
      const fabi = { Authorization: `Bearer ${await token(rows[0]!.id)}` };
      await http
        .get('/v1/me')
        .set(fabi)
        .expect(200)
        .expect((r) =>
          expect(r.body.profile).toMatchObject({
            displayName: 'Fabi',
            defaultTeamName: 'Fabi FC',
          }),
        );
      await http
        .patch('/v1/me')
        .set(fabi)
        .send({ defaultTeamName: 'x'.repeat(31) })
        .expect(400);
      await http
        .patch('/v1/me')
        .set(fabi)
        .send({ defaultTeamName: 'Fabi Futebol Clube' })
        .expect(200)
        .expect((r) =>
          expect(r.body.defaultTeamName).toBe('Fabi Futebol Clube'),
        );
      await http
        .patch('/v1/me')
        .set(fabi)
        .send({ defaultTeamName: null })
        .expect(200)
        .expect((r) => expect(r.body.defaultTeamName).toBeNull());
    });

    it('token de push: registra, troca de dono e remove', async () => {
      const t = 'ExponentPushToken[abc123]';
      await http
        .post('/v1/me/push-tokens')
        .set(as('ana'))
        .send({ token: t, platform: 'ios' })
        .expect(200);
      await http
        .post('/v1/me/push-tokens')
        .set(as('bia'))
        .send({ token: t, platform: 'ios' })
        .expect(200);
      const { rows } = await db.query(
        'select user_id from push_tokens where expo_token = $1',
        [t],
      );
      expect(rows).toEqual([{ user_id: users.bia!.id }]);
      await http
        .delete(`/v1/me/push-tokens/${encodeURIComponent(t)}`)
        .set(as('bia'))
        .expect(204);
      expect(
        (await db.query('select 1 from push_tokens where expo_token = $1', [t]))
          .rowCount,
      ).toBe(0);
    });
  });

  describe('sincronização com o provedor', () => {
    it('sem temporada importada, criar liga dá 409 SEASON_NOT_SYNCED', async () => {
      // Outros arquivos podem ter deixado uma temporada como atual.
      await db.query('update seasons set is_current = false');
      await http
        .post('/v1/leagues')
        .set(as('ana'))
        .send({ name: 'Liga Cedo', teamName: 'Time' })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('SEASON_NOT_SYNCED'));
    });

    it('catálogo: temporada, 38 rodadas, clubes, jogadores e partidas', async () => {
      const res = await http
        .post('/v1/internal/sync/catalog')
        .set('Authorization', `Bearer ${SERVICE_KEY}`)
        .expect(200);
      // Fixture: 3 clubes, 5 jogadores de linha + 1 técnico (descartado),
      // e partidas só na rodada 38, duas com clubes fora da fixture.
      expect(res.body).toMatchObject({
        season: 2026,
        clubs: { created: 3, updated: 0 },
        players: { created: 5, skipped: 0 },
        matches: { created: 1, skipped: 3 },
        rounds: [38],
      });
      const { rows } = await db.query(
        `select count(*)::int n from rounds r join seasons s on s.id = r.season_id where s.year = 2026`,
      );
      expect(rows[0].n).toBe(38);
    });

    it('rodar de novo atualiza sem duplicar', async () => {
      const res = await http
        .post('/v1/internal/sync/catalog')
        .set('Authorization', `Bearer ${SERVICE_KEY}`)
        .expect(200);
      expect(res.body.clubs).toMatchObject({ created: 0, updated: 3 });
      expect(res.body.players).toMatchObject({ created: 0, updated: 5 });
      expect(res.body.playersLeft).toBe(0);
    });

    it('rodada: participações e scouts no formato interno', async () => {
      const res = await http
        .post('/v1/internal/ingest/rounds/38')
        .set('Authorization', `Bearer ${SERVICE_KEY}`)
        .expect(200);
      expect(res.body.appearances).toBeGreaterThan(0);
      expect(res.body.scoutRows).toBeGreaterThan(0);
      expect(res.body.locksAt).toBe('2026-12-03T00:30:00.000Z');
      const { rows } = await db.query(
        `select distinct scout_code from player_match_scouts order by 1`,
      );
      for (const r of rows) expect(r.scout_code).toMatch(/^[A-Z_]+$/);
      // De novo: idempotente.
      const again = await http
        .post('/v1/internal/ingest/rounds/38')
        .set('Authorization', `Bearer ${SERVICE_KEY}`)
        .expect(200);
      expect(again.body.scoutRows).toBe(res.body.scoutRows);
    });

    it('intervalo de rodadas pela rota interna', async () => {
      const res = await http
        .post('/v1/internal/ingest/rounds?from=37&to=38')
        .set('Authorization', `Bearer ${SERVICE_KEY}`)
        .expect(200);
      // A fixture só tem dados da 38; a 37 vem vazia (204 do Cartola).
      expect(res.body).toMatchObject({
        season: 2026,
        from: 37,
        to: 38,
        failed: [],
      });
      expect(res.body.rounds.map((r: { round: number }) => r.round)).toEqual([
        37, 38,
      ]);
      expect(res.body.rounds[0]).toMatchObject({
        appearances: 0,
        scoutRows: 0,
      });
      expect(res.body.totals.scoutRows).toBe(res.body.rounds[1].scoutRows);
      // Sem "to": até a rodada atual do provedor (38 na fixture).
      const open = await http
        .post('/v1/internal/ingest/rounds?from=38')
        .set('Authorization', `Bearer ${SERVICE_KEY}`)
        .expect(200);
      expect(open.body.to).toBe(38);
      await http
        .post('/v1/internal/ingest/rounds?from=10&to=5')
        .set('Authorization', `Bearer ${SERVICE_KEY}`)
        .expect(400);
      await http
        .post('/v1/internal/ingest/rounds?from=1&to=2')
        .set(as('ana'))
        .expect(403);
    });

    it('rodada fora de 1..38: 400', () =>
      http
        .post('/v1/internal/ingest/rounds/39')
        .set('Authorization', `Bearer ${SERVICE_KEY}`)
        .expect(400));

    it('leitura: temporada, clubes, jogadores, pontuação e formações', async () => {
      await http
        .get('/v1/seasons/current')
        .set(as('ana'))
        .expect(200)
        .expect((r) =>
          expect(r.body).toMatchObject({
            year: 2026,
            nextRound: { number: 1 },
          }),
        );
      await http
        .get('/v1/clubs')
        .set(as('ana'))
        .expect(200)
        .expect((r) => {
          expect(r.body).toHaveLength(3);
          // Escudo no maior tamanho do Cartola.
          expect(r.body[0].badgeUrl).toBe('https://s3.glbimg.com/escudo60.png');
        });
      await http
        .get('/v1/players?position=MEI')
        .set(as('ana'))
        .expect(200)
        .expect((r) => {
          expect(r.body.total).toBe(1);
          expect(r.body.items[0]).toMatchObject({
            name: 'Alan Franco',
            position: 'MEI',
            clubBadgeUrl: 'https://s3.glbimg.com/escudo60.png',
          });
        });
      await http
        .get('/v1/scoring/defaults')
        .set(as('ana'))
        .expect(200)
        .expect((r) =>
          expect(r.body[0]).toMatchObject({
            code: 'GOAL',
            shortCode: 'G',
            defaultPoints: 8,
          }),
        );
      await http
        .get('/v1/formations')
        .set(as('ana'))
        .expect(200)
        .expect((r) => expect(r.body).toHaveLength(7));
    });

    it('Brasileirão: classificação, jogos da rodada e quem mais pontuou', async () => {
      const table = await http
        .get('/v1/brasileirao/standings')
        .set(as('ana'))
        .expect(200);
      expect(table.body.year).toBe(2026);
      expect(table.body.table).toHaveLength(3);
      expect(
        table.body.table.map((r: { position: number }) => r.position),
      ).toEqual([1, 2, 3]);
      const round = await http
        .get('/v1/brasileirao/round?number=38&top=3')
        .set(as('ana'))
        .expect(200);
      expect(round.body).toMatchObject({ number: 38, lastRound: 38 });
      expect(round.body.matches).toHaveLength(1);
      expect(round.body.topPlayers.length).toBeGreaterThan(0);
      expect(round.body.topPlayers.length).toBeLessThanOrEqual(3);
      const points = round.body.topPlayers.map(
        (p: { points: number }) => p.points,
      );
      expect(points).toEqual([...points].sort((a, b) => b - a));
      expect(round.body.topPlayers[0].scouts[0]).toMatchObject({
        shortCode: expect.any(String),
        qty: expect.any(Number),
      });
      // Sem número: última rodada começada (aqui, nenhuma: a 1).
      await http
        .get('/v1/brasileirao/round')
        .set(as('ana'))
        .expect(200)
        .expect((r) => expect(r.body.number).toBe(1));
      await http
        .get('/v1/brasileirao/round?number=39')
        .set(as('ana'))
        .expect(400);
    });
  });

  describe('ligas', () => {
    let leagueId: string;
    let inviteCode: string;

    it('cria a liga com o time do comissário e a pontuação padrão', async () => {
      const res = await http
        .post('/v1/leagues')
        .set(as('ana'))
        .send({ name: 'Liga dos Amigos', teamName: 'Time da Ana', size: 4 })
        .expect(201);
      leagueId = res.body.id;
      inviteCode = res.body.inviteCode;
      expect(res.body).toMatchObject({
        status: 'setup',
        isCommissioner: true,
        seasonYear: 2026,
        settings: {
          size: 4,
          startRound: 1,
          endRound: 5,
          leaguePhaseRounds: 3,
          playoffFormat: 'semi',
          pickSeconds: 30,
        },
      });
      expect(inviteCode).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
      expect(res.body.teams).toEqual([
        expect.objectContaining({
          name: 'Time da Ana',
          isMine: true,
          isCommissioner: true,
        }),
      ]);
      const scoring = await http
        .get(`/v1/leagues/${leagueId}/scoring`)
        .set(as('ana'))
        .expect(200);
      expect(scoring.body).toHaveLength(20);
    });

    it('valida o corpo', async () => {
      await http
        .post('/v1/leagues')
        .set(as('ana'))
        .send({ name: 'L', teamName: 'T' })
        .expect(400);
      await http
        .post('/v1/leagues')
        .set(as('ana'))
        .send({
          name: 'Liga',
          teamName: 'T',
          size: 6,
          playoffFormat: 'quarters',
        })
        .expect(400)
        .expect((r) => expect(r.body.code).toBe('PLAYOFF_FORMAT_NEEDS_8'));
      await http
        .post('/v1/leagues')
        .set(as('ana'))
        .send({
          name: 'Liga',
          teamName: 'T',
          size: 12,
          playoffFormat: 'quarters',
          startRound: 26,
        })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('ROUNDS_DONT_FIT'));
    });

    it('quem não é membro não vê a liga (404)', () =>
      http.get(`/v1/leagues/${leagueId}`).set(as('bia')).expect(404));

    it('entra pelo convite (com minúsculas e hífen)', async () => {
      const typed =
        `${inviteCode.slice(0, 4)}-${inviteCode.slice(4)}`.toLowerCase();
      const res = await http
        .post('/v1/leagues/join')
        .set(as('bia'))
        .send({ inviteCode: typed, teamName: 'Time da Bia' })
        .expect(200);
      expect(res.body).toMatchObject({ leagueId, tookOver: false });
      await http
        .post('/v1/leagues/join')
        .set(as('bia'))
        .send({ inviteCode, teamName: 'De novo' })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('ALREADY_IN_LEAGUE'));
      await http
        .post('/v1/leagues/join')
        .set(as('bia'))
        .send({ inviteCode: 'ZZZZZZZZ', teamName: 'X' })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('INVALID_INVITE'));
    });

    it('liga cheia recusa o próximo', async () => {
      await http
        .post('/v1/leagues/join')
        .set(as('caio'))
        .send({ inviteCode, teamName: 'Caio' })
        .expect(200);
      // Sem teamName: nome do time padrão do perfil, ou "Time de <nome>".
      const duda = await http
        .post('/v1/leagues/join')
        .set(as('duda'))
        .send({ inviteCode })
        .expect(200);
      const { rows } = await db.query('select name from teams where id = $1', [
        duda.body.teamId,
      ]);
      expect(rows[0].name).toBe('Time de duda');
      await http
        .post('/v1/leagues/join')
        .set(as('edu'))
        .send({ inviteCode, teamName: 'Edu' })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('LEAGUE_FULL'));
    });

    it('entradas simultâneas não passam do tamanho', async () => {
      const res = await http
        .post('/v1/leagues')
        .set(as('edu'))
        .send({ name: 'Liga Corrida', teamName: 'Edu', size: 4 })
        .expect(201);
      const code = res.body.inviteCode as string;
      const others = ['ana', 'bia', 'caio', 'duda'];
      const results = await Promise.all(
        others.map((u) =>
          http
            .post('/v1/leagues/join')
            .set(as(u))
            .send({ inviteCode: code, teamName: u }),
        ),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(3);
      expect(results.filter((r) => r.status === 409)).toHaveLength(1);
      const { rows } = await db.query(
        'select count(*)::int n from teams where league_id = $1',
        [res.body.id],
      );
      expect(rows[0].n).toBe(4);
    });

    it('só o comissário configura; tamanho não fica abaixo dos times', async () => {
      await http
        .patch(`/v1/leagues/${leagueId}`)
        .set(as('bia'))
        .send({ pickSeconds: 45 })
        .expect(403);
      await http
        .patch(`/v1/leagues/${leagueId}`)
        .set(as('edu'))
        .send({ pickSeconds: 45 })
        .expect(404);
      await http
        .patch(`/v1/leagues/${leagueId}`)
        .set(as('ana'))
        .send({ size: 5, pickSeconds: 45, name: 'Liga Renomeada' })
        .expect(200)
        .expect((r) =>
          expect(r.body).toMatchObject({
            name: 'Liga Renomeada',
            settings: { size: 5, pickSeconds: 45 },
          }),
        );
      await http
        .patch(`/v1/leagues/${leagueId}`)
        .set(as('ana'))
        .send({ size: 4 })
        .expect(200);
      await http
        .patch(`/v1/leagues/${leagueId}`)
        .set(as('ana'))
        .send({ pickSeconds: 61 })
        .expect(400);
    });

    it('pontuação personalizada', async () => {
      await http
        .put(`/v1/leagues/${leagueId}/scoring`)
        .set(as('ana'))
        .send({
          items: [
            { scoutCode: 'GOAL', points: 10 },
            { scoutCode: 'FOUL_COMMITTED', points: -0.5 },
          ],
        })
        .expect(200)
        .expect((r) => {
          const goal = r.body.find(
            (i: { scoutCode: string }) => i.scoutCode === 'GOAL',
          );
          expect(goal).toMatchObject({ points: 10, defaultPoints: 8 });
        });
      await http
        .put(`/v1/leagues/${leagueId}/scoring`)
        .set(as('ana'))
        .send({ items: [{ scoutCode: 'GOAL', points: 11 }] })
        .expect(400);
      await http
        .put(`/v1/leagues/${leagueId}/scoring`)
        .set(as('ana'))
        .send({ items: [{ scoutCode: 'HAT_TRICK', points: 5 }] })
        .expect(400)
        .expect((r) => expect(r.body.code).toBe('UNKNOWN_SCOUT'));
      await http
        .put(`/v1/leagues/${leagueId}/scoring`)
        .set(as('bia'))
        .send({ items: [{ scoutCode: 'GOAL', points: 1 }] })
        .expect(403);
    });

    it('novo convite invalida o anterior', async () => {
      const res = await http
        .post(`/v1/leagues/${leagueId}/invite-code`)
        .set(as('ana'))
        .expect(200);
      expect(res.body.inviteCode).not.toBe(inviteCode);
      inviteCode = res.body.inviteCode;
    });

    it('dono renomeia o próprio time; outro não', async () => {
      const league = await http
        .get(`/v1/leagues/${leagueId}`)
        .set(as('bia'))
        .expect(200);
      const bias = league.body.teams.find((t: { isMine: boolean }) => t.isMine);
      await http
        .patch(`/v1/teams/${bias.id}`)
        .set(as('bia'))
        .send({ name: 'Bia FC' })
        .expect(200);
      await http
        .patch(`/v1/teams/${bias.id}`)
        .set(as('caio'))
        .send({ name: 'Roubado' })
        .expect(403);
      await http
        .patch(`/v1/teams/${bias.id}`)
        .set(as('edu'))
        .send({ name: 'Roubado' })
        .expect(404);
    });

    it('antes do draft: dono sai, comissário remove, comissário não sai', async () => {
      const { body } = await http
        .get(`/v1/leagues/${leagueId}`)
        .set(as('ana'))
        .expect(200);
      const teamOf = (name: string) =>
        body.teams.find(
          (t: { ownerId: string }) => t.ownerId === users[name]!.id,
        ).id as string;
      await http
        .delete(`/v1/leagues/${leagueId}/teams/${teamOf('duda')}`)
        .set(as('duda'))
        .expect(204);
      await http
        .delete(`/v1/leagues/${leagueId}/teams/${teamOf('caio')}`)
        .set(as('bia'))
        .expect(403);
      await http
        .delete(`/v1/leagues/${leagueId}/teams/${teamOf('caio')}`)
        .set(as('ana'))
        .expect(204);
      await http
        .delete(`/v1/leagues/${leagueId}/teams/${teamOf('ana')}`)
        .set(as('ana'))
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('COMMISSIONER_CANNOT_LEAVE'));
      const after = await http
        .get(`/v1/leagues/${leagueId}`)
        .set(as('ana'))
        .expect(200);
      expect(after.body.teams).toHaveLength(2);
    });

    it('depois do draft: dono abandona e o comissário repassa o time', async () => {
      await db.query(`update leagues set status = 'regular' where id = $1`, [
        leagueId,
      ]);
      const { body } = await http
        .get(`/v1/leagues/${leagueId}`)
        .set(as('ana'))
        .expect(200);
      const biaTeam = body.teams.find(
        (t: { ownerId: string }) => t.ownerId === users.bia!.id,
      ).id as string;

      // Convite comum não serve mais.
      await http
        .post('/v1/leagues/join')
        .set(as('edu'))
        .send({ inviteCode, teamName: 'Edu' })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('LEAGUE_NOT_IN_SETUP'));
      // Comissário não remove time depois do draft.
      await http
        .delete(`/v1/leagues/${leagueId}/teams/${biaTeam}`)
        .set(as('ana'))
        .expect(409);
      // Dona sai: time fica sem dono.
      await http
        .delete(`/v1/leagues/${leagueId}/teams/${biaTeam}`)
        .set(as('bia'))
        .expect(204);
      const { rows } = await db.query(
        'select owner_id from teams where id = $1',
        [biaTeam],
      );
      expect(rows[0].owner_id).toBeNull();

      const handover = await http
        .post(`/v1/leagues/${leagueId}/teams/${biaTeam}/handover`)
        .set(as('ana'))
        .expect(200);
      const code = handover.body.handoverCode as string;
      const joined = await http
        .post('/v1/leagues/join')
        .set(as('edu'))
        .send({ inviteCode: code, teamName: 'ignorado' })
        .expect(200);
      expect(joined.body).toMatchObject({ teamId: biaTeam, tookOver: true });
      // Uso único.
      await http
        .post('/v1/leagues/join')
        .set(as('caio'))
        .send({ inviteCode: code, teamName: 'x' })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('INVALID_INVITE'));

      const me = await http.get('/v1/me').set(as('edu')).expect(200);
      expect(me.body.leagues.map((l: { id: string }) => l.id)).toContain(
        leagueId,
      );
    });

    it('configuração travada depois do draft; o nome ainda muda', async () => {
      await http
        .patch(`/v1/leagues/${leagueId}`)
        .set(as('ana'))
        .send({ pickSeconds: 20 })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('LEAGUE_NOT_IN_SETUP'));
      await http
        .patch(`/v1/leagues/${leagueId}`)
        .set(as('ana'))
        .send({ name: 'Liga Renomeada', pickSeconds: 20 })
        .expect(409);
      await http
        .patch(`/v1/leagues/${leagueId}`)
        .set(as('bia'))
        .send({ name: 'Liga da Bia' })
        .expect(404);
      await http
        .patch(`/v1/leagues/${leagueId}`)
        .set(as('ana'))
        .send({ name: 'Liga Renomeada' })
        .expect(200)
        .expect((r) => expect(r.body.name).toBe('Liga Renomeada'));
    });

    it('id que não é uuid: 400', () =>
      http.get('/v1/leagues/abc').set(as('ana')).expect(400));

    it('ficha do jogador: jogo a jogo, pontos pela tabela da liga e dono', async () => {
      const { rows } = await db.query<{ player_id: string; qty: number }>(
        `select player_id, qty from player_match_scouts
          where scout_code = 'GOAL' order by qty desc, player_id limit 1`,
      );
      const scorer = rows[0]!;
      const roundStatus = (status: string) =>
        db.query(
          `update rounds set status = $1::round_status
            where number = 38 and season_id in
              (select season_id from players where id = $2)`,
          [status, scorer.player_id],
        );

      // Rodada 38 ainda scheduled (como as futuras no replay): os scouts
      // já estão no banco, mas a ficha não mostra nem soma nada dela.
      const before = await http
        .get(`/v1/players/${scorer.player_id}`)
        .set(as('ana'))
        .expect(200);
      expect(
        before.body.rounds.some((r: { round: number }) => r.round === 38),
      ).toBe(false);
      expect(before.body.totalPoints).toBe(0);
      expect(before.body.roundsPlayed).toBe(0);
      expect(before.body.scoutTotals).toEqual([]);
      const next = before.body.upcoming.find(
        (u: { round: number }) => u.round === 38,
      );
      expect(next).toBeDefined();
      expect(next).not.toHaveProperty('homeScore');
      expect(next).not.toHaveProperty('points');

      await roundStatus('closed');
      const standard = await http
        .get(`/v1/players/${scorer.player_id}`)
        .set(as('ana'))
        .expect(200);
      expect(
        standard.body.upcoming.some((u: { round: number }) => u.round === 38),
      ).toBe(false);
      expect(standard.body.leagueId).toBeNull();
      expect(standard.body.owner).toBeNull();
      const r38 = standard.body.rounds.find(
        (r: { round: number }) => r.round === 38,
      );
      expect(r38.played).toBe(true);
      const goal = r38.scouts.find((s: { code: string }) => s.code === 'GOAL');
      expect(goal).toMatchObject({ shortCode: 'G', qty: scorer.qty });
      expect(goal.points).toBe(scorer.qty * 8);
      expect(standard.body.roundsPlayed).toBeGreaterThanOrEqual(1);
      expect(
        standard.body.scoutTotals.find(
          (s: { code: string }) => s.code === 'GOAL',
        ),
      ).toEqual({ code: 'GOAL', shortCode: 'G', name: 'Gol', qty: scorer.qty });

      // A liga pôs o gol a 10 e o jogador está no time da Ana.
      const { body: league } = await http
        .get(`/v1/leagues/${leagueId}`)
        .set(as('ana'))
        .expect(200);
      const anaTeam = league.teams.find((t: { isMine: boolean }) => t.isMine);
      await db.query(
        `insert into roster_slots (league_id, team_id, player_id, slot_no, acquired_via)
         values ($1, $2, $3, 1, 'free_agency')`,
        [leagueId, anaTeam.id, scorer.player_id],
      );
      const inLeague = await http
        .get(`/v1/players/${scorer.player_id}?league=${leagueId}`)
        .set(as('ana'))
        .expect(200);
      const goal38 = inLeague.body.rounds
        .find((r: { round: number }) => r.round === 38)
        .scouts.find((s: { code: string }) => s.code === 'GOAL');
      expect(goal38.points).toBe(scorer.qty * 10);
      expect(inLeague.body.owner).toEqual({
        teamId: anaTeam.id,
        teamName: anaTeam.name,
        isMine: true,
      });
      await db.query('delete from roster_slots where player_id = $1', [
        scorer.player_id,
      ]);

      // Liga de outro: 404; jogador que não existe: 404.
      await http
        .get(`/v1/players/${scorer.player_id}?league=${leagueId}`)
        .set(as('caio'))
        .expect(404);
      await http
        .get('/v1/players/00000000-0000-4000-8000-000000000000')
        .set(as('ana'))
        .expect(404);
      await roundStatus('scheduled');
    });
  });
});
