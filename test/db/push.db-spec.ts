import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SignJWT } from 'jose';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type {
  PushMessage,
  PushTicket,
} from '../../src/notifications/expo-push.client.js';
import type { PushDispatcher as PushDispatcherType } from '../../src/notifications/push.dispatcher.js';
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

/** Expo falsa: guarda as mensagens e responde com o que o teste mandar. */
class FakeSender {
  sent: PushMessage[] = [];
  fail: Error | null = null;
  dead = new Set<string>();
  send(messages: readonly PushMessage[]): Promise<PushTicket[]> {
    if (this.fail) return Promise.reject(this.fail);
    this.sent.push(...messages);
    return Promise.resolve(
      messages.map((m) =>
        this.dead.has(m.to)
          ? {
              status: 'error' as const,
              message: 'not registered',
              details: { error: 'DeviceNotRegistered' },
            }
          : { status: 'ok' as const, id: `ticket-${m.to}` },
      ),
    );
  }
}

interface OutboxRow {
  user_id: string;
  kind: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  sent_at: Date | null;
  attempts: number;
  last_error: string | null;
}

/**
 * Notificações push: os eventos gravam na fila só para quem tem token, e o
 * PushDispatcher envia pela "Expo" (falsa), apaga token morto e reenvia
 * quando a Expo cai.
 */
