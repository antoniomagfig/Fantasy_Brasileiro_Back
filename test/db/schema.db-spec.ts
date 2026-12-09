import type pg from 'pg';
import {
  asUser,
  connect,
  createAuthUser,
  expectPgError,
  type Fixture,
  seedLeague,
  seedSports,
  uniqueCode,
} from './helpers.js';

/**
 * Restrições, triggers e RLS das migrações, num Postgres comum. A RLS é
 * testada como o Supabase faz: papel authenticated + claims do JWT.
 */
describe('migrações: restrições, triggers e RLS', () => {
  let db: pg.Client;
  let fx: Fixture;

  beforeAll(async () => {
    db = await connect();
    fx = await seedSports(db);
  });
  afterAll(() => db.end());

  describe('perfil e Supabase Auth', () => {
    it('cadastro no Auth cria o perfil com o nome dos metadados', async () => {
      const id = await createAuthUser(db, 'Antonio');
      const { rows } = await db.query(
        'select display_name, timezone from profiles where id = $1',
        [id],
      );
      expect(rows[0]).toEqual({
        display_name: 'Antonio',
        timezone: 'America/Sao_Paulo',
      });
    });

    it('excluir a conta apaga o perfil e deixa o time sem dono', async () => {
      const commish = await createAuthUser(db, 'Comissário');
      const owner = await createAuthUser(db, 'Dono');
      const { teamIds } = await seedLeague(db, fx, commish, [owner]);
      await db.query('delete from auth.users where id = $1', [owner]);
      const { rows } = await db.query(
        'select owner_id from teams where id = $1',
        [teamIds[1]],
      );
      expect(rows[0].owner_id).toBeNull();
      const { rowCount } = await db.query(
        'select 1 from profiles where id = $1',
        [owner],
      );
      expect(rowCount).toBe(0);
    });
  });

  describe('regras no banco', () => {
    let leagueId: string;
    let teamIds: string[];

    beforeAll(async () => {
      const a = await createAuthUser(db, 'A');
      const b = await createAuthUser(db, 'B');
      ({ leagueId, teamIds } = await seedLeague(db, fx, a, [b]));
    });

    const addToRoster = (teamId: string, playerId: string, slot: number) =>
      db.query(
        `insert into roster_slots (league_id, team_id, player_id, slot_no, acquired_via)
         values ($1, $2, $3, $4, 'draft')`,
        [leagueId, teamId, playerId, slot],
      );

    it('jogador exclusivo na liga', async () => {
      await addToRoster(teamIds[0]!, fx.playerIds[0]!, 1);
      await expectPgError(
        addToRoster(teamIds[1]!, fx.playerIds[0]!, 1),
        '23505',
      );
    });

    it('elenco com no máximo 18 (slot de 1 a 18, único por time)', async () => {
      await expectPgError(
        addToRoster(teamIds[0]!, fx.playerIds[1]!, 19),
        '23514',
      );
      await expectPgError(
        addToRoster(teamIds[0]!, fx.playerIds[1]!, 1),
        '23505',
      );
    });

    it('time de outra liga não entra no elenco desta (FK composta)', async () => {
      const c = await createAuthUser(db, 'C');
      const other = await seedLeague(db, fx, c, []);
      await expectPgError(
        db.query(
          `insert into roster_slots (league_id, team_id, player_id, slot_no, acquired_via)
           values ($1, $2, $3, 1, 'draft')`,
          [leagueId, other.teamIds[0], fx.playerIds[5]],
        ),
        '23503',
      );
    });

    it('dispensa tira o jogador da escalação (cascata)', async () => {
      await addToRoster(teamIds[1]!, fx.playerIds[2]!, 1);
      await db.query(
        `insert into lineup_slots (league_id, team_id, player_id, role) values ($1, $2, $3, 'starter')`,
        [leagueId, teamIds[1], fx.playerIds[2]],
      );
      await db.query(
        'delete from roster_slots where team_id = $1 and player_id = $2',
        [teamIds[1], fx.playerIds[2]],
      );
      const { rowCount } = await db.query(
        'select 1 from lineup_slots where team_id = $1',
        [teamIds[1]],
      );
      expect(rowCount).toBe(0);
    });

    it('escalação só com jogador do elenco', async () => {
      await expectPgError(
        db.query(
          `insert into lineup_slots (league_id, team_id, player_id, role) values ($1, $2, $3, 'bench')`,
          [leagueId, teamIds[1], fx.playerIds[3]],
        ),
        '23503',
      );
    });

    it('jogador escolhido uma vez no draft', async () => {
      const {
        rows: [draft],
      } = await db.query(
        `insert into drafts (league_id, total_picks, updated_at) values ($1, 180, now()) returning id`,
        [leagueId],
      );
      const pick = (no: number, team: string) =>
        db.query(
          `insert into draft_picks (draft_id, league_id, pick_no, round, team_id, player_id, made_by)
           values ($1, $2, $3, 1, $4, $5, 'user')`,
          [draft.id, leagueId, no, team, fx.playerIds[4]],
        );
      await pick(1, teamIds[0]!);
      await expectPgError(pick(2, teamIds[1]!), '23505');
    });

    it('histórico de transações é imutável', async () => {
      // Dispensa e contratação só com a liga em andamento.
      await db.query(`update leagues set status = 'regular' where id = $1`, [
        leagueId,
      ]);
      const {
        rows: [t],
      } = await db.query(
        `insert into roster_transactions (league_id, team_id, player_id, type)
         values ($1, $2, $3, 'add') returning id`,
        [leagueId, teamIds[0], fx.playerIds[0]],
      );
      await expectPgError(
        db.query(`update roster_transactions set type = 'drop' where id = $1`, [
          t.id,
        ]),
        'P0001',
      );
      await db.query(`update leagues set status = 'setup' where id = $1`, [
        leagueId,
      ]);
    });

    it('pontos da liga entre -10 e +10', async () => {
      await expectPgError(
        db.query(
          `insert into league_scoring (league_id, scout_code, points) values ($1, 'GOAL', 10.5)`,
          [leagueId],
        ),
        '23514',
      );
    });

    it('só uma temporada atual', async () => {
      await db.query('update seasons set is_current = false');
      await db.query(
        `insert into seasons (year, provider, is_current, updated_at) values (2001, 'x', true, now())`,
      );
      await expectPgError(
        db.query(
          `insert into seasons (year, provider, is_current, updated_at) values (2002, 'x', true, now())`,
        ),
        '23505',
      );
      // Anos fora da faixa de seedSports (2040 a 2100), que é sorteada e
      // podia colidir com 2099/2100 conforme a ordem dos arquivos.
      await db.query(`delete from seasons where year = 2001`);
    });
  });

  describe('configuração da liga', () => {
    let commish: string;
    beforeAll(async () => {
      commish = await createAuthUser(db, 'Config');
    });

    const insertLeague = (size: number, format: string, startRound: number) =>
      db.query(
        `insert into leagues (name, season_id, commissioner_id, size, start_round, playoff_format, invite_code, tiebreak_seed, updated_at)
         values ('Liga X', $1, $2, $3, $4, $5::playoff_format, $6, 1, now())`,
        [fx.seasonId, commish, size, startRound, format, uniqueCode()],
      );

    it('tamanho entre 4 e 12', async () => {
      await expectPgError(insertLeague(3, 'semi', 1), '23514');
      await expectPgError(insertLeague(13, 'semi', 1), '23514');
    });

    it('quartas só com 8 times ou mais', async () => {
      await expectPgError(insertLeague(7, 'quarters', 1), '23514');
      await insertLeague(8, 'quarters', 1);
    });

    it('a liga cabe nas 38 rodadas', async () => {
      // 12 times com quartas = 11 + 3 = 14 rodadas: começa no máximo na 25.
      await insertLeague(12, 'quarters', 25);
      await expectPgError(insertLeague(12, 'quarters', 26), '23514');
    });

    it('tempo por escolha entre 15 e 60 s', async () => {
      await expectPgError(
        db.query(
          `insert into leagues (name, season_id, commissioner_id, start_round, pick_seconds, invite_code, tiebreak_seed, updated_at)
           values ('Liga Y', $1, $2, 1, 61, $3, 1, now())`,
          [fx.seasonId, commish, uniqueCode()],
        ),
        '23514',
      );
    });
  });

  describe('RLS', () => {
    let alice: string; // comissária
    let bob: string; // membro
    let carol: string; // de fora
    let leagueId: string;
    let teamIds: string[];

    beforeAll(async () => {
      alice = await createAuthUser(db, 'Alice');
      bob = await createAuthUser(db, 'Bob');
      carol = await createAuthUser(db, 'Carol');
      ({ leagueId, teamIds } = await seedLeague(db, fx, alice, [bob]));
      await db.query(
        `insert into league_scoring (league_id, scout_code, points) values ($1, 'GOAL', 8)`,
        [leagueId],
      );
      await db.query(
        `insert into draft_queue (league_id, team_id, player_id, rank) values ($1, $2, $3, 1)`,
        [leagueId, teamIds[1], fx.playerIds[10]],
      );
      await db.query(
        `insert into push_tokens (user_id, expo_token, platform) values ($1, $2, 'ios')`,
        [bob, `ExponentPushToken[${bob}]`],
      );
    });

    const count = async (sql: string, params: unknown[] = []) =>
      Number((await db.query(sql, params)).rows[0].n);

    it('membros leem a liga e os times; quem é de fora não vê nada', async () => {
      for (const user of [alice, bob]) {
        await asUser(db, user, async () => {
          expect(
            await count('select count(*) n from leagues where id = $1', [
              leagueId,
            ]),
          ).toBe(1);
          expect(
            await count('select count(*) n from teams where league_id = $1', [
              leagueId,
            ]),
          ).toBe(2);
          expect(
            await count(
              'select count(*) n from league_scoring where league_id = $1',
              [leagueId],
            ),
          ).toBe(1);
        });
      }
      await asUser(db, carol, async () => {
        expect(
          await count('select count(*) n from leagues where id = $1', [
            leagueId,
          ]),
        ).toBe(0);
        expect(
          await count('select count(*) n from teams where league_id = $1', [
            leagueId,
          ]),
        ).toBe(0);
      });
    });

    it('dados esportivos: qualquer logado lê, anônimo não', async () => {
      await asUser(db, carol, async () => {
        expect(
          await count('select count(*) n from players where season_id = $1', [
            fx.seasonId,
          ]),
        ).toBe(fx.playerIds.length);
        expect(await count('select count(*) n from scout_types')).toBe(20);
      });
      await asUser(db, null, async () => {
        await expectPgError(db.query('select * from players limit 1'), '42501');
      });
    });

    it('fila do draft: só o dono do time', async () => {
      await asUser(db, bob, async () => {
        expect(await count('select count(*) n from draft_queue')).toBe(1);
      });
      await asUser(db, alice, async () => {
        expect(await count('select count(*) n from draft_queue')).toBe(0);
      });
    });

    it('perfis: o próprio e quem divide liga', async () => {
      await asUser(db, bob, async () => {
        expect(
          await count('select count(*) n from profiles where id = any($1)', [
            [alice, bob, carol],
          ]),
        ).toBe(2);
      });
      await asUser(db, carol, async () => {
        expect(
          await count('select count(*) n from profiles where id = any($1)', [
            [alice, bob, carol],
          ]),
        ).toBe(1);
      });
    });

    it('tokens de push: só os próprios', async () => {
      await asUser(db, bob, async () => {
        expect(await count('select count(*) n from push_tokens')).toBe(1);
      });
      await asUser(db, alice, async () => {
        expect(await count('select count(*) n from push_tokens')).toBe(0);
      });
    });

    it('troca pendente só para os envolvidos; aceita para a liga toda', async () => {
      const dave = await createAuthUser(db, 'Dave');
      await db.query(
        `insert into teams (league_id, owner_id, name, updated_at) values ($1, $2, 'Dave FC', now())`,
        [leagueId, dave],
      );
      // Trocas só na fase de liga.
      await db.query(`update leagues set status = 'regular' where id = $1`, [
        leagueId,
      ]);
      const {
        rows: [trade],
      } = await db.query(
        `insert into trades (league_id, proposer_team_id, receiver_team_id, updated_at)
         values ($1, $2, $3, now()) returning id`,
        [leagueId, teamIds[0], teamIds[1]],
      );
      await db.query(
        `insert into trade_items (trade_id, league_id, player_id, from_team_id) values ($1, $2, $3, $4)`,
        [trade.id, leagueId, fx.playerIds[11], teamIds[0]],
      );
      await asUser(db, bob, async () => {
        expect(await count('select count(*) n from trades')).toBe(1);
        expect(await count('select count(*) n from trade_items')).toBe(1);
      });
      await asUser(db, dave, async () => {
        expect(await count('select count(*) n from trades')).toBe(0);
        expect(await count('select count(*) n from trade_items')).toBe(0);
      });
      await db.query(`update trades set status = 'accepted' where id = $1`, [
        trade.id,
      ]);
      await asUser(db, dave, async () => {
        expect(await count('select count(*) n from trades')).toBe(1);
      });
    });

    it('o app não escreve em nada', async () => {
      await asUser(db, alice, async () => {
        await expectPgError(
          db.query(`update leagues set name = 'Hackeada' where id = $1`, [
            leagueId,
          ]),
          '42501',
        );
      });
      await asUser(db, bob, async () => {
        await expectPgError(
          db.query(
            `insert into roster_slots (league_id, team_id, player_id, slot_no, acquired_via)
             values ($1, $2, $3, 1, 'draft')`,
            [leagueId, teamIds[1], fx.playerIds[12]],
          ),
          '42501',
        );
      });
    });

    it('provider_refs e idempotency_keys: ninguém lê', async () => {
      await db.query(
        `insert into provider_refs (entity, internal_id, provider, external_id) values ('club', $1, 'test', $2)`,
        [fx.clubId, `rls-${Date.now()}`],
      );
      await asUser(db, alice, async () => {
        expect(await count('select count(*) n from provider_refs')).toBe(0);
      });
    });

    it('Realtime: canais da liga para membros, canal do time para o dono', async () => {
      const canRead = (user: string, topic: string) =>
        asUser(
          db,
          user,
          async () =>
            (
              await db.query<{ ok: boolean }>(
                'select public.can_read_topic(realtime.topic()) ok',
              )
            ).rows[0]!.ok,
          topic,
        );
      expect(await canRead(bob, `draft:${leagueId}`)).toBe(true);
      expect(await canRead(carol, `draft:${leagueId}`)).toBe(false);
      expect(await canRead(bob, `league:${leagueId}`)).toBe(true);
      expect(await canRead(bob, `team:${teamIds[1]}`)).toBe(true);
      expect(await canRead(alice, `team:${teamIds[1]}`)).toBe(false);
      expect(await canRead(bob, 'draft:nao-e-uuid')).toBe(false);
      expect(await canRead(bob, `chat:${leagueId}`)).toBe(false);

      await db.query(
        `insert into realtime.messages (topic, event) values ($1, 'pick')`,
        [`draft:${leagueId}`],
      );
      const visible = (user: string) =>
        asUser(
          db,
          user,
          async () =>
            Number(
              (
                await db.query(
                  `select count(*) n from realtime.messages where topic = $1`,
                  [`draft:${leagueId}`],
                )
              ).rows[0].n,
            ),
          `draft:${leagueId}`,
        );
      expect(await visible(bob)).toBe(1);
      expect(await visible(carol)).toBe(0);
    });
  });
});
