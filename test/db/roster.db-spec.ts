import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import {
  connect,
  createAuthUser,
  expectPgError,
  type Fixture,
  seedLeague,
  seedSports,
  testDatabaseUrl,
} from './helpers.js';

const JWT_SECRET = 'segredo-de-teste-com-mais-de-32-caracteres!!';
const SERVICE_KEY = 'chave-de-servico-de-teste';
/** Admin da plataforma (ADMIN_USER_IDS): o comissário da liga, r0. */
const ADMIN_ID = randomUUID();

async function token(sub: string) {
  return new SignJWT({ role: 'authenticated' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

type Pos = 'GOL' | 'ZAG' | 'LAT' | 'MEI' | 'ATA';
/** Elenco de 15: 4-3-3 titular + GOL, ZAG, LAT e MEI no banco. */
const SHAPE: [Pos, number][] = [
  ['GOL', 2],
  ['ZAG', 3],
  ['LAT', 3],
  ['MEI', 4],
  ['ATA', 3],
];
const STARTERS: Record<Pos, number> = {
  GOL: 1,
  ZAG: 2,
  LAT: 2,
  MEI: 3,
  ATA: 3,
};

interface LineupBody {
  lineupVersion: number;
  starters: { playerId: string; position: string }[];
  bench: { playerId: string; position: string }[];
}

/**
 * Liga de 4 times com elenco de 15, montada direto no banco. Rodadas sem
 * locks_at: a janela da free agency começa aberta.
 */
describe('free agency e trocas (banco)', () => {
  let app: INestApplication<App>;
  let http: ReturnType<typeof request>;
  let db: pg.Client;
  let fx: Fixture;
  const users: { id: string; auth: string }[] = [];
  const auth = (i: number) => ({ Authorization: `Bearer ${users[i]!.auth}` });
  let leagueId: string;
  let t: string[];
  /** Elenco inicial de cada time, por posição. */
  const roster: Record<Pos, string[]>[] = [];
  /** Free agents por posição. */
  const free: Record<Pos, string[]> = {
    GOL: [],
    ZAG: [],
    LAT: [],
    MEI: [],
    ATA: [],
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl();
    process.env.SUPABASE_JWT_SECRET = JWT_SECRET;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    process.env.DRAFT_CLOCK_MS = '0';
    process.env.ROUNDS_CLOCK_MS = '0';
    process.env.PUSH_CLOCK_MS = '0';
    process.env.ADMIN_USER_IDS = ADMIN_ID;
    delete process.env.SUPABASE_URL;
    delete process.env.SYNC_CRON;
    vi.resetModules();
    const { AppModule } = await import('../../src/app.module.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await app.init();
    http = request(app.getHttpServer());
    db = await connect();
    for (let i = 0; i < 4; i++) {
      const id = await createAuthUser(
        db,
        `r${i}`,
        i === 0 ? ADMIN_ID : undefined,
      );
      users.push({ id, auth: await token(id) });
    }
    fx = await seedSports(db, 120);
    ({ leagueId, teamIds: t } = await seedLeague(
      db,
      fx,
      users[0]!.id,
      users.slice(1).map((u) => u.id),
      { size: 4 },
    ));
    await db.query(`update leagues set roster_size = 15 where id = $1`, [
      leagueId,
    ]);
    await db.query(`update leagues set status = 'regular' where id = $1`, [
      leagueId,
    ]);
    const { rows } = await db.query<{ id: string; position: Pos }>(
      `select id, position from players where season_id = $1 order by name`,
      [fx.seasonId],
    );
    const pool: Record<Pos, string[]> = {
      GOL: [],
      ZAG: [],
      LAT: [],
      MEI: [],
      ATA: [],
    };
    for (const r of rows) pool[r.position].push(r.id);
    for (const teamId of t) {
      const mine: Record<Pos, string[]> = {
        GOL: [],
        ZAG: [],
        LAT: [],
        MEI: [],
        ATA: [],
      };
      let slot = 1;
      for (const [pos, n] of SHAPE) {
        for (let k = 0; k < n; k++) {
          const playerId = pool[pos].shift()!;
          mine[pos].push(playerId);
          await db.query(
            `insert into roster_slots (league_id, team_id, player_id, slot_no, acquired_via)
             values ($1, $2, $3, $4, 'draft')`,
            [leagueId, teamId, playerId, slot++],
          );
          await db.query(
            `insert into lineup_slots (league_id, team_id, player_id, role)
             values ($1, $2, $3, $4)`,
            [
              leagueId,
              teamId,
              playerId,
              k < STARTERS[pos] ? 'starter' : 'bench',
            ],
          );
        }
      }
      roster.push(mine);
    }
    Object.assign(free, pool);
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await db.end();
  });

  const lineup = async (i: number): Promise<LineupBody> =>
    (await http.get(`/v1/teams/${t[i]}/lineup`).set(auth(i)).expect(200))
      .body as LineupBody;
  const starterIds = async (i: number) =>
    (await lineup(i)).starters.map((s) => s.playerId);
  const sign = (i: number, addPlayerId: string, dropPlayerId?: string) =>
    http
      .post(`/v1/teams/${t[i]}/free-agency`)
      .set(auth(i))
      .send({ addPlayerId, ...(dropPlayerId ? { dropPlayerId } : {}) });
  const drop = (i: number, playerId: string) =>
    http.post(`/v1/teams/${t[i]}/drops`).set(auth(i)).send({ playerId });
  const propose = (
    i: number,
    receiver: number,
    give: string[],
    get: string[],
  ) =>
    http
      .post(`/v1/leagues/${leagueId}/trades`)
      .set(auth(i))
      .send({ receiverTeamId: t[receiver], give, get });

  describe('free agency', () => {
    it('lista os free agents com a janela aberta', async () => {
      const res = await http
        .get(`/v1/leagues/${leagueId}/free-agents?position=ATA&limit=200`)
        .set(auth(1))
        .expect(200);
      expect(res.body.window).toMatchObject({ open: true, reason: null });
      expect(res.body.myTeamId).toBe(t[1]);
      expect(res.body.rosterSize).toBe(15);
      expect(res.body.myRosterCount).toBe(15);
      const ids = (res.body.items as { id: string }[]).map((p) => p.id);
      expect(ids.sort()).toEqual([...free.ATA].sort());
      expect(res.body.total).toBe(free.ATA.length);
    });

    it('quem não é da liga não vê', async () => {
      const outsider = await createAuthUser(db, 'fora');
      await http
        .get(`/v1/leagues/${leagueId}/free-agents`)
        .set({ Authorization: `Bearer ${await token(outsider)}` })
        .expect(404);
    });

    it('elenco cheio exige dispensa na mesma operação', async () => {
      const res = await sign(1, free.ATA[0]!).expect(409);
      expect(res.body.code).toBe('ROSTER_FULL');
    });

    it('só o dono contrata', async () => {
      const res = await http
        .post(`/v1/teams/${t[1]}/free-agency`)
        .set(auth(2))
        .send({ addPlayerId: free.ATA[0], dropPlayerId: roster[1]!.ATA[0] })
        .expect(403);
      expect(res.body.code).toBe('FORBIDDEN');
    });

    it('troca titular por free agent: o contratado assume a vaga', async () => {
      const out = roster[1]!.ATA[0]!;
      const inn = free.ATA.shift()!;
      const before = await lineup(1);
      const res = await sign(1, inn, out).expect(200);
      expect(res.body).toMatchObject({
        teamId: t[1],
        added: { playerId: inn, position: 'ATA' },
        dropped: { playerId: out },
        rosterCount: 15,
        rosterSize: 15,
        lineupVersion: before.lineupVersion + 1,
      });
      expect(res.body.droppedBlockedUntil).toBeTruthy();
      const after = await lineup(1);
      expect(after.starters.map((s) => s.playerId)).toContain(inn);
      expect(after.starters.map((s) => s.playerId)).not.toContain(out);
      expect(after.starters).toHaveLength(11);
      expect(after.bench).toHaveLength(4);
      roster[1]!.ATA[0] = inn;

      const { rows } = await db.query<{ type: string; round_id: string }>(
        `select type, round_id from roster_transactions
          where team_id = $1 and type in ('add', 'drop') order by created_at`,
        [t[1]],
      );
      expect(rows.map((r) => r.type).sort()).toEqual(['add', 'drop']);
      expect(rows.every((r) => r.round_id === fx.roundIds[0])).toBe(true);

      // Bloqueado 24 h só para quem dispensou.
      const blocked = await sign(1, out, roster[1]!.MEI[3]).expect(409);
      expect(blocked.body.code).toBe('PLAYER_BLOCKED');
      const list = await http
        .get(`/v1/leagues/${leagueId}/free-agents?position=ATA&limit=200`)
        .set(auth(1))
        .expect(200);
      const entry = (
        list.body.items as { id: string; blockedUntil: string | null }[]
      ).find((p) => p.id === out);
      expect(entry?.blockedUntil).toBeTruthy();
      // Outro time pode contratá-lo na hora.
      await sign(2, out, roster[2]!.ATA[2]).expect(200);
      roster[2]!.ATA[2] = out;
    });

    it('jogador de outro elenco não é free agent', async () => {
      const res = await sign(3, roster[0]!.MEI[0]!, roster[3]!.MEI[3]).expect(
        409,
      );
      expect(res.body.code).toBe('PLAYER_TAKEN');
    });

    it('dispensa simples: reserva da posição assume e abre vaga', async () => {
      const gk = roster[3]!.GOL[0]!;
      const res = await drop(3, gk).expect(200);
      expect(res.body).toMatchObject({ added: null, rosterCount: 14 });
      const starters = await starterIds(3);
      expect(starters).toContain(roster[3]!.GOL[1]);
      expect(starters).not.toContain(gk);
      roster[3]!.GOL.shift();
      // Com vaga, contrata sem dispensar; vai para o banco (GOL já tem titular).
      const inn = free.GOL.shift()!;
      await sign(3, inn).expect(200);
      const after = await lineup(3);
      expect(after.bench.map((b) => b.playerId)).toContain(inn);
      roster[3]!.GOL.push(inn);
    });

    it('dispensar quem não é do elenco dá NOT_ON_ROSTER', async () => {
      const res = await drop(3, free.MEI[0]!).expect(409);
      expect(res.body.code).toBe('NOT_ON_ROSTER');
    });

    it('dois times no mesmo free agent: só o primeiro leva', async () => {
      const target = free.LAT.shift()!;
      const [a, b] = await Promise.all([
        sign(1, target, roster[1]!.LAT[2]),
        sign(2, target, roster[2]!.LAT[2]),
      ]);
      const statuses = [a.status, b.status].sort((x, y) => x - y);
      expect(statuses).toEqual([200, 409]);
      const loser = a.status === 409 ? a : b;
      expect(loser.body.code).toBe('PLAYER_TAKEN');
      const winner = a.status === 200 ? 1 : 2;
      const loserIdx = winner === 1 ? 2 : 1;
      // A dispensa de quem perdeu foi desfeita junto.
      const { rows } = await db.query(
        `select 1 from roster_slots where team_id = $1 and player_id = $2`,
        [t[loserIdx], roster[loserIdx]!.LAT[2]],
      );
      expect(rows).toHaveLength(1);
      roster[winner]!.LAT[2] = target;
    });

    it('o elenco nunca passa do tamanho da liga, nem no banco', async () => {
      await expectPgError(
        db.query(
          `insert into roster_slots (league_id, team_id, player_id, slot_no, acquired_via)
           values ($1, $2, $3, 16, 'free_agency')`,
          [leagueId, t[0], free.MEI[0]],
        ),
        '23514',
      );
    });

    it('janela fechada com rodada em andamento e antes do horário fixo', async () => {
      await db.query(`update rounds set status = 'locked' where id = $1`, [
        fx.roundIds[0],
      ]);
      let res = await drop(0, roster[0]!.MEI[3]!).expect(409);
      expect(res.body.code).toBe('WINDOW_CLOSED');
      expect(res.body.details[0].reason).toBe('ROUND_IN_PROGRESS');

      await db.query(
        `update rounds set status = 'closed', closed_at = now(),
                fa_opens_at = now() + interval '2 hours' where id = $1`,
        [fx.roundIds[0]],
      );
      res = await drop(0, roster[0]!.MEI[3]!).expect(409);
      expect(res.body.details[0].reason).toBe('NOT_OPEN_YET');
      const list = await http
        .get(`/v1/leagues/${leagueId}/free-agents`)
        .set(auth(0))
        .expect(200);
      expect(list.body.window).toMatchObject({
        open: false,
        reason: 'NOT_OPEN_YET',
      });
      expect(list.body.window.opensAt).toBeTruthy();

      await db.query(
        `update rounds set fa_opens_at = now() - interval '1 minute' where id = $1`,
        [fx.roundIds[0]],
      );
      const ok = await http
        .get(`/v1/leagues/${leagueId}/free-agents`)
        .set(auth(0))
        .expect(200);
      expect(ok.body.window.open).toBe(true);
    });

    describe('mercado global (admin)', () => {
      const market = (i: number, mode: string) =>
        http.put('/v1/admin/market').set(auth(i)).send({ mode });
      let previousCurrent: string | null = null;

      beforeAll(async () => {
        // GET/PUT do mercado olham a temporada atual: a deste teste vira a
        // atual até o fim do bloco.
        const { rows } = await db.query<{ id: string }>(
          `select id from seasons where is_current`,
        );
        previousCurrent = rows[0]?.id ?? null;
        await db.query(
          `update seasons set is_current = false where is_current`,
        );
        await db.query(`update seasons set is_current = true where id = $1`, [
          fx.seasonId,
        ]);
      });

      afterAll(async () => {
        await db.query(`update market_settings set mode = 'auto'`);
        await db.query(`update seasons set is_current = false where id = $1`, [
          fx.seasonId,
        ]);
        if (previousCurrent) {
          await db.query(`update seasons set is_current = true where id = $1`, [
            previousCurrent,
          ]);
        }
      });

      it('painel do admin: retrato do servidor e operações, só para admin', async () => {
        await http.get('/v1/admin/overview').set(auth(1)).expect(403);
        await http.post('/v1/admin/rounds/tick').set(auth(1)).expect(403);
        const res = await http
          .get('/v1/admin/overview')
          .set(auth(0))
          .expect(200);
        expect(res.body).toMatchObject({
          environment: {
            nodeEnv: 'test',
            replay: false,
            serviceKeyConfigured: true,
            admins: 1,
            syncCron: null,
          },
          clocks: { draftMs: 0, roundsMs: 0, pushMs: 0 },
          market: { mode: 'auto' },
        });
        expect(res.body.season.rounds).toBeDefined();
        expect(res.body.leagues.regular).toBeGreaterThanOrEqual(1);
        // Nenhum segredo sai no painel.
        expect(JSON.stringify(res.body)).not.toContain(SERVICE_KEY);
        expect(JSON.stringify(res.body)).not.toContain(JWT_SECRET);

        const tick = await http
          .post('/v1/admin/rounds/tick')
          .set(auth(0))
          .expect(200);
        expect(tick.body).toHaveProperty('locked');
        const replay = await http
          .post('/v1/admin/replay/advance')
          .set(auth(0))
          .expect(403);
        expect(replay.body.code).toBe('REPLAY_DISABLED');
        await http
          .post('/v1/admin/replay/reset')
          .set(auth(0))
          .send({ from: 0 })
          .expect(400);
      });

      it('só admin muda; /v1/me diz quem é admin', async () => {
        await market(1, 'closed').expect(403);
        await market(0, 'fechado').expect(400);
        const me = await http.get('/v1/me').set(auth(0)).expect(200);
        expect(me.body.isAdmin).toBe(true);
        const other = await http.get('/v1/me').set(auth(1)).expect(200);
        expect(other.body.isAdmin).toBe(false);
      });

      it('admin abre antes do horário fixo, fecha e volta ao automático', async () => {
        await db.query(
          `update rounds set fa_opens_at = now() + interval '2 hours' where id = $1`,
          [fx.roundIds[0]],
        );
        let res = await market(0, 'open').expect(200);
        expect(res.body).toMatchObject({
          open: true,
          mode: 'open',
          reason: null,
        });

        res = await market(0, 'closed').expect(200);
        expect(res.body).toMatchObject({
          open: false,
          mode: 'closed',
          reason: 'ADMIN_CLOSED',
        });
        const blocked = await drop(1, roster[1]!.MEI[3]!).expect(409);
        expect(blocked.body.code).toBe('WINDOW_CLOSED');
        expect(blocked.body.details[0].reason).toBe('ADMIN_CLOSED');
        const state = await http.get('/v1/market').set(auth(2)).expect(200);
        expect(state.body.reason).toBe('ADMIN_CLOSED');
        const list = await http
          .get(`/v1/leagues/${leagueId}/free-agents`)
          .set(auth(2))
          .expect(200);
        expect(list.body.window).toMatchObject({ open: false, mode: 'closed' });

        // Os donos de time foram avisados da abertura e do fechamento.
        const { rows: notes } = await db.query<{ title: string }>(
          `select title from notifications
            where user_id = $1 and kind = 'market_changed' order by created_at`,
          [users[1]!.id],
        );
        expect(notes.map((n) => n.title)).toEqual([
          'Mercado aberto',
          'Mercado fechado',
        ]);
        const { rows: events } = await db.query(
          `select 1 from realtime.messages where topic = $1 and event = 'market_changed'`,
          [`league:${leagueId}`],
        );
        expect(events.length).toBeGreaterThanOrEqual(2);

        // Automático: volta a esperar o horário fixo.
        res = await market(0, 'auto').expect(200);
        expect(res.body).toMatchObject({
          open: false,
          reason: 'NOT_OPEN_YET',
        });
        await db.query(
          `update rounds set fa_opens_at = now() - interval '1 minute' where id = $1`,
          [fx.roundIds[0]],
        );
        res = await market(0, 'auto').expect(200);
        expect(res.body.open).toBe(true);
      });

      it('rodada em andamento fecha mesmo com o mercado aberto pelo admin', async () => {
        await market(0, 'open').expect(200);
        await db.query(`update rounds set status = 'locked' where id = $1`, [
          fx.roundIds[1],
        ]);
        const res = await drop(0, roster[0]!.MEI[3]!).expect(409);
        expect(res.body.details[0].reason).toBe('ROUND_IN_PROGRESS');
        await db.query(`update rounds set status = 'scheduled' where id = $1`, [
          fx.roundIds[1],
        ]);
        await market(0, 'auto').expect(200);
      });
    });

    it('avisa a liga pelo Realtime', async () => {
      const { rows } = await db.query<{ event: string }>(
        `select event from realtime.messages where topic = $1`,
        [`league:${leagueId}`],
      );
      const events = rows.map((r) => r.event);
      expect(events).toContain('player_added');
      expect(events).toContain('player_dropped');
    });

    it('histórico da liga', async () => {
      const res = await http
        .get(`/v1/leagues/${leagueId}/transactions?limit=100`)
        .set(auth(2))
        .expect(200);
      const types = (res.body as { type: string }[]).map((r) => r.type);
      expect(types).toContain('add');
      expect(types).toContain('drop');
      expect(res.body[0]).toMatchObject({
        player: { name: expect.any(String) },
        round: 1,
      });
    });
  });

  describe('trocas', () => {
    let tradeId: string;

    it('proposta: os dois lados veem, os outros não', async () => {
      const res = await propose(
        0,
        1,
        [roster[0]!.MEI[0]!],
        [roster[1]!.ATA[1]!],
      ).expect(201);
      tradeId = res.body.id;
      expect(res.body).toMatchObject({
        status: 'pending',
        myRole: 'proposer',
        proposer: { teamId: t[0], gives: [{ playerId: roster[0]!.MEI[0] }] },
        receiver: { teamId: t[1], gives: [{ playerId: roster[1]!.ATA[1] }] },
      });
      const theirs = await http
        .get(`/v1/leagues/${leagueId}/trades`)
        .set(auth(1))
        .expect(200);
      expect(theirs.body.map((x: { id: string }) => x.id)).toContain(tradeId);
      expect(theirs.body[0].myRole).toBe('receiver');
      const others = await http
        .get(`/v1/leagues/${leagueId}/trades`)
        .set(auth(2))
        .expect(200);
      expect(others.body).toEqual([]);
      await http.get(`/v1/trades/${tradeId}`).set(auth(2)).expect(404);
    });

    it('proposta inválida', async () => {
      let res = await propose(
        0,
        1,
        [roster[2]!.MEI[0]!],
        [roster[1]!.ATA[1]!],
      ).expect(409);
      expect(res.body.code).toBe('NOT_ON_ROSTER');
      // 2 por 1 com elenco de 15 cheio do lado que recebe dois.
      res = await propose(
        0,
        1,
        [roster[0]!.MEI[1]!],
        [roster[1]!.MEI[0]!, roster[1]!.MEI[1]!],
      ).expect(409);
      expect(res.body.code).toBe('ROSTER_FULL');
      res = await propose(
        0,
        0,
        [roster[0]!.MEI[1]!],
        [roster[0]!.MEI[2]!],
      ).expect(400);
      res = await propose(0, 1, [], [roster[1]!.MEI[0]!]).expect(400);
      expect(res.body.code).toBe('VALIDATION');
    });

    it('quem propôs não aceita nem recusa; quem recebeu não cancela', async () => {
      await http.post(`/v1/trades/${tradeId}/accept`).set(auth(0)).expect(403);
      await http.post(`/v1/trades/${tradeId}/reject`).set(auth(0)).expect(403);
      await http.post(`/v1/trades/${tradeId}/cancel`).set(auth(1)).expect(403);
      await http.post(`/v1/trades/${tradeId}/accept`).set(auth(2)).expect(404);
    });

    it('aceite troca os jogadores e ajusta as duas escalações', async () => {
      const mei = roster[0]!.MEI[0]!;
      const ata = roster[1]!.ATA[1]!;
      // Outra proposta com o mesmo jogador fica inválida depois do aceite.
      const rival = await propose(2, 1, [roster[2]!.ATA[0]!], [ata]).expect(
        201,
      );
      const res = await http
        .post(`/v1/trades/${tradeId}/accept`)
        .set(auth(1))
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'accepted',
        myRole: 'receiver',
      });

      const owners = await db.query<{ player_id: string; team_id: string }>(
        `select player_id, team_id from roster_slots where player_id = any($1)`,
        [[mei, ata]],
      );
      const ownerOf = new Map(owners.rows.map((r) => [r.player_id, r.team_id]));
      expect(ownerOf.get(mei)).toBe(t[1]);
      expect(ownerOf.get(ata)).toBe(t[0]);

      // Time 0 perdeu um MEI titular e ganhou um ATA: o MEI reserva assume,
      // o ATA vai para o banco.
      const l0 = await lineup(0);
      expect(l0.starters).toHaveLength(11);
      expect(l0.starters.map((s) => s.playerId)).toContain(roster[0]!.MEI[3]);
      expect(l0.bench.map((b) => b.playerId)).toContain(ata);
      // Time 1 perdeu um ATA titular sem ATA reserva: buraco; o MEI vai ao banco.
      const l1 = await lineup(1);
      expect(l1.starters).toHaveLength(10);
      expect(l1.bench.map((b) => b.playerId)).toContain(mei);

      const { rows } = await db.query<{ type: string }>(
        `select type from roster_transactions where trade_id = $1`,
        [tradeId],
      );
      expect(rows.map((r) => r.type).sort()).toEqual([
        'trade_in',
        'trade_in',
        'trade_out',
        'trade_out',
      ]);
      const r2 = await http
        .get(`/v1/trades/${rival.body.id}`)
        .set(auth(2))
        .expect(200);
      expect(r2.body.status).toBe('invalidated');
      // Aceita é pública na liga.
      await http.get(`/v1/trades/${tradeId}`).set(auth(3)).expect(200);
      await http.post(`/v1/trades/${tradeId}/accept`).set(auth(1)).expect(409);
      roster[0]!.MEI.splice(0, 1);
      roster[0]!.ATA.push(ata);
      roster[1]!.ATA.splice(1, 1);
      roster[1]!.MEI.push(mei);
    });

    it('recusa e cancelamento', async () => {
      const a = await propose(
        2,
        3,
        [roster[2]!.MEI[0]!],
        [roster[3]!.MEI[0]!],
      ).expect(201);
      const rej = await http
        .post(`/v1/trades/${a.body.id}/reject`)
        .set(auth(3))
        .expect(200);
      expect(rej.body.status).toBe('rejected');
      const b = await propose(
        2,
        3,
        [roster[2]!.MEI[0]!],
        [roster[3]!.MEI[0]!],
      ).expect(201);
      const can = await http
        .post(`/v1/trades/${b.body.id}/cancel`)
        .set(auth(2))
        .expect(200);
      expect(can.body.status).toBe('cancelled');
      const again = await http
        .post(`/v1/trades/${b.body.id}/cancel`)
        .set(auth(2))
        .expect(409);
      expect(again.body.code).toBe('TRADE_NOT_PENDING');
    });

    it('dispensar um jogador oferecido invalida a proposta', async () => {
      const p = await propose(
        2,
        3,
        [roster[2]!.MEI[1]!],
        [roster[3]!.MEI[1]!],
      ).expect(201);
      await drop(3, roster[3]!.MEI[1]!).expect(200);
      roster[3]!.MEI.splice(1, 1);
      const res = await http
        .post(`/v1/trades/${p.body.id}/accept`)
        .set(auth(3))
        .expect(409);
      expect(res.body.code).toBe('TRADE_NOT_PENDING');
      const got = await http
        .get(`/v1/trades/${p.body.id}`)
        .set(auth(2))
        .expect(200);
      expect(got.body.status).toBe('invalidated');
    });

    it('aceite com rodada em andamento dá ROUND_LOCKED e a trava expira a proposta', async () => {
      const p = await propose(
        2,
        3,
        [roster[2]!.MEI[2]!],
        [roster[3]!.MEI[2]!],
      ).expect(201);
      await db.query(`update rounds set status = 'locked' where id = $1`, [
        fx.roundIds[1],
      ]);
      const res = await http
        .post(`/v1/trades/${p.body.id}/accept`)
        .set(auth(3))
        .expect(409);
      expect(res.body.code).toBe('ROUND_LOCKED');
      await db.query(`update rounds set status = 'scheduled' where id = $1`, [
        fx.roundIds[1],
      ]);
      await http
        .post(`/v1/trades/${p.body.id}/cancel`)
        .set(auth(2))
        .expect(200);
    });

    it('mata-mata: sem trocas; vivo contrata, eliminado congelado', async () => {
      await db.query(`update leagues set status = 'playoffs' where id = $1`, [
        leagueId,
      ]);
      await db.query(`update teams set eliminated_at = now() where id = $1`, [
        t[3],
      ]);
      const res = await propose(
        0,
        1,
        [roster[0]!.MEI[1]!],
        [roster[1]!.MEI[0]!],
      ).expect(409);
      expect(res.body.code).toBe('TRADES_CLOSED');
      const frozen = await sign(3, free.MEI[0]!, roster[3]!.MEI[0]).expect(409);
      expect(frozen.body.code).toBe('TEAM_FROZEN');
      await sign(2, free.MEI.shift()!, roster[2]!.MEI[3]).expect(200);
      // Última defesa no banco: transação de troca recusada.
      await expectPgError(
        db.query(
          `insert into roster_transactions (league_id, team_id, player_id, type)
           values ($1, $2, $3, 'trade_in')`,
          [leagueId, t[0], roster[0]!.MEI[1]],
        ),
        '55000',
      );
    });
  });
});
