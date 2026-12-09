import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SignJWT } from 'jose';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { RoundsService as RoundsServiceType } from '../../src/competition/rounds.service.js';
import type { DraftClock as DraftClockType } from '../../src/draft/draft.clock.js';
import { FORMATIONS, type FormationCode } from '../../src/sports/formations.js';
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

async function token(sub: string) {
  return new SignJWT({ role: 'authenticated' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

interface LineupPlayer {
  playerId: string;
  position: string;
}
interface Lineup {
  teamId: string;
  formation: FormationCode;
  lineupVersion: number;
  editable: boolean;
  lockedReason?: string;
  nextRound: { number: number } | null;
  starters: LineupPlayer[];
  bench: LineupPlayer[];
}
interface Matchup {
  id: string;
  round: number;
  status: string;
  home: { teamId: string; points: number | null };
  away: { teamId: string; points: number | null } | null;
  winnerTeamId: string | null;
}

describe('escalação, pontuação e confrontos (banco)', () => {
  let app: INestApplication<App>;
  let http: ReturnType<typeof request>;
  let db: pg.Client;
  let fx: Fixture;
  let rounds: RoundsServiceType;
  /** u0 comissário; u1..u4 donos; u5 de fora. */
  const users: { id: string; auth: string }[] = [];
  const auth = (i: number) => ({ Authorization: `Bearer ${users[i]!.auth}` });
  const service = { Authorization: `Bearer ${SERVICE_KEY}` };
  let leagueId: string;
  let teamIds: string[];
  let club2: string;
  const ownerOf = (teamId: string) => teamIds.indexOf(teamId);

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl();
    process.env.SUPABASE_JWT_SECRET = JWT_SECRET;
    process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_KEY;
    process.env.DRAFT_CLOCK_MS = '0';
    process.env.ROUNDS_CLOCK_MS = '0';
    process.env.PUSH_CLOCK_MS = '0';
    delete process.env.SUPABASE_URL;
    delete process.env.SYNC_CRON;
    vi.resetModules();
    const { AppModule } = await import('../../src/app.module.js');
    const { DraftClock } = await import('../../src/draft/draft.clock.js');
    const { RoundsService } =
      await import('../../src/competition/rounds.service.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await app.init();
    http = request(app.getHttpServer());
    const clock = app.get<DraftClockType>(DraftClock);
    rounds = app.get<RoundsServiceType>(RoundsService);
    db = await connect();
    for (let i = 0; i < 6; i++) {
      const id = await createAuthUser(db, `c${i}`);
      users.push({ id, auth: await token(id) });
    }
    fx = await seedSports(db, 200);
    await db.query(
      `update players set prev_season_points = (random() * 200)::numeric(7,2)
        where season_id = $1`,
      [fx.seasonId],
    );
    const {
      rows: [c2],
    } = await db.query<{ id: string }>(
      `insert into clubs (season_id, name, short_name) values ($1, 'Rival FC', 'RIV') returning id`,
      [fx.seasonId],
    );
    club2 = c2!.id;

    // Liga de 5 times (ímpar: folga rotativa) com draft todo automático.
    ({ leagueId, teamIds } = await seedLeague(
      db,
      fx,
      users[0]!.id,
      users.slice(1, 5).map((u) => u.id),
      { size: 5 },
    ));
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
    for (let i = 0; i < 5 * 18; i++) {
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
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await db.end();
  });

  const lineup = async (teamId: string, as = ownerOf(teamId)) =>
    (await http.get(`/v1/teams/${teamId}/lineup`).set(auth(as)).expect(200))
      .body as Lineup;

  const roundId = (n: number) => fx.roundIds[n - 1]!;

  // -------------------------------------------------------------------------

  describe('confrontos no fim do draft', () => {
    it('só ida, todos contra todos, com uma folga por rodada', async () => {
      const res = await http
        .get(`/v1/leagues/${leagueId}/schedule`)
        .set(auth(1))
        .expect(200);
      const schedule = res.body as Matchup[];
      expect(schedule).toHaveLength(15);
      expect(new Set(schedule.map((m) => m.round))).toEqual(
        new Set([1, 2, 3, 4, 5]),
      );
      const pairs = new Set(
        schedule
          .filter((m) => m.away)
          .map((m) =>
            [m.home.teamId, m.away!.teamId]
              .sort((a, b) => a.localeCompare(b))
              .join('|'),
          ),
      );
      expect(pairs.size).toBe(10);
      const byes = schedule.filter((m) => !m.away).map((m) => m.home.teamId);
      expect(new Set(byes)).toEqual(new Set(teamIds));
      expect(schedule.every((m) => m.status === 'scheduled')).toBe(true);
    });

    it('classificação começa zerada e quem é de fora não vê', async () => {
      const res = await http
        .get(`/v1/leagues/${leagueId}/standings`)
        .set(auth(0))
        .expect(200);
      expect(res.body).toHaveLength(5);
      expect(res.body.every((r: { played: number }) => r.played === 0)).toBe(
        true,
      );
      await http
        .get(`/v1/leagues/${leagueId}/standings`)
        .set(auth(5))
        .expect(404);
      await http
        .get(`/v1/leagues/${leagueId}/schedule`)
        .set(auth(5))
        .expect(404);
    });

    it('banco recusa um time com dois confrontos na mesma rodada', async () => {
      await expectPgError(
        db.query(
          `insert into matchups (league_id, round_id, stage, home_team_id, away_team_id, updated_at)
           select league_id, round_id, 'league', away_team_id, null, now()
             from matchups where league_id = $1 and away_team_id is not null limit 1`,
          [leagueId],
        ),
        '23505',
      );
    });
  });

  describe('escalação', () => {
    it('membro vê; dono edita com a versão certa', async () => {
      const team = teamIds[1]!;
      const before = await lineup(team, 0);
      expect(before.editable).toBe(true);
      expect(before.starters).toHaveLength(11);
      expect(before.bench).toHaveLength(7);
      expect(before.nextRound?.number).toBe(1);

      // Troca um titular por um reserva da mesma posição, se houver.
      const swap = before.bench.find((b) =>
        before.starters.some((s) => s.position === b.position),
      )!;
      const out = before.starters.find((s) => s.position === swap.position)!;
      const starters = before.starters
        .map((s) => s.playerId)
        .map((id) => (id === out.playerId ? swap.playerId : id));
      const saved = (
        await http
          .put(`/v1/teams/${team}/lineup`)
          .set(auth(1))
          .send({
            formation: before.formation,
            starters,
            version: before.lineupVersion,
          })
          .expect(200)
      ).body as Lineup;
      expect(saved.lineupVersion).toBe(before.lineupVersion + 1);
      expect(saved.starters.map((s) => s.playerId)).toContain(swap.playerId);
      expect(saved.bench.map((s) => s.playerId)).toContain(out.playerId);

      // Versão velha: outro aparelho gravou antes.
      await http
        .put(`/v1/teams/${team}/lineup`)
        .set(auth(1))
        .send({
          formation: before.formation,
          starters,
          version: before.lineupVersion,
        })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('LINEUP_VERSION_CONFLICT'));
      // Comissário não mexe no time dos outros; de fora nem vê.
      await http
        .put(`/v1/teams/${team}/lineup`)
        .set(auth(0))
        .send({ formation: before.formation, starters, version: 1 })
        .expect(403);
      await http.get(`/v1/teams/${team}/lineup`).set(auth(5)).expect(404);
    });

    it('formação que não bate é recusada com os problemas', async () => {
      const team = teamIds[2]!;
      const l = await lineup(team);
      const other: FormationCode =
        (Object.keys(FORMATIONS) as FormationCode[]).find(
          (f) => FORMATIONS[f].LAT === 0,
        ) ?? '3-5-2';
      const res = await http
        .put(`/v1/teams/${team}/lineup`)
        .set(auth(2))
        .send({
          formation: l.formation === other ? '4-4-2' : other,
          starters: l.starters.map((s) => s.playerId),
          version: l.lineupVersion,
        })
        .expect(400);
      expect(res.body.code).toBe('INVALID_LINEUP');
      expect(res.body.details.length).toBeGreaterThan(0);
      // Jogador de outro time.
      const foreign = (await lineup(teamIds[3]!)).starters[0]!.playerId;
      await http
        .put(`/v1/teams/${team}/lineup`)
        .set(auth(2))
        .send({
          formation: l.formation,
          starters: [...l.starters.slice(1).map((s) => s.playerId), foreign],
          version: l.lineupVersion,
        })
        .expect(400)
        .expect((r) => expect(r.body.code).toBe('INVALID_LINEUP'));
    });
  });

  describe('rodada: trava, pontuação, fechamento e correção', () => {
    let matchId: string;
    let postponedId: string;
    /** Time 0 e o adversário dele na rodada 1 (ou a folga). */
    let m1: Matchup;
    let starters0: LineupPlayer[];
    let bench0: LineupPlayer[];

    /**
     * Titular de linha com reserva da mesma posição no banco (o que vai
     * faltar), e um meia titular diferente dele.
     */
    const subPair = () => {
      const absent = starters0.find(
        (s) =>
          s.position !== 'GOL' && bench0.some((b) => b.position === s.position),
      )!;
      const sub = bench0.find((b) => b.position === absent.position)!;
      const mei = starters0.find(
        (s) => s.position === 'MEI' && s.playerId !== absent.playerId,
      )!;
      return { absent, sub, mei };
    };

    const scout = (match: string, player: string, code: string, qty: number) =>
      db.query(
        `insert into player_match_scouts (match_id, player_id, scout_code, qty)
         values ($1, $2, $3, $4)
         on conflict (match_id, player_id, scout_code) do update set qty = excluded.qty`,
        [match, player, code, qty],
      );
    const appear = (match: string, player: string, played: boolean) =>
      db.query(
        `insert into player_match_appearances (match_id, player_id, club_id, played)
         values ($1, $2, $3, $4)
         on conflict (match_id, player_id) do update set played = excluded.played`,
        [match, player, fx.clubId, played],
      );

    it('trava no horário: cópia congelada, confrontos ao vivo, edição fechada', async () => {
      const res = await http
        .get(`/v1/leagues/${leagueId}/matchups?round=1`)
        .set(auth(0))
        .expect(200);
      m1 = (res.body as Matchup[]).find(
        (m) =>
          m.away &&
          (m.home.teamId === teamIds[0] || m.away.teamId === teamIds[0]),
      )!;
      // Se o time 0 folga na rodada 1, usa o primeiro confronto.
      m1 ??= (res.body as Matchup[]).find((m) => m.away)!;
      const first = await lineup(m1.home.teamId);
      starters0 = first.starters;
      bench0 = first.bench;

      const {
        rows: [match],
      } = await db.query<{ id: string }>(
        `insert into matches (season_id, round_id, home_club_id, away_club_id, kickoff_at, status)
         values ($1, $2, $3, $4, now() - interval '1 hour', 'live') returning id`,
        [fx.seasonId, roundId(1), fx.clubId, club2],
      );
      matchId = match!.id;
      const {
        rows: [pp],
      } = await db.query<{ id: string }>(
        `insert into matches (season_id, round_id, home_club_id, away_club_id, status)
         values ($1, $2, $4, $3, 'postponed') returning id`,
        [fx.seasonId, roundId(1), fx.clubId, club2],
      );
      postponedId = pp!.id;
      await db.query(
        `update rounds set locks_at = now() - interval '1 second' where id = $1`,
        [roundId(1)],
      );

      // Antes do relógio passar, a escalação já não edita (locks_at venceu).
      expect((await lineup(m1.home.teamId)).lockedReason).toBe('ROUND_LOCKED');

      const tick = await http
        .post('/v1/internal/rounds/tick')
        .set(service)
        .expect(200);
      expect(tick.body.locked).toContain(1);

      const { rows: frozen } = await db.query(
        `select count(*)::int n from round_lineups where league_id = $1 and round_id = $2`,
        [leagueId, roundId(1)],
      );
      expect(frozen[0].n).toBe(5 * 18);
      const live = (
        await http
          .get(`/v1/leagues/${leagueId}/matchups`)
          .set(auth(0))
          .expect(200)
      ).body as Matchup[];
      expect(live.every((m) => m.round === 1 && m.status === 'live')).toBe(
        true,
      );

      const l = await lineup(m1.home.teamId);
      expect(l.editable).toBe(false);
      await http
        .put(`/v1/teams/${m1.home.teamId}/lineup`)
        .set(auth(ownerOf(m1.home.teamId)))
        .send({
          formation: l.formation,
          starters: l.starters.map((s) => s.playerId),
          version: l.lineupVersion,
        })
        .expect(409)
        .expect((r) => expect(r.body.code).toBe('ROUND_LOCKED'));

      const { rows: ev } = await db.query(
        `select event from realtime.messages where topic = $1`,
        [`league:${leagueId}`],
      );
      expect(ev.map((e) => e.event)).toContain('round_locked');
    });

    it('parcial: soma scouts da posição, sem substituição; adiado não pontua', async () => {
      const gk = starters0.find((s) => s.position === 'GOL')!;
      const { absent, sub, mei } = subPair();
      // GOL: 1 gol (8) + SG (5) + 2 defesas (2,6) = 15,6.
      await appear(matchId, gk.playerId, true);
      await scout(matchId, gk.playerId, 'GOAL', 1);
      await scout(matchId, gk.playerId, 'CLEAN_SHEET', 1);
      await scout(matchId, gk.playerId, 'SAVE', 2);
      // MEI: SG não vale para meia; 1 amarelo = -1.
      await appear(matchId, mei.playerId, true);
      await scout(matchId, mei.playerId, 'CLEAN_SHEET', 1);
      await scout(matchId, mei.playerId, 'YELLOW_CARD', 1);
      // Os outros titulares entraram (sem scouts).
      for (const st of starters0) {
        if (st.playerId !== absent.playerId) {
          await appear(matchId, st.playerId, true);
        }
      }
      // Um titular não entrou; o reserva da posição fez 1 gol (8).
      await appear(matchId, absent.playerId, false);
      await appear(matchId, sub.playerId, true);
      await scout(matchId, sub.playerId, 'GOAL', 1);
      // Jogo adiado: nada disso conta.
      await appear(postponedId, mei.playerId, true);
      await scout(postponedId, mei.playerId, 'GOAL', 3);

      const res = await rounds.processRoundById(roundId(1));
      expect(res).toMatchObject({ round: 1, closed: false, leagues: 1 });

      const team = (
        await http
          .get(`/v1/teams/${m1.home.teamId}/rounds/1`)
          .set(auth(0))
          .expect(200)
      ).body;
      expect(team.status).toBe('partial');
      expect(team.points).toBe(14.6);
      expect(team.subs).toEqual([]);
      const pts = Object.fromEntries(
        team.players.map((p: { playerId: string; points: number }) => [
          p.playerId,
          p.points,
        ]),
      );
      expect(pts[gk.playerId]).toBe(15.6);
      expect(pts[mei.playerId]).toBe(-1);

      const m = (
        await http.get(`/v1/matchups/${m1.id}`).set(auth(0)).expect(200)
      ).body;
      expect(m.matchup.status).toBe('live');
      expect(m.matchup.home.points).toBe(14.6);
      expect(m.matchup.winnerTeamId).toBeNull();
      expect(m.home.players).toHaveLength(18);

      const { rows: live } = await db.query(
        `select payload from realtime.messages where topic = $1 and event = 'scores_updated'`,
        [`live:${leagueId}`],
      );
      expect(live.at(-1)!.payload.status).toBe('partial');
    });

    it('fechamento: substituição, confrontos finais, classificação e janelas', async () => {
      await db.query(`update matches set status = 'finished' where id = $1`, [
        matchId,
      ]);
      const tick = await http
        .post('/v1/internal/rounds/tick')
        .set(service)
        .expect(200);
      expect(tick.body.closed).toContain(1);

      const { absent, sub } = subPair();
      const team = (
        await http
          .get(`/v1/teams/${m1.home.teamId}/rounds/1`)
          .set(auth(0))
          .expect(200)
      ).body;
      expect(team.status).toBe('final');
      expect(team.subs).toEqual([{ out: absent.playerId, in: sub.playerId }]);
      expect(team.points).toBe(22.6);
      const row = (id: string) =>
        team.players.find((p: { playerId: string }) => p.playerId === id);
      expect(row(sub.playerId)).toMatchObject({
        counts: true,
        subbedInFor: absent.playerId,
      });
      expect(row(absent.playerId)).toMatchObject({
        counts: false,
        played: false,
      });

      const final = (
        await http
          .get(`/v1/leagues/${leagueId}/matchups?round=1`)
          .set(auth(0))
          .expect(200)
      ).body as Matchup[];
      expect(final.every((m) => m.status === 'final')).toBe(true);
      const decided = final.find((m) => m.id === m1.id)!;
      expect(decided.winnerTeamId).toBe(m1.home.teamId);

      const standings = (
        await http
          .get(`/v1/leagues/${leagueId}/standings`)
          .set(auth(0))
          .expect(200)
      ).body;
      expect(standings[0]).toMatchObject({
        teamId: m1.home.teamId,
        position: 1,
        played: 1,
        wins: 1,
        tablePoints: 3,
      });
      // Folga não conta jogo.
      const bye = final.find((m) => !m.away)!;
      expect(
        standings.find((s: { teamId: string }) => s.teamId === bye.home.teamId)
          .played,
      ).toBe(0);
      // O outro confronto terminou 0 x 0: empate, ninguém ganha.
      const draw = final.find((m) => m.away && m.id !== m1.id)!;
      expect(draw.winnerTeamId).toBeNull();

      const { rows } = await db.query(
        `select status, closed_at, settles_at, fa_opens_at,
                extract(epoch from settles_at - closed_at)::int as window
           from rounds where id = $1`,
        [roundId(1)],
      );
      expect(rows[0]).toMatchObject({ status: 'closed', window: 48 * 3600 });
      expect(rows[0].fa_opens_at > rows[0].closed_at).toBe(true);

      // Rodada fechada: a escalação abre para a rodada 2.
      const l = await lineup(m1.home.teamId);
      expect(l.editable).toBe(true);
      expect(l.nextRound?.number).toBe(2);
    });

    it('correção de scout em 48 h recalcula; depois de consolidada, não', async () => {
      const gk = starters0.find((s) => s.position === 'GOL')!;
      // O gol do goleiro foi anulado: 15,6 → 7,6.
      await db.query(
        `delete from player_match_scouts where match_id = $1 and player_id = $2 and scout_code = 'GOAL'`,
        [matchId, gk.playerId],
      );
      await rounds.processRoundById(roundId(1));
      const { rows } = await db.query(
        `select points::float from player_round_points where league_id = $1 and round_id = $2 and player_id = $3`,
        [leagueId, roundId(1), gk.playerId],
      );
      expect(rows[0].points).toBe(7.6);

      await db.query(
        `update rounds set settles_at = now() - interval '1 second' where id = $1`,
        [roundId(1)],
      );
      const tick = await http
        .post('/v1/internal/rounds/tick')
        .set(service)
        .expect(200);
      expect(tick.body.settled).toContain(1);
      await scout(matchId, gk.playerId, 'GOAL', 5);
      const res = await rounds.processRoundById(roundId(1));
      expect(res).toMatchObject({ status: 'settled', leagues: 0 });
      const { rows: after } = await db.query(
        `select points::float from player_round_points where league_id = $1 and round_id = $2 and player_id = $3`,
        [leagueId, roundId(1), gk.playerId],
      );
      expect(after[0].points).toBe(7.6);
    });

    it('rodada de outro time sem cópia congelada: 404', async () => {
      await http
        .get(`/v1/teams/${teamIds[0]}/rounds/2`)
        .set(auth(0))
        .expect(404);
    });
  });
});
