import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SignJWT } from 'jose';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { DraftClock as DraftClockType } from '../../src/draft/draft.clock.js';
import {
  allowedPositions,
  countPositions,
  type Position,
  slotForPick,
} from '../../src/draft/draft-rules.js';
import { FORMATIONS, type FormationCode } from '../../src/sports/formations.js';
import {
  asUser,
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

/** Sobe uma instância da API (o relógio só liga com clockMs > 0). */
async function bootApp(clockMs = 0) {
  process.env.DATABASE_URL = testDatabaseUrl();
  process.env.SUPABASE_JWT_SECRET = JWT_SECRET;
  process.env.DRAFT_CLOCK_MS = String(clockMs);
  process.env.PUSH_CLOCK_MS = '0';
  delete process.env.SUPABASE_URL;
  delete process.env.SYNC_CRON;
  // O ConfigModule lê o ambiente quando o módulo é avaliado: módulos novos
  // para cada instância, como um processo novo.
  vi.resetModules();
  const { AppModule } = await import('../../src/app.module.js');
  const { DraftClock } = await import('../../src/draft/draft.clock.js');
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  await app.init();
  return { app, clock: app.get<DraftClockType>(DraftClock) };
}

interface State {
  status: string;
  currentPick: {
    pickNo: number;
    round: number;
    teamId: string;
    deadline: string | null;
    clockStartsAt: string | null;
  } | null;
  order: {
    slot: number;
    teamId: string;
    ownerId: string | null;
    autoDraft: boolean;
  }[];
  picks: {
    pickNo: number;
    teamId: string;
    playerId: string;
    position: Position;
    madeBy: string;
  }[];
  totalPicks: number;
  serverNow: string;
  pausedRemainingMs: number | null;
  pauseReason: string | null;
  roundBreak: boolean;
  simulated: boolean;
  teams: { teamId: string; ready: boolean; autoDraft: boolean }[];
}

describe('draft ao vivo (banco)', () => {
  let app: INestApplication<App>;
  let clock: DraftClockType;
  let db: pg.Client;
  let http: ReturnType<typeof request>;
  let fx: Fixture;
  /** 12 usuários: u0 é o comissário. */
  const users: { id: string; auth: string }[] = [];
  const auth = (i: number) => ({ Authorization: `Bearer ${users[i]!.auth}` });

  beforeAll(async () => {
    ({ app, clock } = await bootApp(0));
    http = request(app.getHttpServer());
    db = await connect();
    for (let i = 0; i < 13; i++) {
      const id = await createAuthUser(db, `u${i}`);
      users.push({ id, auth: await token(id) });
    }
    // 400 jogadores (80 por posição) com pontos da temporada anterior
    // distintos, para a escolha automática ter uma ordem conhecida.
    fx = await seedSports(db, 400);
    await db.query(
      `update players set prev_season_points = (random() * 200)::numeric(7,2)
        where season_id = $1`,
      [fx.seasonId],
    );
  });

  afterAll(async () => {
    await app.close();
    await db.end();
  });

  /** Liga com n times (u0 comissário + u1..u(n-1)). */
  async function league(
    n: number,
    opts: { pickSeconds?: number; roundBreak?: boolean } = {},
  ) {
    const owners = users.slice(1, n).map((u) => u.id);
    const l = await seedLeague(db, fx, users[0]!.id, owners, { size: 12 });
    // A pausa entre rodadas fica desligada nos testes que não são dela.
    await db.query('update leagues set draft_round_break = $2 where id = $1', [
      l.leagueId,
      opts.roundBreak ?? false,
    ]);
    if (opts.pickSeconds) {
      await db.query('update leagues set pick_seconds = $2 where id = $1', [
        l.leagueId,
        opts.pickSeconds,
      ]);
    }
    return l;
  }

  const state = async (leagueId: string, as = 0): Promise<State> =>
    (await http.get(`/v1/leagues/${leagueId}/draft`).set(auth(as)).expect(200))
      .body as State;

  /** Começa sem sortear antes (para testar a recusa). */
  const startOnly = (leagueId: string) =>
    http.post(`/v1/leagues/${leagueId}/draft/start`).set(auth(0));

  /**
   * Sorteia a ordem (se ainda não foi sorteada; 409 é ignorado) e devolve
   * o início pronto para os .expect(): (await ordered(id)).start().
   */
  const ordered = async (leagueId: string) => {
    await http.post(`/v1/leagues/${leagueId}/draft/order`).set(auth(0));
    return { start: () => startOnly(leagueId) };
  };

  /** Índice do usuário dono do time na vez. */
  const ownerOnClock = (s: State) => {
    const team = s.order.find((o) => o.teamId === s.currentPick!.teamId)!;
    return users.findIndex((u) => u.id === team.ownerId);
  };

  /** Prazo vencido além da tolerância (o relógio já pode agir). */
  const expire = (leagueId: string, seconds = 5) =>
    db.query(
      `update drafts set pick_deadline = now() - make_interval(secs => $2)
        where league_id = $1`,
      [leagueId, seconds],
    );

  /** Um jogador livre que cabe no elenco do time na vez. */
  async function freePlayerFor(s: State, offset = 0): Promise<string> {
    const mine = s.picks
      .filter((p) => p.teamId === s.currentPick!.teamId)
      .map((p) => p.position);
    const allowed = allowedPositions(countPositions(mine), mine.length);
    const { rows } = await db.query<{ id: string }>(
      `select p.id from players p
        where p.season_id = $1 and p.position = any($2::player_position[])
          and not (p.id = any($3::uuid[]))
        order by random() limit 1 offset $4`,
      [fx.seasonId, allowed, s.picks.map((p) => p.playerId), offset],
    );
    return rows[0]!.id;
  }

  const messages = async (leagueId: string) =>
    (
      await db.query<{ event: string; payload: Record<string, unknown> }>(
        `select event, payload from realtime.messages
          where topic = $1 order by id`,
        [`draft:${leagueId}`],
      )
    ).rows;

  // -------------------------------------------------------------------------

  describe('agendar e começar', () => {
    it('só o comissário marca; data no passado é recusada', async () => {
      const { leagueId } = await league(4);
      const future = new Date(Date.now() + 3_600_000).toISOString();
      await http
        .put(`/v1/leagues/${leagueId}/draft`)
        .set(auth(1))
        .send({ scheduledAt: future })
        .expect(403);
      await http
        .put(`/v1/leagues/${leagueId}/draft`)
        .set(auth(0))
        .send({ scheduledAt: '2020-01-01T00:00:00Z' })
        .expect(400)
        .expect((r) => expect(r.body.code).toBe('SCHEDULE_IN_PAST'));
      const res = await http
        .put(`/v1/leagues/${leagueId}/draft`)
        .set(auth(0))
        .send({ scheduledAt: future })
        .expect(200);
      // Marcar a data já sorteia a ordem, para todos verem antes do início.
      expect(res.body).toMatchObject({ status: 'scheduled' });
      expect(res.body.order.map((o: { slot: number }) => o.slot)).toEqual([
        1, 2, 3, 4,
      ]);
      expect(res.body.orderDrawnAt).not.toBeNull();
      expect(new Date(res.body.scheduledAt).toISOString()).toBe(future);
      // Quem é de fora não vê o draft.
      await http.get(`/v1/leagues/${leagueId}/draft`).set(auth(12)).expect(404);
      expect((await messages(leagueId)).map((m) => m.event)).toEqual([
        'draft_order_drawn',
        'draft_scheduled',
      ]);
    });

    it('antes de marcar: not_scheduled', async () => {
      const { leagueId } = await league(4);
      expect((await state(leagueId)).status).toBe('not_scheduled');
    });

    it('com menos de 4 times não começa', async () => {
      const { leagueId } = await league(3);
      await (
        await ordered(leagueId)
      )
        .start()
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('NOT_ENOUGH_TEAMS'));
    });

    it('sem a ordem sorteada não começa', async () => {
      const { leagueId } = await league(4);
      await startOnly(leagueId)
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('ORDER_NOT_DRAWN'));
      expect((await state(leagueId)).status).toBe('not_scheduled');
    });

    it('não começa se a liga não cabe mais nas rodadas que restam', async () => {
      const { leagueId } = await league(4);
      // 4 times com semifinal = 5 rodadas: última largada na 34.
      const { rows } = await db.query(
        'select season_id from leagues where id = $1',
        [leagueId],
      );
      await db.query(
        `update rounds set status = 'closed'
          where season_id = $1 and number <= 34`,
        [rows[0].season_id],
      );
      try {
        await (
          await ordered(leagueId)
        )
          .start()
          .expect(409)
          .expect((r) => expect(r.body.code).toBe('ROUNDS_DONT_FIT'));
      } finally {
        await db.query(
          `update rounds set status = 'scheduled'
            where season_id = $1 and number <= 34`,
          [rows[0].season_id],
        );
      }
    });

    it('começar usa a ordem sorteada, fecha a liga e abre a primeira vez', async () => {
      const { leagueId, teamIds } = await league(6, { pickSeconds: 30 });
      const res = await (await ordered(leagueId)).start().expect(200);
      const s = res.body as State;
      expect(s.status).toBe('live');
      expect(s.totalPicks).toBe(6 * 18);
      expect(s.order.map((o) => o.slot)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(s.order.map((o) => o.teamId).sort()).toEqual([...teamIds].sort());
      expect(s.currentPick).toMatchObject({ pickNo: 1, round: 1 });
      expect(s.currentPick!.teamId).toBe(s.order[0]!.teamId);
      const left =
        new Date(s.currentPick!.deadline!).getTime() -
        new Date(s.serverNow).getTime();
      expect(left).toBeGreaterThan(28_000);
      expect(left).toBeLessThanOrEqual(30_000);

      const { rows } = await db.query(
        'select status, size from leagues where id = $1',
        [leagueId],
      );
      expect(rows[0]).toEqual({ status: 'drafting', size: 6 });
      await (
        await ordered(leagueId)
      )
        .start()
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('DRAFT_ALREADY_STARTED'));
      // Ninguém entra com o draft andando.
      const { rows: inv } = await db.query(
        'select invite_code from leagues where id = $1',
        [leagueId],
      );
      await http
        .post('/v1/leagues/join')
        .set(auth(12))
        .send({ inviteCode: inv[0].invite_code, teamName: 'Atrasado' })
        .expect(409);
      const events = await messages(leagueId);
      expect(events.map((e) => e.event)).toEqual([
        'draft_order_drawn',
        'draft_started',
      ]);
      expect(events[1]!.payload).toMatchObject({
        leagueId,
        status: 'live',
        version: 2,
        currentPick: { pickNo: 1 },
      });
    });

    it('o horário marcado é informativo: só o comissário começa', async () => {
      const { leagueId } = await league(4);
      await http
        .put(`/v1/leagues/${leagueId}/draft`)
        .set(auth(0))
        .send({ scheduledAt: new Date(Date.now() + 60_000).toISOString() })
        .expect(200)
        .expect((r) => expect(r.body.waitingForCommissioner).toBe(false));
      await db.query(
        `update drafts set scheduled_at = now() - interval '1 second' where league_id = $1`,
        [leagueId],
      );
      // O relógio não começa o draft, mesmo depois do horário.
      expect(await clock.tick()).toBe(0);
      const s = (await state(leagueId, 1)) as State & {
        waitingForCommissioner: boolean;
      };
      expect(s.status).toBe('scheduled');
      expect(s.waitingForCommissioner).toBe(true);
      expect(s.order).toHaveLength(4);
      // Membro comum não começa; o comissário sim.
      await http
        .post(`/v1/leagues/${leagueId}/draft/start`)
        .set(auth(1))
        .expect(403);
      const live = (await (await ordered(leagueId)).start().expect(200))
        .body as State & {
        waitingForCommissioner: boolean;
      };
      expect(live.status).toBe('live');
      expect(live.waitingForCommissioner).toBe(false);
    });
  });

  describe('escolha', () => {
    let leagueId: string;
    let s: State;

    beforeAll(async () => {
      ({ leagueId } = await league(4));
      await (await ordered(leagueId)).start().expect(200);
      s = await state(leagueId);
    });

    it('validações: vez, dono, jogador', async () => {
      const owner = ownerOnClock(s);
      const other = [0, 1, 2, 3].find((i) => i !== owner)!;
      const playerId = await freePlayerFor(s);
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(other))
        .send({ pickNo: 1, playerId })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('NOT_YOUR_TURN'));
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(owner))
        .send({ pickNo: 2, playerId })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('NOT_ON_CLOCK'));
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(owner))
        .send({ pickNo: 1, playerId: '7d1b8f3e-0000-4000-8000-000000000000' })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('PLAYER_NOT_AVAILABLE'));
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(12))
        .send({ pickNo: 1, playerId })
        .expect(404);
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(owner))
        .send({ pickNo: 1, playerId: 'nao-e-uuid' })
        .expect(400);
    });

    it('escolhe, passa a vez e o reenvio devolve a mesma escolha', async () => {
      const owner = ownerOnClock(s);
      const playerId = await freePlayerFor(s);
      const first = await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(owner))
        .send({ pickNo: 1, playerId })
        .expect(201);
      expect(first.body).toMatchObject({ pickNo: 1, playerId, madeBy: 'user' });
      const again = await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(owner))
        .send({ pickNo: 1, playerId })
        .expect(201);
      expect(again.body).toEqual(first.body);

      s = await state(leagueId);
      expect(s.currentPick).toMatchObject({ pickNo: 2 });
      expect(s.currentPick!.teamId).toBe(s.order[1]!.teamId);

      // Jogador já escolhido.
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(ownerOnClock(s)))
        .send({ pickNo: 2, playerId })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('PLAYER_TAKEN'));

      const ev = await messages(leagueId);
      expect(ev.at(-1)).toMatchObject({
        event: 'pick_made',
        payload: {
          pick: { pickNo: 1, playerId, madeBy: 'user' },
          currentPick: { pickNo: 2 },
        },
      });
    });

    it('prazo vencido além da tolerância: PICK_EXPIRED', async () => {
      await expire(leagueId, 2);
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(ownerOnClock(s)))
        .send({ pickNo: 2, playerId: await freePlayerFor(s) })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('PICK_EXPIRED'));
    });

    it('dentro da tolerância de 1 s ainda vale, e o relógio não age', async () => {
      await db.query(
        `update drafts set pick_deadline = now() - interval '300 milliseconds' where league_id = $1`,
        [leagueId],
      );
      expect(await clock.tick()).toBe(0);
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(ownerOnClock(s)))
        .send({ pickNo: 2, playerId: await freePlayerFor(s) })
        .expect(201);
      s = await state(leagueId);
      expect(s.currentPick!.pickNo).toBe(3);
    });

    it('elenco que não fecha formação: FORMATION_IMPOSSIBLE', async () => {
      // Dá ao time da vez 17 jogadores sem goleiro direto no banco,
      // simulando as escolhas anteriores: a 18ª tem de ser goleiro.
      const { leagueId: lid } = await league(4);
      await (await ordered(lid)).start().expect(200);
      let st = await state(lid);
      const team = st.currentPick!.teamId;
      const { rows: draft } = await db.query(
        'select id from drafts where league_id = $1',
        [lid],
      );
      const { rows: given } = await db.query<{ id: string }>(
        `(select id from players where season_id = $1 and position = 'ZAG' order by id limit 5)
         union all (select id from players where season_id = $1 and position = 'LAT' order by id limit 2)
         union all (select id from players where season_id = $1 and position = 'MEI' order by id limit 5)
         union all (select id from players where season_id = $1 and position = 'ATA' order by id limit 5)`,
        [fx.seasonId],
      );
      for (const [i, p] of given.entries()) {
        await db.query(
          `insert into draft_picks (draft_id, league_id, pick_no, round, team_id, player_id, made_by)
           values ($1, $2, $3, 1, $4, $5, 'user')`,
          [draft[0].id, lid, 1000 + i, team, p.id],
        );
      }
      const { rows: ata } = await db.query<{ id: string }>(
        `select id from players where season_id = $1 and position = 'ATA' order by id offset 5 limit 1`,
        [fx.seasonId],
      );
      st = await state(lid);
      await http
        .post(`/v1/leagues/${lid}/draft/picks`)
        .set(auth(ownerOnClock(st)))
        .send({ pickNo: 1, playerId: ata[0]!.id })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('FORMATION_IMPOSSIBLE'));
      // A escolha automática respeita a mesma regra: pega um goleiro.
      await expire(lid);
      await clock.tick();
      const { rows } = await db.query(
        `select p.position from draft_picks dp join players p on p.id = dp.player_id
          where dp.league_id = $1 and dp.pick_no = 1`,
        [lid],
      );
      expect(rows[0].position).toBe('GOL');
    });
  });

  describe('concorrência', () => {
    it('vários pedidos para a mesma vez: só um grava', async () => {
      const { leagueId } = await league(4);
      await (await ordered(leagueId)).start().expect(200);
      const s = await state(leagueId);
      const owner = ownerOnClock(s);
      const players: string[] = [];
      for (let i = 0; i < 8; i++) players.push(await freePlayerFor(s, i));
      const results = await Promise.all(
        players.map((playerId) =>
          http
            .post(`/v1/leagues/${leagueId}/draft/picks`)
            .set(auth(owner))
            .send({ pickNo: 1, playerId }),
        ),
      );
      const ok = results.filter((r) => r.status === 201);
      expect(ok).toHaveLength(1);
      for (const r of results.filter((x) => x.status !== 201)) {
        expect(r.status).toBe(409);
        expect(r.body.code).toBe('NOT_ON_CLOCK');
      }
      const { rows } = await db.query(
        'select count(*)::int n from draft_picks where league_id = $1',
        [leagueId],
      );
      expect(rows[0].n).toBe(1);
      expect((await state(leagueId)).currentPick!.pickNo).toBe(2);
    });

    it('escolha no último segundo contra a automática: uma só vence', async () => {
      for (let round = 0; round < 6; round++) {
        const { leagueId } = await league(4);
        await (await ordered(leagueId)).start().expect(200);
        const s = await state(leagueId);
        // Vencido bem na fronteira da tolerância: os dois lados disputam.
        await db.query(
          `update drafts set pick_deadline = now() - interval '1001 milliseconds' where league_id = $1`,
          [leagueId],
        );
        const playerId = await freePlayerFor(s);
        const [userRes] = await Promise.all([
          http
            .post(`/v1/leagues/${leagueId}/draft/picks`)
            .set(auth(ownerOnClock(s)))
            .send({ pickNo: 1, playerId }),
          clock.tick(),
        ]);
        // Se a escolha do usuário travou o draft (e perdeu por tempo), o
        // relógio pulou esse draft (skip locked): a volta seguinte escolhe.
        await clock.tick();
        const { rows } = await db.query(
          `select pick_no, made_by from draft_picks where league_id = $1 order by pick_no`,
          [leagueId],
        );
        expect(rows).toHaveLength(1);
        expect(rows[0].pick_no).toBe(1);
        if (rows[0].made_by === 'user') expect(userRes.status).toBe(201);
        else {
          expect(userRes.status).toBe(409);
          expect(['PICK_EXPIRED', 'NOT_ON_CLOCK']).toContain(userRes.body.code);
        }
        expect((await state(leagueId)).currentPick!.pickNo).toBe(2);
      }
    });

    it('duas instâncias do relógio: cada vez vencida é escolhida uma vez', async () => {
      const second = await bootApp(0);
      try {
        const leagues = [];
        for (let i = 0; i < 3; i++) {
          const { leagueId } = await league(4);
          await (await ordered(leagueId)).start().expect(200);
          await expire(leagueId);
          leagues.push(leagueId);
        }
        const [a, b] = await Promise.all([clock.tick(), second.clock.tick()]);
        expect(a + b).toBe(3);
        for (const leagueId of leagues) {
          const { rows } = await db.query(
            'select pick_no, made_by from draft_picks where league_id = $1',
            [leagueId],
          );
          expect(rows).toEqual([{ pick_no: 1, made_by: 'auto' }]);
        }
      } finally {
        await second.app.close();
      }
    });
  });

  describe('escolha automática e modo automático', () => {
    it('usa a fila do dono e tira o jogador da fila de todos', async () => {
      const { leagueId, teamIds } = await league(4);
      const { rows: top } = await db.query<{ id: string }>(
        `select id from players where season_id = $1 order by prev_season_points desc limit 3`,
        [fx.seasonId],
      );
      // Toda liga quer o mesmo jogador (o 3º melhor) em 1º na fila.
      for (const [i, teamId] of teamIds.entries()) {
        await http
          .put(`/v1/teams/${teamId}/draft-queue`)
          .set(auth(i))
          .send({ playerIds: [top[2]!.id, top[1]!.id] })
          .expect(200)
          .expect((r) => expect(r.body.items).toHaveLength(2));
      }
      // Fila de outro time: 403.
      await http
        .get(`/v1/teams/${teamIds[1]}/draft-queue`)
        .set(auth(0))
        .expect(403);
      await (await ordered(leagueId)).start().expect(200);
      await expire(leagueId);
      await clock.tick();
      let s = await state(leagueId);
      expect(s.picks[0]).toMatchObject({
        playerId: top[2]!.id,
        madeBy: 'auto',
      });
      const second = s.order[1]!.teamId;
      const q = await http
        .get(`/v1/teams/${second}/draft-queue`)
        .set(auth(users.findIndex((u) => u.id === s.order[1]!.ownerId)))
        .expect(200);
      expect(q.body.items.map((i: { playerId: string }) => i.playerId)).toEqual(
        [top[1]!.id],
      );
      // Sem fila: o melhor da temporada anterior que ainda está livre.
      await db.query('delete from draft_queue where league_id = $1', [
        leagueId,
      ]);
      await expire(leagueId);
      await clock.tick();
      s = await state(leagueId);
      expect(s.picks[1]!.playerId).toBe(top[0]!.id);
    });

    it('2 automáticas seguidas ligam o modo automático; escolher desliga', async () => {
      const { leagueId } = await league(4);
      await (await ordered(leagueId)).start().expect(200);
      let s = await state(leagueId);
      const team = s.order[0]!.teamId;
      const owner = users.findIndex((u) => u.id === s.order[0]!.ownerId);
      // 1ª rodada inteira por tempo esgotado (4 escolhas), depois as duas
      // da virada (5 e 6 são do slot 4), e o slot 1 volta na 8.
      for (let i = 0; i < 7; i++) {
        await expire(leagueId);
        await clock.tick();
      }
      s = await state(leagueId);
      expect(s.currentPick!.pickNo).toBe(8);
      expect(s.order.find((o) => o.teamId === team)).toMatchObject({
        autoDraft: false,
      });
      await expire(leagueId);
      await clock.tick();
      s = await state(leagueId);
      expect(s.order.find((o) => o.teamId === team)!.autoDraft).toBe(true);
      const ev = await messages(leagueId);
      expect(ev.some((e) => e.event === 'auto_draft_changed')).toBe(true);
      // Volta do dono: desliga e escolhe na própria vez (9, volta da snake).
      await http
        .patch(`/v1/teams/${team}/auto-draft`)
        .set(auth(owner))
        .send({ enabled: false })
        .expect(200, { teamId: team, autoDraft: false });
      s = await state(leagueId);
      expect(s.currentPick!.teamId).toBe(team);
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(owner))
        .send({ pickNo: 9, playerId: await freePlayerFor(s) })
        .expect(201);
    });

    it('ligar o modo automático na própria vez escolhe em ~1 s', async () => {
      const { leagueId } = await league(4, { pickSeconds: 60 });
      await (await ordered(leagueId)).start().expect(200);
      const s = await state(leagueId);
      await http
        .patch(`/v1/teams/${s.currentPick!.teamId}/auto-draft`)
        .set(auth(ownerOnClock(s)))
        .send({ enabled: true })
        .expect(200);
      const after = await state(leagueId);
      const left =
        new Date(after.currentPick!.deadline!).getTime() -
        new Date(after.serverNow).getTime();
      expect(left).toBeLessThanOrEqual(0);
      await new Promise((r) => setTimeout(r, 1_100));
      await clock.tick();
      expect((await state(leagueId)).picks[0]!.madeBy).toBe('auto');
    });
  });

  describe('pausa, retomada e reinício', () => {
    it('pausa guarda o tempo; retomada devolve (mínimo 5 s)', async () => {
      const { leagueId } = await league(4, { pickSeconds: 30 });
      await (await ordered(leagueId)).start().expect(200);
      await http
        .post(`/v1/leagues/${leagueId}/draft/pause`)
        .set(auth(1))
        .expect(403);
      const paused = (
        await http
          .post(`/v1/leagues/${leagueId}/draft/pause`)
          .set(auth(0))
          .expect(200)
      ).body as State;
      expect(paused.status).toBe('paused');
      expect(paused.pausedRemainingMs).toBeGreaterThan(25_000);
      expect(paused.currentPick!.deadline).toBeNull();
      // Pausado, o relógio não escolhe e o usuário também não.
      expect(await clock.tick()).toBe(0);
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(ownerOnClock(paused)))
        .send({ pickNo: 1, playerId: await freePlayerFor(paused) })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('DRAFT_NOT_LIVE'));

      await db.query(
        'update drafts set paused_remaining_ms = 1000 where league_id = $1',
        [leagueId],
      );
      const resumed = (
        await http
          .post(`/v1/leagues/${leagueId}/draft/resume`)
          .set(auth(0))
          .expect(200)
      ).body as State;
      const left =
        new Date(resumed.currentPick!.deadline!).getTime() -
        new Date(resumed.serverNow).getTime();
      expect(left).toBeGreaterThan(4_000);
      expect(left).toBeLessThanOrEqual(5_000);
      await http
        .post(`/v1/leagues/${leagueId}/draft/resume`)
        .set(auth(0))
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('DRAFT_NOT_PAUSED'));
      expect((await messages(leagueId)).map((m) => m.event)).toEqual([
        'draft_order_drawn',
        'draft_started',
        'draft_paused',
        'draft_resumed',
      ]);
    });

    it('o relógio retoma depois de reiniciar o processo', async () => {
      const { leagueId } = await league(4);
      await (await ordered(leagueId)).start().expect(200);
      // O processo "cai": a instância é fechada com a vez em aberto, e o
      // prazo vence enquanto ninguém está rodando.
      await expire(leagueId);
      // Sobe uma instância nova com o relógio ligado (100 ms) e só espera.
      const fresh = await bootApp(100);
      try {
        let picks = 0;
        for (let i = 0; i < 50 && picks === 0; i++) {
          await new Promise((r) => setTimeout(r, 100));
          const { rows } = await db.query(
            'select count(*)::int n from draft_picks where league_id = $1',
            [leagueId],
          );
          picks = rows[0].n;
        }
        expect(picks).toBe(1);
        const s = await state(leagueId);
        // A vez seguinte ganha o tempo inteiro, não herda o atraso.
        const left =
          new Date(s.currentPick!.deadline!).getTime() -
          new Date(s.serverNow).getTime();
        expect(left).toBeGreaterThan(25_000);
      } finally {
        await fresh.app.close();
      }
    });
  });

  describe('draft completo', () => {
    async function checkFinished(leagueId: string, teams: number, size = 18) {
      const s = await state(leagueId);
      expect(s.status).toBe('done');
      expect(s.currentPick).toBeNull();
      expect(s.picks).toHaveLength(teams * size);
      expect(new Set(s.picks.map((p) => p.playerId)).size).toBe(teams * size);
      // Ordem snake respeitada em todas as escolhas.
      for (const p of s.picks) {
        expect(p.teamId).toBe(
          s.order[slotForPick(p.pickNo, teams) - 1]!.teamId,
        );
      }

      const { rows: league } = await db.query(
        'select status from leagues where id = $1',
        [leagueId],
      );
      expect(league[0].status).toBe('regular');
      const { rows: slots } = await db.query<{
        team_id: string;
        n: number;
        min: number;
        max: number;
      }>(
        `select team_id, count(*)::int n, min(slot_no)::int min, max(slot_no)::int max
           from roster_slots where league_id = $1 group by team_id`,
        [leagueId],
      );
      expect(slots).toHaveLength(teams);
      for (const r of slots)
        expect(r).toMatchObject({ n: size, min: 1, max: size });
      const { rows: tx } = await db.query(
        `select count(*)::int n from roster_transactions where league_id = $1 and type = 'draft'`,
        [leagueId],
      );
      expect(tx[0].n).toBe(teams * size);

      // Cada time sai escalado: 11 titulares na formação gravada.
      const { rows: lineups } = await db.query<{
        formation: string;
        position: Position;
        role: string;
        team_id: string;
      }>(
        `select t.formation::text, p.position, ls.role::text, ls.team_id
           from lineup_slots ls
           join teams t on t.id = ls.team_id
           join players p on p.id = ls.player_id
          where ls.league_id = $1`,
        [leagueId],
      );
      expect(lineups).toHaveLength(teams * size);
      const byTeam = new Map<string, typeof lineups>();
      for (const l of lineups) {
        byTeam.set(l.team_id, [...(byTeam.get(l.team_id) ?? []), l]);
      }
      for (const rows of byTeam.values()) {
        const starters = rows.filter((r) => r.role === 'starter');
        expect(starters).toHaveLength(11);
        const need = FORMATIONS[rows[0]!.formation as FormationCode];
        expect(countPositions(starters.map((r) => r.position))).toEqual(need);
      }

      // Eventos: versão sem buraco, uma escolha por pick_made e o fim.
      const ev = await messages(leagueId);
      expect(ev.map((e) => e.payload.version)).toEqual(ev.map((_, i) => i + 1));
      expect(ev.filter((e) => e.event === 'pick_made')).toHaveLength(
        teams * size,
      );
      expect(ev.at(-1)!.event).toBe('draft_finished');
      expect(ev.at(-1)!.payload.status).toBe('done');
      return s;
    }

    it('10 times, escolhas do usuário misturadas com tempo esgotado', async () => {
      const { leagueId } = await league(10, { pickSeconds: 15 });
      await (await ordered(leagueId)).start().expect(200);
      let s = await state(leagueId);
      let userPicks = 0;
      while (s.status === 'live') {
        const pickNo = s.currentPick!.pickNo;
        // 1 em cada 4 escolhas estoura o tempo (e alguns times viram
        // automáticos); o resto escolhe pela API.
        if (pickNo % 4 === 0) {
          await expire(leagueId);
          await clock.tick();
        } else {
          const team = s.order.find((o) => o.teamId === s.currentPick!.teamId)!;
          if (team.autoDraft) {
            await expire(leagueId);
            await clock.tick();
          } else {
            await http
              .post(`/v1/leagues/${leagueId}/draft/picks`)
              .set(auth(ownerOnClock(s)))
              .send({ pickNo, playerId: await freePlayerFor(s) })
              .expect(201);
            userPicks++;
          }
        }
        s = await state(leagueId);
      }
      expect(userPicks).toBeGreaterThan(90);
      const done = await checkFinished(leagueId, 10);
      expect(done.picks.some((p) => p.madeBy === 'auto')).toBe(true);

      // Depois do fim, escolher ou mexer na fila dá DRAFT_FINISHED.
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(0))
        .send({ pickNo: 181, playerId: fx.playerIds[0] })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('DRAFT_FINISHED'));
    });

    it('12 times todos automáticos: o relógio termina sozinho', async () => {
      const { leagueId, teamIds } = await league(12);
      for (const [i, teamId] of teamIds.entries()) {
        await http
          .patch(`/v1/teams/${teamId}/auto-draft`)
          .set(auth(i))
          .send({ enabled: true })
          .expect(200);
      }
      await (await ordered(leagueId)).start().expect(200);
      for (let i = 0; i < 12 * 18; i++) {
        await expire(leagueId);
        expect(await clock.tick()).toBeGreaterThan(0);
        if ((await state(leagueId)).status === 'done') break;
      }
      await checkFinished(leagueId, 12);
    });

    it('elenco de 15: cada time escolhe 15 e o elenco não passa disso', async () => {
      const { leagueId, teamIds } = await league(4);
      await http
        .patch(`/v1/leagues/${leagueId}`)
        .set(auth(0))
        .send({ rosterSize: 15 })
        .expect(200)
        .expect((r) =>
          expect(r.body.settings).toMatchObject({
            rosterSize: 15,
            benchSize: 4,
          }),
        );
      for (const [i, teamId] of teamIds.entries()) {
        await http
          .patch(`/v1/teams/${teamId}/auto-draft`)
          .set(auth(i))
          .send({ enabled: true })
          .expect(200);
      }
      const started = (await (await ordered(leagueId)).start().expect(200))
        .body as State & {
        rosterSize: number;
      };
      expect(started.rosterSize).toBe(15);
      expect(started.totalPicks).toBe(4 * 15);
      for (let i = 0; i < 4 * 15; i++) {
        await expire(leagueId);
        await clock.tick();
        if ((await state(leagueId)).status === 'done') break;
      }
      await checkFinished(leagueId, 4, 15);

      // Depois do draft o tamanho não muda, e o banco recusa a 16ª vaga.
      await http
        .patch(`/v1/leagues/${leagueId}`)
        .set(auth(0))
        .send({ rosterSize: 18 })
        .expect(409);
      await expect(
        db.query('update leagues set roster_size = 18 where id = $1', [
          leagueId,
        ]),
      ).rejects.toThrow(/só muda antes do draft/);
      const free = await db.query<{ id: string }>(
        `select id from players p where season_id = $1
           and not exists (select 1 from roster_slots r where r.player_id = p.id and r.league_id = $2)
         limit 1`,
        [fx.seasonId, leagueId],
      );
      await expect(
        db.query(
          `insert into roster_slots (league_id, team_id, player_id, slot_no, acquired_via)
           values ($1, $2, $3, 16, 'free_agency')`,
          [leagueId, teamIds[0], free.rows[0]!.id],
        ),
      ).rejects.toThrow(/elenco cheio/);
    });
  });

  describe('sorteio antes do início e sala de espera', () => {
    const drawOrder = (leagueId: string, as = 0) =>
      http.post(`/v1/leagues/${leagueId}/draft/order`).set(auth(as));

    it('comissário sorteia antes; todos veem; o início mantém a ordem', async () => {
      const { leagueId, teamIds } = await league(5);
      const before = await state(leagueId, 2);
      expect(before.order).toEqual([]);
      await drawOrder(leagueId, 1).expect(403);
      const drawn = (await drawOrder(leagueId).expect(200)).body as State & {
        orderDrawnAt: string | null;
      };
      // Sorteada mas sem horário: continua "não marcado".
      expect(drawn.status).toBe('not_scheduled');
      expect(drawn.orderDrawnAt).not.toBeNull();
      expect(drawn.order.map((o) => o.slot)).toEqual([1, 2, 3, 4, 5]);
      expect(drawn.order.map((o) => o.teamId).sort()).toEqual(
        [...teamIds].sort(),
      );
      // Outro membro vê a mesma ordem, e a liga também mostra o slot.
      expect((await state(leagueId, 3)).order).toEqual(drawn.order);
      const lg = await http
        .get(`/v1/leagues/${leagueId}`)
        .set(auth(4))
        .expect(200);
      for (const o of drawn.order) {
        expect(
          lg.body.teams.find((t: { id: string }) => t.id === o.teamId)
            .draftSlot,
        ).toBe(o.slot);
      }
      const ev = await messages(leagueId);
      expect(ev.map((e) => e.event)).toEqual(['draft_order_drawn']);
      expect(ev[0]!.payload.order).toHaveLength(5);

      // Sorteada uma vez, não sorteia de novo.
      await drawOrder(leagueId)
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('ORDER_ALREADY_DRAWN'));
      expect((await state(leagueId)).order).toEqual(drawn.order);

      // Marcar a data depois do sorteio não sorteia de novo.
      await http
        .put(`/v1/leagues/${leagueId}/draft`)
        .set(auth(0))
        .send({ scheduledAt: new Date(Date.now() + 60_000).toISOString() })
        .expect(200);
      expect((await state(leagueId)).order).toEqual(drawn.order);

      const live = (await (await ordered(leagueId)).start().expect(200))
        .body as State;
      expect(live.order.map((o) => o.teamId)).toEqual(
        drawn.order.map((o) => o.teamId),
      );
      expect(live.currentPick!.teamId).toBe(drawn.order[0]!.teamId);
      // Depois do início não re-sorteia.
      await drawOrder(leagueId)
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('DRAFT_ALREADY_STARTED'));
    });

    it('quem entra depois do sorteio vai para o fim; quem sai fecha o buraco', async () => {
      const { leagueId } = await league(4);
      const drawn = (await drawOrder(leagueId).expect(200)).body as State;
      const { rows } = await db.query(
        'select invite_code from leagues where id = $1',
        [leagueId],
      );
      const joined = await http
        .post('/v1/leagues/join')
        .set(auth(11))
        .send({ inviteCode: rows[0].invite_code, teamName: 'Atrasado' })
        .expect(200);
      let s = await state(leagueId);
      expect(s.order.map((o) => o.teamId)).toEqual([
        ...drawn.order.map((o) => o.teamId),
        joined.body.teamId,
      ]);
      // Sai um time que não é o do comissário.
      const leaving = drawn.order.find((o) => o.ownerId !== users[0]!.id)!;
      await http
        .delete(`/v1/leagues/${leagueId}/teams/${leaving.teamId}`)
        .set(auth(0))
        .expect(204);
      s = await state(leagueId);
      expect(s.order.map((o) => o.slot)).toEqual([1, 2, 3, 4]);
      expect(s.order.map((o) => o.teamId)).toEqual(
        [...drawn.order.map((o) => o.teamId), joined.body.teamId].filter(
          (id) => id !== leaving.teamId,
        ),
      );
    });

    it('"Estou pronto" é informativo e some do controle depois do início', async () => {
      const { leagueId, teamIds } = await league(4);
      type Lobby = Omit<State, 'teams'> & {
        teams: {
          teamId: string;
          ready: boolean;
          readyAt: string | null;
          autoDraft: boolean;
        }[];
      };
      let s = (await state(leagueId)) as Lobby;
      expect(s.teams).toHaveLength(4);
      expect(s.teams.every((t) => !t.ready)).toBe(true);

      // Só o dono marca.
      await http
        .put(`/v1/teams/${teamIds[1]}/draft-ready`)
        .set(auth(2))
        .send({ ready: true })
        .expect(403);
      s = (
        await http
          .put(`/v1/teams/${teamIds[1]}/draft-ready`)
          .set(auth(1))
          .send({ ready: true })
          .expect(200)
      ).body as Lobby;
      // Marcar pronto não marca o draft.
      expect(s.status).toBe('not_scheduled');
      const mine = s.teams.find((t) => t.teamId === teamIds[1])!;
      expect(mine.ready).toBe(true);
      expect(mine.readyAt).not.toBeNull();
      // O comissário vê quem está pronto.
      s = (await state(leagueId, 0)) as Lobby;
      expect(s.teams.filter((t) => t.ready).map((t) => t.teamId)).toEqual([
        teamIds[1],
      ]);
      const ev = await messages(leagueId);
      expect(ev.at(-1)).toMatchObject({
        event: 'draft_ready_changed',
        payload: { teamId: teamIds[1], ready: true },
      });
      await http
        .put(`/v1/teams/${teamIds[1]}/draft-ready`)
        .set(auth(1))
        .send({ ready: false })
        .expect(200)
        .expect((r) =>
          expect(
            r.body.teams.find(
              (t: { teamId: string }) => t.teamId === teamIds[1],
            ).ready,
          ).toBe(false),
        );

      // O comissário começa mesmo sem ninguém pronto.
      await (await ordered(leagueId)).start().expect(200);
      await http
        .put(`/v1/teams/${teamIds[1]}/draft-ready`)
        .set(auth(1))
        .send({ ready: true })
        .expect(409);
    });

    it('fila de favoritos funciona antes do início', async () => {
      const { leagueId, teamIds } = await league(4);
      await drawOrder(leagueId).expect(200);
      const ids = fx.playerIds.slice(0, 3);
      await http
        .put(`/v1/teams/${teamIds[1]}/draft-queue`)
        .set(auth(1))
        .send({ playerIds: ids })
        .expect(200)
        .expect((r) =>
          expect(
            r.body.items.map((i: { playerId: string }) => i.playerId),
          ).toEqual(ids),
        );
    });
  });

  describe('jogadores disponíveis na liga', () => {
    it('availableInLeague tira os escolhidos; a paginação alcança todos', async () => {
      const { leagueId } = await league(4);
      await (await ordered(leagueId)).start().expect(200);
      for (let i = 0; i < 3; i++) {
        await expire(leagueId);
        await clock.tick();
      }
      const taken = (await state(leagueId)).picks.map((p) => p.playerId);
      expect(taken).toHaveLength(3);
      // A rota lê a temporada atual: aponta para a temporada de teste.
      const { rows: current } = await db.query<{ id: string }>(
        'select id from seasons where is_current',
      );
      await db.query('update seasons set is_current = false');
      await db.query('update seasons set is_current = true where id = $1', [
        fx.seasonId,
      ]);
      try {
        const seen = new Set<string>();
        let total = Infinity;
        for (let offset = 0; offset < total; offset += 200) {
          const page = await http
            .get('/v1/players')
            .query({ availableInLeague: leagueId, limit: 200, offset })
            .set(auth(1))
            .expect(200);
          total = page.body.total;
          expect(page.body).toMatchObject({ limit: 200, offset });
          for (const p of page.body.items) seen.add(p.id);
        }
        expect(seen.size).toBe(total);
        for (const id of taken) expect(seen.has(id)).toBe(false);
        const all = await http
          .get('/v1/players')
          .query({ limit: 1 })
          .set(auth(1))
          .expect(200);
        expect(total).toBe(all.body.total - 3);

        // Ordem por pontos da temporada anterior.
        const best = await http
          .get('/v1/players')
          .query({ sort: 'prevSeasonPoints', limit: 5 })
          .set(auth(1))
          .expect(200);
        const pts = best.body.items.map(
          (p: { prevSeasonPoints: number }) => p.prevSeasonPoints,
        );
        expect(pts).toEqual([...pts].sort((a: number, b: number) => b - a));

        // Liga de outra pessoa: 404.
        await http
          .get('/v1/players')
          .query({ availableInLeague: leagueId })
          .set(auth(12))
          .expect(404);
      } finally {
        // Em dois passos: o índice único de temporada atual é conferido
        // linha a linha, então trocar as duas no mesmo update pode colidir.
        await db.query('update seasons set is_current = false');
        await db.query(
          'update seasons set is_current = true where id = any($1::uuid[])',
          [current.map((r) => r.id)],
        );
      }
    });
  });

  describe('Realtime', () => {
    it('membro escuta draft:{liga}; quem é de fora não', async () => {
      const { leagueId } = await league(4);
      await (await ordered(leagueId)).start().expect(200);
      const topic = `draft:${leagueId}`;
      const read = (userId: string) =>
        asUser(
          db,
          userId,
          async () =>
            (
              await db.query(
                'select count(*)::int n from realtime.messages where topic = $1',
                [topic],
              )
            ).rows[0].n as number,
          topic,
        );
      expect(await read(users[1]!.id)).toBeGreaterThan(0);
      expect(await read(users[12]!.id)).toBe(0);
    });

    it('evento só sai se a transação confirmar', async () => {
      const { leagueId } = await league(4);
      await (await ordered(leagueId)).start().expect(200);
      const before = (await messages(leagueId)).length;
      const s = await state(leagueId);
      // Escolha recusada (jogador inexistente) não publica nada.
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(ownerOnClock(s)))
        .send({ pickNo: 1, playerId: '7d1b8f3e-0000-4000-8000-000000000000' })
        .expect(409);
      expect(await messages(leagueId)).toHaveLength(before);
    });
  });

  describe('anúncio da escolha e pausa entre rodadas', () => {
    /** Dono (índice em users) de um time. */
    const ownerOf = (s: State, teamId: string) =>
      users.findIndex(
        (u) => u.id === s.order.find((o) => o.teamId === teamId)!.ownerId,
      );

    it('depois de uma escolha, o cronômetro da vez seguinte começa ~3 s depois', async () => {
      const { leagueId } = await league(4, { pickSeconds: 30 });
      await (await ordered(leagueId)).start().expect(200);
      let s = await state(leagueId);
      // A primeira vez não tem anúncio.
      expect(
        Date.parse(s.currentPick!.clockStartsAt!) - Date.parse(s.serverNow),
      ).toBeLessThan(500);
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(ownerOnClock(s)))
        .send({ pickNo: 1, playerId: await freePlayerFor(s) })
        .expect(201);
      s = await state(leagueId);
      const starts = Date.parse(s.currentPick!.clockStartsAt!);
      const now = Date.parse(s.serverNow);
      expect(starts - now).toBeGreaterThan(2_000);
      expect(starts - now).toBeLessThanOrEqual(3_000);
      expect(Date.parse(s.currentPick!.deadline!) - starts).toBe(30_000);
      // Já pode escolher durante o anúncio.
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(ownerOnClock(s)))
        .send({ pickNo: 2, playerId: await freePlayerFor(s) })
        .expect(201);
    });

    it('time automático escolhe só depois do anúncio', async () => {
      const { leagueId } = await league(4);
      await (await ordered(leagueId)).start().expect(200);
      let s = await state(leagueId);
      const second = s.order[1]!.teamId;
      await db.query('update teams set auto_draft = true where id = $1', [
        second,
      ]);
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(ownerOnClock(s)))
        .send({ pickNo: 1, playerId: await freePlayerFor(s) })
        .expect(201);
      s = await state(leagueId);
      expect(s.currentPick!.teamId).toBe(second);
      // O prazo do automático é o fim do anúncio.
      expect(s.currentPick!.deadline).toBe(s.currentPick!.clockStartsAt);
      await clock.tick();
      expect((await state(leagueId)).currentPick!.pickNo).toBe(2);
    });

    it('pausa no fim da rodada; todos prontos começam a próxima', async () => {
      const { leagueId } = await league(4, { roundBreak: true });
      await (await ordered(leagueId)).start().expect(200);
      let s = await state(leagueId);
      expect(s.roundBreak).toBe(true);
      for (let i = 0; i < 4; i++) {
        await http
          .post(`/v1/leagues/${leagueId}/draft/picks`)
          .set(auth(ownerOnClock(s)))
          .send({ pickNo: i + 1, playerId: await freePlayerFor(s) })
          .expect(201);
        s = await state(leagueId);
      }
      expect(s).toMatchObject({
        status: 'paused',
        pauseReason: 'round_break',
        pausedRemainingMs: 30_000,
      });
      expect(s.currentPick).toMatchObject({ pickNo: 5, round: 2 });
      expect(s.currentPick!.deadline).toBeNull();
      const ev = await messages(leagueId);
      expect(ev.at(-1)).toMatchObject({
        event: 'draft_paused',
        payload: { reason: 'round_break', finishedRound: 1, nextRound: 2 },
      });
      // O relógio não escolhe na pausa.
      await clock.tick();
      expect((await state(leagueId)).picks).toHaveLength(4);
      // Ninguém escolhe na pausa.
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(ownerOnClock(s)))
        .send({ pickNo: 5, playerId: await freePlayerFor(s) })
        .expect(409);

      // Pronto: os quatro times. O último a marcar começa a rodada.
      const teamIds = s.order.map((o) => o.teamId);
      for (const [i, teamId] of teamIds.entries()) {
        const res = await http
          .put(`/v1/teams/${teamId}/draft-ready`)
          .set(auth(ownerOf(s, teamId)))
          .send({ ready: true })
          .expect(200);
        expect(res.body.status).toBe(i < 3 ? 'paused' : 'live');
      }
      s = await state(leagueId);
      expect(s.status).toBe('live');
      expect(s.pauseReason).toBeNull();
      // Tempo inteiro para a vez, e o pronto zera para a próxima pausa.
      expect(
        Date.parse(s.currentPick!.deadline!) - Date.parse(s.serverNow),
      ).toBeGreaterThan(29_000);
      expect(s.teams.every((t) => !t.ready)).toBe(true);
      expect((await messages(leagueId)).at(-1)).toMatchObject({
        event: 'draft_resumed',
        payload: { by: 'all_ready', round: 2 },
      });
    });

    it('time automático conta como pronto; comissário retoma sem esperar', async () => {
      const { leagueId } = await league(4, { roundBreak: true });
      await (await ordered(leagueId)).start().expect(200);
      let s = await state(leagueId);
      for (let i = 0; i < 4; i++) {
        await expire(leagueId);
        await clock.tick();
      }
      s = await state(leagueId);
      expect(s.pauseReason).toBe('round_break');
      // Comissário retoma sem ninguém pronto.
      await http
        .post(`/v1/leagues/${leagueId}/draft/resume`)
        .set(auth(0))
        .expect(200);
      s = await state(leagueId);
      expect(s.status).toBe('live');

      // Fim da 2ª rodada com um time no automático: os outros três bastam.
      // (Escolhas pela API: mais uma por tempo esgotado ligaria o modo
      // automático de todos, e sem ninguém fora dele a pausa não acontece.)
      for (let i = 0; i < 4; i++) {
        await http
          .post(`/v1/leagues/${leagueId}/draft/picks`)
          .set(auth(ownerOnClock(s)))
          .send({
            pickNo: s.currentPick!.pickNo,
            playerId: await freePlayerFor(s),
          })
          .expect(201);
        s = await state(leagueId);
      }
      s = await state(leagueId);
      expect(s.pauseReason).toBe('round_break');
      const [a, b, c, d] = s.order.map((o) => o.teamId);
      await db.query('update teams set auto_draft = true where id = $1', [a]);
      for (const teamId of [b!, c!, d!]) {
        await http
          .put(`/v1/teams/${teamId}/draft-ready`)
          .set(auth(ownerOf(s, teamId)))
          .send({ ready: true })
          .expect(200);
      }
      expect((await state(leagueId)).status).toBe('live');
    });

    it('comissário desliga a pausa no meio do draft', async () => {
      const { leagueId } = await league(4, { roundBreak: true });
      await (await ordered(leagueId)).start().expect(200);
      await http
        .patch(`/v1/leagues/${leagueId}`)
        .set(auth(1))
        .send({ draftRoundBreak: false })
        .expect(403);
      await http
        .patch(`/v1/leagues/${leagueId}`)
        .set(auth(0))
        .send({ draftRoundBreak: false })
        .expect(200);
      // Outras regras continuam travadas.
      await http
        .patch(`/v1/leagues/${leagueId}`)
        .set(auth(0))
        .send({ pickSeconds: 45 })
        .expect(409);
      for (let i = 0; i < 5; i++) {
        await expire(leagueId);
        await clock.tick();
      }
      const s = await state(leagueId);
      expect(s).toMatchObject({ status: 'live', roundBreak: false });
      expect(s.picks).toHaveLength(5);
    });
  });

  describe('draft simulado (todos no automático)', () => {
    const autoDraft = (teamId: string, as: number, enabled: boolean) =>
      http
        .patch(`/v1/teams/${teamId}/auto-draft`)
        .set(auth(as))
        .send({ enabled })
        .expect(200);

    it('antes do início a sala vê quem topou; com todos, simulated', async () => {
      const { leagueId, teamIds } = await league(4);
      let s = await state(leagueId);
      expect(s.simulated).toBe(false);
      for (const [i, teamId] of teamIds.entries()) {
        await autoDraft(teamId, i, true);
        s = await state(leagueId);
        expect(s.teams.find((t) => t.teamId === teamId)!.autoDraft).toBe(true);
        expect(s.simulated).toBe(i === teamIds.length - 1);
      }
      expect((await messages(leagueId)).at(-1)).toMatchObject({
        event: 'auto_draft_changed',
        payload: { teamId: teamIds[3], autoDraft: true, simulated: true },
      });
      // Desfazer antes do início volta ao draft normal.
      await autoDraft(teamIds[2]!, 2, false);
      expect((await state(leagueId)).simulated).toBe(false);
    });

    it('roda sozinho pelos favoritos, sem anúncio e sem pausa entre rodadas', async () => {
      const { leagueId, teamIds } = await league(4, { roundBreak: true });
      // Favoritos do u1: dois atacantes conhecidos.
      const { rows: fav } = await db.query<{ id: string }>(
        `select id from players where season_id = $1 and position = 'ATA'
          order by prev_season_points asc limit 2`,
        [fx.seasonId],
      );
      await http
        .put(`/v1/teams/${teamIds[1]}/draft-queue`)
        .set(auth(1))
        .send({ playerIds: fav.map((p) => p.id) })
        .expect(200);
      for (const [i, teamId] of teamIds.entries()) {
        await autoDraft(teamId, i, true);
      }
      await (await ordered(leagueId)).start().expect(200);
      let s = await state(leagueId);
      expect(s.simulated).toBe(true);
      for (let i = 0; i < 4 * 18 && s.status !== 'done'; i++) {
        // Sem anúncio: o prazo é o início do cronômetro, já agora.
        // (clock_timestamp() é lido duas vezes: pode diferir 1 ms.)
        expect(
          Date.parse(s.currentPick!.deadline!) -
            Date.parse(s.currentPick!.clockStartsAt!),
        ).toBeLessThanOrEqual(5);
        expect(
          Date.parse(s.currentPick!.deadline!) - Date.parse(s.serverNow),
        ).toBeLessThanOrEqual(0);
        expect(s.status).toBe('live');
        await expire(leagueId);
        expect(await clock.tick()).toBeGreaterThan(0);
        s = await state(leagueId);
      }
      expect(s.status).toBe('done');
      expect(s.picks).toHaveLength(4 * 18);
      const mine = s.picks
        .filter((p) => p.teamId === teamIds[1])
        .map((p) => p.playerId);
      expect(mine).toEqual(expect.arrayContaining(fav.map((p) => p.id)));
      const ev = await messages(leagueId);
      expect(ev.some((e) => e.event === 'draft_paused')).toBe(false);
    });

    it('quem desliga na própria vez ganha o tempo inteiro; o ritmo normal volta', async () => {
      const { leagueId, teamIds } = await league(4, { pickSeconds: 40 });
      for (const [i, teamId] of teamIds.entries()) {
        await autoDraft(teamId, i, true);
      }
      await (await ordered(leagueId)).start().expect(200);
      await expire(leagueId);
      await clock.tick();
      let s = await state(leagueId);
      expect(s.currentPick!.pickNo).toBe(2);
      const onClock = s.currentPick!.teamId;
      const owner = ownerOnClock(s);
      await autoDraft(onClock, owner, false);
      s = await state(leagueId);
      expect(s.simulated).toBe(false);
      expect(
        Date.parse(s.currentPick!.deadline!) - Date.parse(s.serverNow),
      ).toBeGreaterThan(39_000);
      expect((await messages(leagueId)).at(-1)).toMatchObject({
        event: 'auto_draft_changed',
        payload: { teamId: onClock, autoDraft: false, simulated: false },
      });
      // O relógio não escolhe por ele; ele escolhe e a vez seguinte (de um
      // time automático) espera o anúncio de novo.
      await clock.tick();
      expect((await state(leagueId)).picks).toHaveLength(1);
      await http
        .post(`/v1/leagues/${leagueId}/draft/picks`)
        .set(auth(owner))
        .send({ pickNo: 2, playerId: await freePlayerFor(s) })
        .expect(201);
      s = await state(leagueId);
      expect(
        Date.parse(s.currentPick!.clockStartsAt!) - Date.parse(s.serverNow),
      ).toBeGreaterThan(2_000);
    });

    it('ligar o automático na pausa entre rodadas conta como pronto', async () => {
      const { leagueId, teamIds } = await league(4, { roundBreak: true });
      await (await ordered(leagueId)).start().expect(200);
      let s = await state(leagueId);
      for (let i = 0; i < 4; i++) {
        await http
          .post(`/v1/leagues/${leagueId}/draft/picks`)
          .set(auth(ownerOnClock(s)))
          .send({ pickNo: i + 1, playerId: await freePlayerFor(s) })
          .expect(201);
        s = await state(leagueId);
      }
      expect(s.pauseReason).toBe('round_break');
      for (const [i, teamId] of teamIds.entries()) {
        await autoDraft(teamId, i, true);
        s = await state(leagueId);
        expect(s.status).toBe(i < 3 ? 'paused' : 'live');
      }
      expect(s.simulated).toBe(true);
      expect((await messages(leagueId)).at(-1)).toMatchObject({
        event: 'draft_resumed',
        payload: { by: 'all_ready', round: 2 },
      });
    });
  });
});
