import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SignJWT } from 'jose';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { RoundsService as RoundsServiceType } from '../../src/competition/rounds.service.js';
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
/** Valor padrão do gol (scout_types). */
const GOAL = 8;

async function token(sub: string) {
  return new SignJWT({ role: 'authenticated' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

interface Side {
  teamId: string;
  points: number | null;
  seed: number | null;
}
interface Matchup {
  id: string;
  round: number;
  stage: string;
  status: string;
  home: Side;
  away: Side | null;
  bracketSlot: number | null;
  winnerTeamId: string | null;
}
interface Playoffs {
  format: string;
  teams: number;
  leagueStatus: string;
  championTeamId: string | null;
  stages: { stage: string; round: number | null; matchups: Matchup[] }[];
}

/**
 * Liga de 4 times (todos no mata-mata) montada direto no banco: cada time
 * tem um atacante titular, e os gols dele decidem os confrontos. Fase de
 * liga nas rodadas 1-3, semifinal na 4 e final na 5.
 */
describe('mata-mata (banco)', () => {
  let app: INestApplication<App>;
  let http: ReturnType<typeof request>;
  let db: pg.Client;
  let fx: Fixture;
  let rounds: RoundsServiceType;
  const users: { id: string; auth: string }[] = [];
  const auth = (i: number) => ({ Authorization: `Bearer ${users[i]!.auth}` });
  let leagueId: string;
  /** t[i] é o time do usuário i; atk[i] o atacante dele. */
  let t: string[];
  let atk: string[];
  let freeAgent: string;
  let club2: string;
  const matchOf = new Map<number, string>();
  const roundId = (n: number) => fx.roundIds[n - 1]!;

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
    const { RoundsService } =
      await import('../../src/competition/rounds.service.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    await app.init();
    http = request(app.getHttpServer());
    rounds = app.get<RoundsServiceType>(RoundsService);
    db = await connect();
    for (let i = 0; i < 4; i++) {
      const id = await createAuthUser(db, `p${i}`);
      users.push({ id, auth: await token(id) });
    }
    fx = await seedSports(db, 40);
    const {
      rows: [c2],
    } = await db.query<{ id: string }>(
      `insert into clubs (season_id, name, short_name) values ($1, 'Rival FC', 'RIV') returning id`,
      [fx.seasonId],
    );
    club2 = c2!.id;
    ({ leagueId, teamIds: t } = await seedLeague(
      db,
      fx,
      users[0]!.id,
      users.slice(1).map((u) => u.id),
      { size: 4, status: 'regular' },
    ));
    const { rows: atas } = await db.query<{ id: string }>(
      `select id from players where season_id = $1 and position = 'ATA' order by name limit 5`,
      [fx.seasonId],
    );
    atk = atas.slice(0, 4).map((r) => r.id);
    freeAgent = atas[4]!.id;
    for (const [i, teamId] of t.entries()) {
      await db.query(
        `insert into roster_slots (league_id, team_id, player_id, slot_no, acquired_via)
         values ($1, $2, $3, 1, 'draft')`,
        [leagueId, teamId, atk[i]],
      );
      await db.query(
        `insert into lineup_slots (league_id, team_id, player_id, role)
         values ($1, $2, $3, 'starter')`,
        [leagueId, teamId, atk[i]],
      );
      await db.query(
        `insert into standings (league_id, team_id) values ($1, $2)`,
        [leagueId, teamId],
      );
    }
    // Todos contra todos, só ida.
    const phase: [number, number, number][] = [
      [1, 0, 1],
      [1, 2, 3],
      [2, 0, 2],
      [2, 1, 3],
      [3, 0, 3],
      [3, 1, 2],
    ];
    for (const [r, h, a] of phase) {
      await db.query(
        `insert into matchups (league_id, round_id, stage, home_team_id, away_team_id)
         values ($1, $2, 'league', $3, $4)`,
        [leagueId, roundId(r), t[h], t[a]],
      );
    }
  }, 120_000);

  afterAll(async () => {
    await app.close();
    await db.end();
  });

  const lock = async (n: number) => {
    const {
      rows: [m],
    } = await db.query<{ id: string }>(
      `insert into matches (season_id, round_id, home_club_id, away_club_id, kickoff_at, status)
       values ($1, $2, $3, $4, now() - interval '1 hour', 'live') returning id`,
      [fx.seasonId, roundId(n), fx.clubId, club2],
    );
    matchOf.set(n, m!.id);
    await db.query(
      `update rounds set locks_at = now() - interval '1 second' where id = $1`,
      [roundId(n)],
    );
    const res = await rounds.tick();
    expect(res.locked).toContain(n);
  };

  const setGoals = async (n: number, i: number, goals: number) => {
    const match = matchOf.get(n)!;
    await db.query(
      `insert into player_match_appearances (match_id, player_id, club_id, played)
       values ($1, $2, $3, true) on conflict (match_id, player_id) do nothing`,
      [match, atk[i], fx.clubId],
    );
    await db.query(
      `delete from player_match_scouts where match_id = $1 and player_id = $2`,
      [match, atk[i]],
    );
    if (goals > 0) {
      await db.query(
        `insert into player_match_scouts (match_id, player_id, scout_code, qty)
         values ($1, $2, 'GOAL', $3)`,
        [match, atk[i], goals],
      );
    }
  };

  /** Trava, marca os gols de cada time e fecha a rodada. */
  const play = async (n: number, goals: (number | null)[]) => {
    await lock(n);
    for (const [i, g] of goals.entries()) {
      if (g !== null) await setGoals(n, i, g);
    }
    await db.query(`update matches set status = 'finished' where id = $1`, [
      matchOf.get(n),
    ]);
    const res = await rounds.tick();
    expect(res.closed).toContain(n);
  };

  const playoffs = async () =>
    (
      await http
        .get(`/v1/leagues/${leagueId}/playoffs`)
        .set(auth(0))
        .expect(200)
    ).body as Playoffs;
  const league = async () =>
    (await http.get(`/v1/leagues/${leagueId}`).set(auth(0)).expect(200)).body;
  const eliminated = async () => {
    const { rows } = await db.query<{ id: string }>(
      `select id from teams where league_id = $1 and eliminated_at is not null`,
      [leagueId],
    );
    return rows.map((r) => r.id).sort();
  };
  const pair = (m: Matchup) => [m.home.teamId, m.away?.teamId];

  it('antes do fim da fase de liga a chave vem vazia', async () => {
    await play(1, [4, 3, 2, 1]);
    const p = await playoffs();
    expect(p).toMatchObject({
      format: 'semi',
      teams: 4,
      leagueStatus: 'regular',
      championTeamId: null,
    });
    expect(p.stages.map((s) => [s.stage, s.round])).toEqual([
      ['semi', 4],
      ['final', 5],
    ]);
    expect(p.stages.every((s) => s.matchups.length === 0)).toBe(true);
  });

  it('fim da fase de liga: semifinais 1x4 e 2x3 na rodada seguinte', async () => {
    await play(2, [4, 3, 2, 1]);
    // Proposta pendente expira quando a fase de liga acaba.
    await db.query(
      `insert into trades (league_id, proposer_team_id, receiver_team_id) values ($1, $2, $3)`,
      [leagueId, t[0], t[1]],
    );
    await play(3, [4, 3, 2, 1]);

    const p = await playoffs();
    expect(p.leagueStatus).toBe('playoffs');
    const semis = p.stages[0]!.matchups;
    expect(semis.map(pair)).toEqual([
      [t[0], t[3]],
      [t[1], t[2]],
    ]);
    expect(semis[0]).toMatchObject({
      round: 4,
      stage: 'semi',
      status: 'scheduled',
      bracketSlot: 1,
      home: { seed: 1 },
      away: { seed: 4 },
    });
    expect(p.stages[1]!.matchups).toEqual([]);
    // Liga de 4: ninguém fica de fora.
    expect(await eliminated()).toEqual([]);

    const { rows: tr } = await db.query(
      `select status from trades where league_id = $1`,
      [leagueId],
    );
    expect(tr.map((r) => r.status)).toEqual(['expired']);
    const { rows: ev } = await db.query(
      `select event from realtime.messages where topic = $1`,
      [`league:${leagueId}`],
    );
    expect(ev.map((e) => e.event)).toContain('playoffs_updated');

    // A rodada 4 aparece nos confrontos da liga.
    const m4 = (
      await http
        .get(`/v1/leagues/${leagueId}/matchups?round=4`)
        .set(auth(0))
        .expect(200)
    ).body as Matchup[];
    expect(m4).toHaveLength(2);
  });

  it('no mata-mata ninguém troca; time vivo contrata e dispensa', async () => {
    await expectPgError(
      db.query(
        `insert into trades (league_id, proposer_team_id, receiver_team_id) values ($1, $2, $3)`,
        [leagueId, t[0], t[1]],
      ),
      '55000',
    );
    await expectPgError(
      db.query(
        `insert into roster_transactions (league_id, team_id, player_id, type) values ($1, $2, $3, 'trade_in')`,
        [leagueId, t[0], freeAgent],
      ),
      '55000',
    );
    await db.query(
      `insert into roster_transactions (league_id, team_id, player_id, type) values ($1, $2, $3, 'add'), ($1, $2, $3, 'drop')`,
      [leagueId, t[0], freeAgent],
    );
  });

  it('semifinal: empate avança a melhor campanha; perdedores congelados', async () => {
    // 1x4 empata (2 a 2): passa o 1. 2x3: o 3 vence.
    await play(4, [2, 1, 3, 2]);
    const p = await playoffs();
    const [s1, s2] = p.stages[0]!.matchups;
    expect(s1).toMatchObject({
      status: 'final',
      home: { points: 2 * GOAL },
      away: { points: 2 * GOAL },
      winnerTeamId: t[0],
    });
    expect(s2!.winnerTeamId).toBe(t[2]);
    const final = p.stages[1]!.matchups;
    expect(final.map(pair)).toEqual([[t[0], t[2]]]);
    expect(final[0]).toMatchObject({
      round: 5,
      home: { seed: 1 },
      away: { seed: 3 },
    });
    expect(await eliminated()).toEqual([t[1], t[3]].sort());

    // Eliminado: escalação e elenco congelados.
    const lineup = (
      await http.get(`/v1/teams/${t[1]}/lineup`).set(auth(1)).expect(200)
    ).body;
    expect(lineup).toMatchObject({
      editable: false,
      lockedReason: 'TEAM_FROZEN',
    });
    await expectPgError(
      db.query(
        `insert into roster_transactions (league_id, team_id, player_id, type) values ($1, $2, $3, 'add')`,
        [leagueId, t[1], freeAgent],
      ),
      '55000',
    );
    const teams = (await league()).teams as {
      id: string;
      eliminated: boolean;
    }[];
    expect(teams.find((x) => x.id === t[1])!.eliminated).toBe(true);
    expect(teams.find((x) => x.id === t[0])!.eliminated).toBe(false);
  });

  it('correção antes da trava da final refaz a chave', async () => {
    // Gol a mais do 4º colocado na semi: ele passa e o 1º cai.
    await setGoals(4, 3, 3);
    await rounds.processRoundById(roundId(4));
    const p = await playoffs();
    expect(p.stages[0]!.matchups[0]!.winnerTeamId).toBe(t[3]);
    const final = p.stages[1]!.matchups;
    expect(final.map(pair)).toEqual([[t[2], t[3]]]);
    expect(final[0]).toMatchObject({ home: { seed: 3 }, away: { seed: 4 } });
    expect(await eliminated()).toEqual([t[0], t[1]].sort());
  });

  it('final: campeão e liga terminada', async () => {
    await play(5, [null, null, 1, 2]);
    // Só os finalistas tiveram escalação congelada.
    const { rows: frozen } = await db.query<{ team_id: string }>(
      `select distinct team_id from round_lineups where league_id = $1 and round_id = $2`,
      [leagueId, roundId(5)],
    );
    expect(frozen.map((r) => r.team_id).sort()).toEqual([t[2], t[3]].sort());

    const p = await playoffs();
    expect(p).toMatchObject({ leagueStatus: 'finished', championTeamId: t[3] });
    expect(p.stages[1]!.matchups[0]!.winnerTeamId).toBe(t[3]);
    const l = await league();
    expect(l).toMatchObject({ status: 'finished', championTeamId: t[3] });
    expect(await eliminated()).toEqual([t[0], t[1], t[2]].sort());
    const { rows } = await db.query(
      `select finished_at from leagues where id = $1`,
      [leagueId],
    );
    expect(rows[0].finished_at).not.toBeNull();
    const { rows: ev } = await db.query(
      `select payload from realtime.messages where topic = $1 and event = 'league_finished'`,
      [`league:${leagueId}`],
    );
    expect(ev[0].payload).toMatchObject({ championTeamId: t[3] });

    // Liga terminada: nem o campeão mexe no elenco.
    await expectPgError(
      db.query(
        `insert into roster_transactions (league_id, team_id, player_id, type) values ($1, $2, $3, 'add')`,
        [leagueId, t[3], freeAgent],
      ),
      '55000',
    );
  });

  it('banco recusa chave malformada e campeão de fora', async () => {
    await expectPgError(
      db.query(
        `insert into matchups (league_id, round_id, stage, home_team_id, away_team_id, home_seed, away_seed, bracket_slot)
         values ($1, $2, 'semi', $3, $4, 3, 2, 1)`,
        [leagueId, roundId(10), t[0], t[1]],
      ),
      '23514',
    );
    const other = await seedLeague(db, fx, users[0]!.id, []);
    await expectPgError(
      db.query(`update leagues set champion_team_id = $2 where id = $1`, [
        leagueId,
        other.teamIds[0],
      ]),
      '23503',
    );
  });
});
