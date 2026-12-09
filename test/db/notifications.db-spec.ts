import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SignJWT } from 'jose';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { DraftClock as DraftClockType } from '../../src/draft/draft.clock.js';
import {
  connect,
  createAuthUser,
  type Fixture,
  seedLeague,
  seedSports,
  testDatabaseUrl,
} from './helpers.js';

const JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';

async function token(sub: string) {
  return new SignJWT({ role: 'authenticated' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

interface Note {
  id: string;
  kind: string;
  title: string;
  body: string;
  url: string | null;
  leagueId: string | null;
  leagueName: string | null;
  readAt: string | null;
}

/**
 * Central de notificações (gerada nos eventos, lida pelas rotas) e
 * exclusão da liga pelo comissário, com tudo o que depende dela.
 */
describe('central de notificações e exclusão de liga (banco)', () => {
  let app: INestApplication<App>;
  let http: ReturnType<typeof request>;
  let db: pg.Client;
  let fx: Fixture;
  let clock: DraftClockType;
  /** u0 comissário; u1..u3 donos (u1 tem token de push); u4 de fora. */
  const users: { id: string; auth: string }[] = [];
  const auth = (i: number) => ({ Authorization: `Bearer ${users[i]!.auth}` });

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl();
    process.env.SUPABASE_JWT_SECRET = JWT_SECRET;
    process.env.DRAFT_CLOCK_MS = '0';
    process.env.ROUNDS_CLOCK_MS = '0';
    process.env.PUSH_CLOCK_MS = '0';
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
    for (let i = 0; i < 5; i++) {
      const id = await createAuthUser(db, `n${i}`);
      users.push({ id, auth: await token(id) });
    }
    await http
      .post('/v1/me/push-tokens')
      .set(auth(1))
      .send({ token: `ExponentPushToken[n1-${users[1]!.id}]`, platform: 'ios' })
      .expect(200);
    fx = await seedSports(db, 120);
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await db.end();
  });

  const inbox = async (i: number) =>
    (await http.get('/v1/notifications').set(auth(i)).expect(200)).body as {
      items: Note[];
      nextBefore: string | null;
      unread: number;
    };
  const kinds = async (i: number) => (await inbox(i)).items.map((n) => n.kind);
  const clear = () => db.query('delete from notifications');

  /** Liga só com o comissário; os outros entram pelo convite. */
  async function leagueWithMembers(name: string) {
    const { leagueId } = await seedLeague(db, fx, users[0]!.id, [], {
      size: 4,
    });
    await db.query('update leagues set name = $2 where id = $1', [
      leagueId,
      name,
    ]);
    const {
      rows: [{ invite_code: inviteCode }],
    } = await db.query<{ invite_code: string }>(
      'select invite_code from leagues where id = $1',
      [leagueId],
    );
    for (const i of [1, 2, 3]) {
      await http
        .post('/v1/leagues/join')
        .set(auth(i))
        .send({ inviteCode, teamName: `Time do n${i}` })
        .expect(200);
    }
    return leagueId;
  }

  describe('eventos', () => {
    let leagueId: string;

    beforeAll(async () => {
      await clear();
      leagueId = await leagueWithMembers('Liga do Sino');
    });

    it('entrada pelo convite avisa o comissário, com a liga', async () => {
      const { items, unread } = await inbox(0);
      expect(unread).toBe(3);
      expect(items).toHaveLength(3);
      expect(items[0]).toMatchObject({
        kind: 'team_joined',
        title: 'Novo time na liga',
        leagueId,
        leagueName: 'Liga do Sino',
        url: `/liga/${leagueId}`,
        readAt: null,
      });
      expect(items[0]!.body).toMatch(
        /entrou em Liga do Sino com Time do n3 \(4 de 4\)/,
      );
      // Quem entra não recebe nada sobre a própria entrada.
      expect(await kinds(1)).toEqual([]);
    });

    it('marcar e remarcar o draft avisa os donos, menos o comissário', async () => {
      const first = new Date(Date.now() + 2 * 86_400_000);
      first.setUTCHours(23, 0, 0, 0);
      await http
        .put(`/v1/leagues/${leagueId}/draft`)
        .set(auth(0))
        .send({ scheduledAt: first.toISOString() })
        .expect(200);
      // Mesma data de novo: nada muda, ninguém é avisado.
      await http
        .put(`/v1/leagues/${leagueId}/draft`)
        .set(auth(0))
        .send({ scheduledAt: first.toISOString() })
        .expect(200);
      const later = new Date(first.getTime() + 3_600_000);
      await http
        .put(`/v1/leagues/${leagueId}/draft`)
        .set(auth(0))
        .send({ scheduledAt: later.toISOString() })
        .expect(200);
      for (const i of [1, 2, 3]) {
        const { items } = await inbox(i);
        expect(items.map((n) => n.title)).toEqual([
          'Horário do draft mudou',
          'Draft marcado',
        ]);
        expect(items[0]!.body).toMatch(/^Liga do Sino: agora .* \(era .*\)\.$/);
        expect(items[0]!.leagueId).toBe(leagueId);
      }
      expect(await kinds(0)).not.toContain('draft_scheduled');
      // Push só para quem tem token (u1).
      const { rows } = await db.query<{ user_id: string }>(
        `select user_id from push_outbox where kind = 'draft_scheduled'`,
      );
      expect(new Set(rows.map((r) => r.user_id))).toEqual(
        new Set([users[1]!.id]),
      );
    });

    it('lida, todas lidas, paginação e só as próprias', async () => {
      const mine = await inbox(1);
      expect(mine.unread).toBe(2);
      await http
        .post(`/v1/notifications/${mine.items[0]!.id}/read`)
        .set(auth(2))
        .expect(404);
      await http
        .post(`/v1/notifications/${mine.items[0]!.id}/read`)
        .set(auth(1))
        .expect(204);
      expect(
        (await http.get('/v1/notifications/unread-count').set(auth(1))).body,
      ).toEqual({ unread: 1 });
      const page1 = (
        await http.get('/v1/notifications?limit=1').set(auth(1)).expect(200)
      ).body as { items: Note[]; nextBefore: string | null };
      expect(page1.items).toHaveLength(1);
      expect(page1.items[0]!.readAt).not.toBeNull();
      const page2 = (
        await http
          .get(`/v1/notifications?limit=1&before=${page1.nextBefore}`)
          .set(auth(1))
          .expect(200)
      ).body as { items: Note[]; nextBefore: string | null };
      expect(page2.items[0]!.title).toBe('Draft marcado');
      expect(page2.nextBefore).toBeNull();
      await http
        .post('/v1/notifications/read-all')
        .set(auth(1))
        .expect(200, { unread: 0 });
      // As dos outros continuam não lidas.
      expect((await inbox(2)).unread).toBe(2);
    });

    it('início do draft avisa os donos, menos o comissário', async () => {
      await clear();
      // Todos automáticos: ninguém recebe "sua vez", então todos os donos
      // recebem o aviso (com dono humano na vez, ele recebe só "sua vez").
      await db.query(
        'update teams set auto_draft = true where league_id = $1',
        [leagueId],
      );
      await http
        .post(`/v1/leagues/${leagueId}/draft/start`)
        .set(auth(0))
        .expect(200);
      for (const i of [1, 2, 3]) {
        expect(await kinds(i)).toEqual(['draft_started']);
      }
      expect(await kinds(0)).toEqual([]);
    });

    it('troca recusada vai para a central de quem propôs, sem push', async () => {
      for (let i = 0; i < 4 * 18; i++) {
        await db.query(
          `update drafts set pick_deadline = now() - interval '5 seconds' where league_id = $1`,
          [leagueId],
        );
        await clock.tick();
      }
      const { rows: status } = await db.query(
        'select status from leagues where id = $1',
        [leagueId],
      );
      expect(status[0].status).toBe('regular');
      await clear();
      await db.query('delete from push_outbox');

      const rosterOf = async (i: number) => {
        const { rows } = await db.query<{ id: string; player_id: string }>(
          `select t.id, r.player_id from teams t
             join roster_slots r on r.team_id = t.id
            where t.league_id = $1 and t.owner_id = $2
            order by r.slot_no`,
          [leagueId, users[i]!.id],
        );
        return { teamId: rows[0]!.id, players: rows.map((r) => r.player_id) };
      };
      const [r1, r2] = [await rosterOf(1), await rosterOf(2)];
      const trade = await http
        .post(`/v1/leagues/${leagueId}/trades`)
        .set(auth(1))
        .send({
          receiverTeamId: r2.teamId,
          give: [r1.players[0]],
          get: [r2.players[0]],
        })
        .expect(201);
      expect(await kinds(2)).toEqual(['trade_received']);
      await http
        .post(`/v1/trades/${trade.body.id}/reject`)
        .set(auth(2))
        .expect(200);
      const { items } = await inbox(1);
      expect(items[0]).toMatchObject({
        kind: 'trade_rejected',
        title: 'Troca recusada',
        leagueId,
        url: `/liga/${leagueId}?aba=mercado&mercado=trocas`,
      });
      const { rows } = await db.query(
        `select 1 from push_outbox where kind = 'trade_rejected'`,
      );
      expect(rows).toEqual([]);

      // Deixa uma proposta pendente (com push na fila, u1 tem token) para a
      // exclusão.
      await http
        .post(`/v1/leagues/${leagueId}/trades`)
        .set(auth(2))
        .send({
          receiverTeamId: r1.teamId,
          give: [r2.players[1]],
          get: [r1.players[1]],
        })
        .expect(201);
    });

    it('excluir: só o comissário, confirmando pelo nome', async () => {
      const del = (i: number, name: string) =>
        http.delete(`/v1/leagues/${leagueId}`).set(auth(i)).send({ name });
      await del(4, 'Liga do Sino').expect(404);
      await del(1, 'Liga do Sino').expect(403);
      await del(0, 'Liga do Sin')
        .expect(400)
        .expect((r) => expect(r.body.code).toBe('CONFIRMATION_MISMATCH'));
      await http.delete(`/v1/leagues/${leagueId}`).set(auth(0)).expect(400);
      expect(
        (await db.query('select 1 from leagues where id = $1', [leagueId]))
          .rows,
      ).toHaveLength(1);
    });

    it('excluir depois do draft apaga tudo da liga e avisa os outros donos', async () => {
      // Push da liga ainda na fila: não sai mais.
      const { rows: pending } = await db.query(
        `select 1 from push_outbox where data->>'leagueId' = $1 and sent_at is null`,
        [leagueId],
      );
      expect(pending.length).toBeGreaterThan(0);

      await http
        .delete(`/v1/leagues/${leagueId}`)
        .set(auth(0))
        .send({ name: '  liga do SINO ' })
        .expect(204);

      for (const table of [
        'leagues',
        'teams',
        'drafts',
        'draft_picks',
        'roster_slots',
        'lineup_slots',
        'roster_transactions',
        'matchups',
        'standings',
        'trades',
        'trade_items',
        'league_scoring',
      ]) {
        const col = table === 'leagues' ? 'id' : 'league_id';
        const { rows } = await db.query(
          `select count(*)::int as n from ${table} where ${col} = $1`,
          [leagueId],
        );
        expect({ table, n: rows[0].n }).toEqual({ table, n: 0 });
      }
      const { rows: leftovers } = await db.query(
        `select 1 from push_outbox where data->>'leagueId' = $1 and sent_at is null`,
        [leagueId],
      );
      expect(leftovers).toEqual([]);

      // Notificações da liga somem; fica o aviso da exclusão, sem liga.
      for (const i of [1, 2, 3]) {
        const { items } = await inbox(i);
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({
          kind: 'league_deleted',
          leagueId: null,
          url: '/',
        });
        expect(items[0]!.body).toMatch(/excluiu Liga do Sino/);
      }
      expect(await kinds(0)).toEqual([]);
      const { rows: push } = await db.query<{ user_id: string }>(
        `select user_id from push_outbox where kind = 'league_deleted'`,
      );
      expect(push.map((r) => r.user_id)).toEqual([users[1]!.id]);

      await http.get(`/v1/leagues/${leagueId}`).set(auth(1)).expect(404);
      const me = await http.get('/v1/me').set(auth(1)).expect(200);
      expect(
        (me.body.leagues as { id: string }[]).some((l) => l.id === leagueId),
      ).toBe(false);
    });
  });

  describe('antes do draft', () => {
    it('comissário remove um time: o dono é avisado sem link para a liga', async () => {
      await clear();
      const { leagueId, teamIds } = await seedLeague(
        db,
        fx,
        users[0]!.id,
        [users[1]!.id, users[2]!.id],
        { size: 4 },
      );
      await http
        .delete(`/v1/leagues/${leagueId}/teams/${teamIds[1]}`)
        .set(auth(0))
        .expect(204);
      expect((await inbox(1)).items[0]).toMatchObject({
        kind: 'team_removed',
        leagueId: null,
      });
      // Quem sai por conta própria não recebe aviso.
      await http
        .delete(`/v1/leagues/${leagueId}/teams/${teamIds[2]}`)
        .set(auth(2))
        .expect(204);
      expect(await kinds(2)).toEqual([]);
    });

    it('excluir liga em preparação com draft marcado', async () => {
      await clear();
      const leagueId = await leagueWithMembers('Liga Curta');
      await http
        .put(`/v1/leagues/${leagueId}/draft`)
        .set(auth(0))
        .send({ scheduledAt: new Date(Date.now() + 86_400_000).toISOString() })
        .expect(200);
      await http
        .delete(`/v1/leagues/${leagueId}`)
        .set(auth(0))
        .send({ name: 'Liga Curta' })
        .expect(204);
      expect(await kinds(2)).toEqual(['league_deleted']);
      expect(await kinds(0)).toEqual([]);
    });
  });
});