describe('notificações push (banco)', () => {
  let app: INestApplication<App>;
  let http: ReturnType<typeof request>;
  let db: pg.Client;
  let fx: Fixture;
  let dispatcher: PushDispatcherType;
  const sender = new FakeSender();
  /** u0..u3; u3 não tem token. */
  const users: { id: string; auth: string; token: string }[] = [];
  const auth = (i: number) => ({ Authorization: `Bearer ${users[i]!.auth}` });

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl();
    process.env.SUPABASE_JWT_SECRET = JWT_SECRET;
    process.env.DRAFT_CLOCK_MS = '0';
    process.env.ROUNDS_CLOCK_MS = '0';
    process.env.PUSH_CLOCK_MS = '0';
    process.env.PUSH_LINEUP_REMINDER_MINUTES = '180';
    delete process.env.SUPABASE_URL;
    delete process.env.SYNC_CRON;
    vi.resetModules();
    const { AppModule } = await import('../../src/app.module.js');
    const { PUSH_SENDER } =
      await import('../../src/notifications/expo-push.client.js');
    const { PushDispatcher } =
      await import('../../src/notifications/push.dispatcher.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PUSH_SENDER)
      .useValue(sender)
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await app.init();
    dispatcher = app.get(PushDispatcher);
    http = request(app.getHttpServer());
    db = await connect();
    for (let i = 0; i < 4; i++) {
      const id = await createAuthUser(db, `p${i}`);
      users.push({
        id,
        auth: await token(id),
        token: `ExponentPushToken[p${i}-${id.slice(0, 8)}]`,
      });
    }
    for (const i of [0, 1, 2]) {
      await http
        .post('/v1/me/push-tokens')
        .set(auth(i))
        .send({ token: users[i]!.token, platform: 'android' })
        .expect(200);
    }
    fx = await seedSports(db, 400);
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await db.end();
  });

  beforeEach(async () => {
    // Cada teste olha só a própria fila.
    await db.query('delete from push_outbox');
    sender.sent = [];
    sender.fail = null;
    sender.dead.clear();
  });

  const outbox = async (kind?: string) =>
    (
      await db.query<OutboxRow>(
        `select user_id, kind::text, title, body, data, sent_at, attempts,
                last_error
           from push_outbox ${kind ? 'where kind = $1' : ''}
          order by created_at`,
        kind ? [kind] : [],
      )
    ).rows;

  describe('draft', () => {
    it('avisa o dono da vez, mas não quem acabou de escolher na virada da cobra', async () => {
      const { leagueId } = await seedLeague(
        db,
        fx,
        users[0]!.id,
        users.slice(1).map((u) => u.id),
        { size: 4 },
      );
      await http
        .post(`/v1/leagues/${leagueId}/draft/order`)
        .set(auth(0))
        .expect(200);
      const started = await http
        .post(`/v1/leagues/${leagueId}/draft/start`)
        .set(auth(0))
        .expect(200);
      const order = started.body.order as {
        teamId: string;
        ownerId: string;
      }[];
      const ownerIndex = (pickNo: number) => {
        // Cobra: 1 2 3 4 4 3 2 1 ...
        const round = Math.ceil(pickNo / 4);
        const pos = (pickNo - 1) % 4;
        const slot = round % 2 === 1 ? pos : 3 - pos;
        return users.findIndex((u) => u.id === order[slot]!.ownerId);
      };
      const expectedTurn = (pickNo: number) =>
        ownerIndex(pickNo) === 3 ? [] : [users[ownerIndex(pickNo)]!.id];

      let rows = await outbox('draft_turn');
      expect(rows.map((r) => r.user_id)).toEqual(expectedTurn(1));
      if (rows[0]) {
        expect(rows[0].title).toBe('Sua vez no draft!');
        expect(rows[0].body).toMatch(/escolha 1 de 72/);
        expect(rows[0].data).toMatchObject({
          url: `/liga/${leagueId}/draft`,
          leagueId,
        });
      }

      // Escolhe até a virada (escolha 4 e 5 são do mesmo time).
      const { rows: free } = await db.query<{ id: string }>(
        `select id from players where season_id = $1 order by name`,
        [fx.seasonId],
      );
      for (let pickNo = 1; pickNo <= 4; pickNo++) {
        await db.query('delete from push_outbox');
        await http
          .post(`/v1/leagues/${leagueId}/draft/picks`)
          .set(auth(ownerIndex(pickNo)))
          .send({ pickNo, playerId: free[pickNo - 1]!.id })
          .expect(201);
        rows = await outbox('draft_turn');
        if (pickNo === 4) {
          // O mesmo time escolhe a 5ª: sem aviso.
          expect(ownerIndex(5)).toBe(ownerIndex(4));
          expect(rows).toEqual([]);
        } else {
          expect(rows.map((r) => r.user_id)).toEqual(expectedTurn(pickNo + 1));
        }
      }
    });
  });

  describe('trocas e lembrete', () => {
    let leagueId: string;
    let t: string[];
    /** Elenco de cada time (15 jogadores). */
    const roster: string[][] = [];

    beforeAll(async () => {
      ({ leagueId, teamIds: t } = await seedLeague(
        db,
        fx,
        users[0]!.id,
        [users[1]!.id, users[3]!.id],
        { size: 4 },
      ));
      await db.query(
        `update leagues set roster_size = 15, name = 'Liga do Push' where id = $1`,
        [leagueId],
      );
      await db.query(`update leagues set status = 'regular' where id = $1`, [
        leagueId,
      ]);
      // 4-3-3 titular + reservas, montado direto no banco.
      const shape: [string, number, number][] = [
        ['GOL', 2, 1],
        ['ZAG', 3, 2],
        ['LAT', 3, 2],
        ['MEI', 4, 3],
        ['ATA', 3, 3],
      ];
      const { rows } = await db.query<{ id: string; position: string }>(
        `select id, position::text from players where season_id = $1
          order by name desc`,
        [fx.seasonId],
      );
      for (const teamId of t) {
        const mine: string[] = [];
        let slot = 1;
        for (const [pos, n, starters] of shape) {
          const pool = rows.filter((r) => r.position === pos);
          for (let k = 0; k < n; k++) {
            const idx = rows.indexOf(pool[k]!);
            const [p] = rows.splice(idx, 1);
            mine.push(p!.id);
            await db.query(
              `insert into roster_slots (league_id, team_id, player_id, slot_no, acquired_via)
               values ($1, $2, $3, $4, 'draft')`,
              [leagueId, teamId, p!.id, slot++],
            );
            await db.query(
              `insert into lineup_slots (league_id, team_id, player_id, role)
               values ($1, $2, $3, $4)`,
              [leagueId, teamId, p!.id, k < starters ? 'starter' : 'bench'],
            );
          }
        }
        roster.push(mine);
      }
    });

    const propose = (from: number, to: number, give: string, get: string) =>
      http
        .post(`/v1/leagues/${leagueId}/trades`)
        .set(auth(from === 2 ? 3 : from))
        .send({ receiverTeamId: t[to], give: [give], get: [get] });

    it('proposta avisa quem recebe; aceite avisa quem propôs', async () => {
      const res = await propose(0, 1, roster[0]![14]!, roster[1]![14]!).expect(
        201,
      );
      let rows = await outbox();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        user_id: users[1]!.id,
        kind: 'trade_received',
        title: 'Proposta de troca',
        data: {
          url: `/liga/${leagueId}?aba=mercado&mercado=trocas`,
          tradeId: res.body.id,
        },
      });
      expect(rows[0]!.body).toMatch(
        /^Time 1 oferece .+ por .+ \(Liga do Push\)\.$/,
      );

      await db.query('delete from push_outbox');
      await http
        .post(`/v1/trades/${res.body.id}/accept`)
        .set(auth(1))
        .expect(200);
      rows = await outbox();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        user_id: users[0]!.id,
        kind: 'trade_accepted',
        title: 'Troca aceita',
      });
      expect(rows[0]!.body).toMatch(/^Time 2 aceitou: chega .+, sai .+/);
    });

    it('quem não tem token não gera notificação', async () => {
      // Time 3 é do u3, sem token.
      await propose(0, 2, roster[0]![13]!, roster[2]![14]!).expect(201);
      expect(await outbox()).toEqual([]);
    });

    it('falha ao enfileirar não derruba a troca (ex.: migração não aplicada)', async () => {
      await db.query('alter table push_outbox rename to push_outbox_fora');
      try {
        const res = await propose(1, 0, roster[1]![13]!, roster[0]![12]!);
        expect(res.status).toBe(201);
      } finally {
        await db.query('alter table push_outbox_fora rename to push_outbox');
      }
    });

    it('lembrete de escalação uma vez por rodada, só para quem joga', async () => {
      const roundId = fx.roundIds[4]!;
      await db.query(
        `insert into matchups (league_id, round_id, stage, home_team_id, away_team_id)
         values ($1, $2, 'league', $3, $4), ($1, $2, 'league', $5, null)`,
        [leagueId, roundId, t[0], t[1], t[2]],
      );
      // Fora da janela (5 h antes): nada.
      await db.query(
        `update rounds set locks_at = now() + interval '5 hours' where id = $1`,
        [roundId],
      );
      expect((await dispatcher.tick({ reminders: true })).reminders).toEqual(
        [],
      );
      await db.query(
        `update rounds set locks_at = now() + interval '2 hours' where id = $1`,
        [roundId],
      );
      await dispatcher.tick({ reminders: true });
      const rows = await outbox('lineup_reminder');
      // u3 (time 3) não tem token; u0 e u1 recebem.
      expect(rows.map((r) => r.user_id).sort()).toEqual(
        [users[0]!.id, users[1]!.id].sort(),
      );
      expect(rows[0]!.title).toMatch(/^Rodada \d+ fecha /);
      expect(rows[0]!.body).toBe(
        'Confira a escalação de Liga do Push antes da trava.',
      );
      expect(rows[0]!.data).toMatchObject({
        url: `/liga/${leagueId}?aba=escalacao`,
      });
      // E já foram enviadas na mesma volta.
      expect(rows.every((r) => r.sent_at !== null)).toBe(true);

      await db.query('delete from push_outbox');
      expect((await dispatcher.tick({ reminders: true })).reminders).toEqual(
        [],
      );
      expect(await outbox()).toEqual([]);
      await db.query(
        `update rounds set locks_at = null, lineup_reminder_at = null where id = $1`,
        [roundId],
      );
    });
  });

  describe('envio', () => {
    const enqueue = async (userIdx: number, expiresIn = '1 hour') => {
      await db.query(
        `insert into push_outbox (user_id, kind, title, body, data, expires_at)
         values ($1, 'trade_received', 'Título', 'Corpo', '{"url":"/x"}',
                 now() + $2::interval)`,
        [users[userIdx]!.id, expiresIn],
      );
    };

    it('envia para todos os aparelhos e marca como enviada', async () => {
      await db.query(
        `insert into push_tokens (user_id, expo_token, platform)
         values ($1, 'ExponentPushToken[segundo]', 'ios')`,
        [users[0]!.id],
      );
      await enqueue(0);
      const res = await dispatcher.tick({ reminders: false });
      expect(res).toMatchObject({ sent: 1, failed: 0 });
      expect(sender.sent.map((m) => m.to).sort()).toEqual(
        [users[0]!.token, 'ExponentPushToken[segundo]'].sort(),
      );
      expect(sender.sent[0]).toMatchObject({
        title: 'Título',
        body: 'Corpo',
        data: { url: '/x' },
        priority: 'high',
        channelId: 'default',
      });
      expect(sender.sent[0]!.ttl).toBeGreaterThan(3500);
      const [row] = await outbox();
      expect(row).toMatchObject({ attempts: 1, last_error: null });
      expect(row!.sent_at).not.toBeNull();
      // Nada mais a enviar.
      expect((await dispatcher.tick({ reminders: false })).sent).toBe(0);
      await db.query(
        `delete from push_tokens where expo_token = 'ExponentPushToken[segundo]'`,
      );
    });

    it('apaga o token de aparelho não registrado', async () => {
      const dead = 'ExponentPushToken[morto]';
      await db.query(
        `insert into push_tokens (user_id, expo_token, platform)
         values ($1, $2, 'android')`,
        [users[1]!.id, dead],
      );
      sender.dead.add(dead);
      await enqueue(1);
      const res = await dispatcher.tick({ reminders: false });
      // O outro aparelho do u1 recebeu.
      expect(res).toMatchObject({ sent: 1, tokensRemoved: 1 });
      const { rowCount } = await db.query(
        'select 1 from push_tokens where expo_token = $1',
        [dead],
      );
      expect(rowCount).toBe(0);
    });

    it('Expo fora: volta para a fila e desiste depois de 3 tentativas', async () => {
      sender.fail = new Error('Expo recusou o envio: HTTP 503');
      await enqueue(2);
      for (let attempt = 1; attempt <= 3; attempt++) {
        const res = await dispatcher.tick({ reminders: false });
        expect(res).toMatchObject({ sent: 0, failed: 1 });
        const [row] = await outbox();
        expect(row).toMatchObject({
          attempts: attempt,
          last_error: 'Expo recusou o envio: HTTP 503',
        });
        expect(row!.sent_at === null).toBe(attempt < 3);
      }
      sender.fail = null;
      expect((await dispatcher.tick({ reminders: false })).sent).toBe(0);
      expect(sender.sent).toEqual([]);
    });

    it('vencida não sai; token removido depois do enfileiramento também não', async () => {
      await enqueue(0, '-1 minute');
      await db.query(
        `insert into push_outbox (user_id, kind, title, body, expires_at)
         values ($1, 'trade_received', 't', 'b', now() + interval '1 hour')`,
        [users[3]!.id],
      );
      const res = await dispatcher.tick({ reminders: false });
      expect(res).toMatchObject({ sent: 0, failed: 0 });
      expect(sender.sent).toEqual([]);
      const rows = await outbox();
      expect(
        rows
          .map((r) => r.last_error)
          .sort((a, b) => (a ?? '').localeCompare(b ?? '')),
      ).toEqual(['expirou', 'sem token']);
      expect(rows.every((r) => r.sent_at !== null)).toBe(true);
    });
  });
});
