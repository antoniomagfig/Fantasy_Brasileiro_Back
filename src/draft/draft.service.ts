import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiError, type ErrorCode } from '../common/api-error.js';
import { createLeagueSchedule } from '../competition/schedule.js';
import { PrismaService, type Tx } from '../database/prisma.service.js';
import {
  Prisma,
  type Draft,
  type League,
  type Team,
} from '../generated/prisma/client.js';
import { MIN_TEAMS, startRoundIfDraftNow } from '../leagues/league-rules.js';
import {
  draftScheduledNote,
  draftStartedNote,
  draftTurnPush,
} from '../notifications/push-messages.js';
import { notify } from '../notifications/notify.js';
import { drawOrder, settleOrder } from './draft-order.js';
import {
  allowedPositions,
  AUTO_PICKS_TO_AUTODRAFT,
  AUTO_TEAM_PICK_MS,
  countPositions,
  draftRound,
  formationFromEnum,
  formationToEnum,
  initialLineup,
  MIN_RESUME_MS,
  PICK_ANNOUNCE_MS,
  PICK_GRACE_MS,
  type Position,
  slotForPick,
  totalPicks,
} from './draft-rules.js';
import type {
  AutoDraftResultDto,
  CurrentPickDto,
  DraftPickDto,
  DraftQueueDto,
  DraftStateDto,
  MakePickInput,
  ReplaceQueueInput,
  ScheduleDraftInput,
} from './draft.dto.js';
import { type DraftEvent, DraftEvents } from './draft.events.js';

/** Liga, draft travado e times na ordem sorteada (slot 1 a N). */
interface Ctx {
  league: League;
  draft: Draft;
  teams: Team[];
}

const isAutoTeam = (t: Pick<Team, 'autoDraft' | 'ownerId'>) =>
  t.autoDraft || t.ownerId === null;

/**
 * Draft simulado: todos os times estão no automático (cada dono ligou a
 * escolha automática, e time sem dono já escolhe sozinho). Aí ninguém
 * precisa ver o anúncio de cada escolha nem a pausa entre rodadas: as
 * escolhas saem uma por volta do relógio (~1 a 2 s), pelos favoritos de
 * cada um. Basta alguém desligar para o ritmo normal voltar na escolha
 * seguinte.
 */
const isSimulated = (teams: Pick<Team, 'autoDraft' | 'ownerId'>[]) =>
  teams.length > 0 && teams.every(isAutoTeam);

const conflict = (code: ErrorCode, message: string) =>
  ApiError.conflict(code, message);

/**
 * Draft ao vivo. Cada ação é uma transação curta que começa travando a
 * linha de drafts (select ... for update): escolha do usuário, escolha
 * automática do relógio, pausa e retomada ficam em fila, e quem chega
 * depois encontra a vez já avançada (NOT_ON_CLOCK). As restrições únicas
 * de draft_picks e roster_slots são a última defesa.
 *
 * O prazo da vez fica em drafts.pick_deadline, no relógio do banco. Por
 * isso o cronômetro sobrevive a reinício: o relógio (DraftClock) só procura
 * prazos vencidos no banco.
 */
@Injectable()
export class DraftService {
  private readonly logger = new Logger(DraftService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: DraftEvents,
  ) {}

  // -------------------------------------------------------------------------
  // Leitura
  // -------------------------------------------------------------------------

  async state(user: AuthUser, leagueId: string): Promise<DraftStateDto> {
    const db = this.prisma.db;
    const league = await db.league.findUnique({ where: { id: leagueId } });
    if (!league || !(await isMember(db, leagueId, user.id))) {
      throw ApiError.notFound('Liga não encontrada');
    }
    return readState(db, league);
  }

  // -------------------------------------------------------------------------
  // Comissário
  // -------------------------------------------------------------------------

  /** Marca, remarca ou desmarca (null) o início automático. */
  async schedule(
    user: AuthUser,
    leagueId: string,
    input: ScheduleDraftInput,
  ): Promise<DraftStateDto> {
    return this.prisma.transaction(async (tx) => {
      const league = await this.lockLeagueForCommissioner(tx, user, leagueId);
      assertCanStart(league);
      const draft = await lockDraft(tx, leagueId);
      if (draft && draft.status !== 'scheduled') {
        throw conflict('DRAFT_ALREADY_STARTED', 'O draft já começou');
      }
      const scheduledAt = input.scheduledAt
        ? new Date(input.scheduledAt)
        : null;
      const previous = draft?.scheduledAt ?? null;
      if (scheduledAt && scheduledAt <= (await dbNow(tx))) {
        throw new ApiError(
          HttpStatus.BAD_REQUEST,
          'SCHEDULE_IN_PAST',
          'A data do draft precisa estar no futuro',
        );
      }
      let saved = await tx.draft.upsert({
        where: { leagueId },
        create: {
          leagueId,
          scheduledAt,
          // Provisório: o total certo sai do número de times no início.
          totalPicks: totalPicks(league.size, league.rosterSize),
        },
        update: { scheduledAt },
      });
      if (scheduledAt && !saved.orderDrawnAt) {
        // Marcar a data sorteia a ordem, para todos verem antes do início.
        saved = await this.drawLocked(tx, league, saved);
      }
      await this.emit(
        tx,
        { league, draft: saved, teams: [] },
        'draft_scheduled',
        {
          scheduledAt: scheduledAt?.toISOString() ?? null,
        },
      );
      if (previous?.getTime() !== scheduledAt?.getTime()) {
        await notifyScheduled(tx, league, scheduledAt, previous);
      }
      return readState(tx, league);
    });
  }

  /**
   * Comissário sorteia a ordem antes do início, uma vez só: depois de
   * sorteada ela não muda (quem entra vai para o fim, quem sai fecha o
   * buraco). A ordem fica visível para todos no GET do draft e em
   * teams.draftSlot.
   */
  async drawOrder(user: AuthUser, leagueId: string): Promise<DraftStateDto> {
    return this.prisma.transaction(async (tx) => {
      const league = await this.lockLeagueForCommissioner(tx, user, leagueId);
      assertCanStart(league);
      const existing = await lockDraft(tx, leagueId);
      if (existing && existing.status !== 'scheduled') {
        throw conflict('DRAFT_ALREADY_STARTED', 'O draft já começou');
      }
      if (existing?.orderDrawnAt) {
        throw conflict(
          'ORDER_ALREADY_DRAWN',
          'A ordem do draft já foi sorteada e não pode ser sorteada de novo',
        );
      }
      const draft = await tx.draft.upsert({
        where: { leagueId },
        create: {
          leagueId,
          totalPicks: totalPicks(league.size, league.rosterSize),
        },
        update: {},
      });
      await this.drawLocked(tx, league, draft);
      return readState(tx, league);
    });
  }

  /** Comissário começa o draft agora (com ou sem data marcada). */
  async start(user: AuthUser, leagueId: string): Promise<DraftStateDto> {
    return this.prisma.transaction(async (tx) => {
      const league = await this.lockLeagueForCommissioner(tx, user, leagueId);
      const problem = await startProblem(tx, league);
      if (problem) throw problem;
      await this.startLocked(tx, league);
      return readState(
        tx,
        (await tx.league.findUnique({ where: { id: leagueId } }))!,
      );
    });
  }

  async pause(user: AuthUser, leagueId: string): Promise<DraftStateDto> {
    return this.prisma.transaction(async (tx) => {
      const ctx = await this.lockForCommissioner(tx, user, leagueId);
      if (ctx.draft.status !== 'live') {
        throw conflict('DRAFT_NOT_LIVE', 'O draft não está em andamento');
      }
      await this.pauseLocked(tx, ctx, 'commissioner');
      return readState(tx, ctx.league);
    });
  }

  async resume(user: AuthUser, leagueId: string): Promise<DraftStateDto> {
    return this.prisma.transaction(async (tx) => {
      const ctx = await this.lockForCommissioner(tx, user, leagueId);
      if (ctx.draft.status !== 'paused') {
        throw conflict('DRAFT_NOT_PAUSED', 'O draft não está pausado');
      }
      await this.resumeLocked(tx, ctx, 'commissioner');
      return readState(tx, ctx.league);
    });
  }

  // -------------------------------------------------------------------------
  // Escolha do usuário
  // -------------------------------------------------------------------------

  async pick(
    user: AuthUser,
    leagueId: string,
    input: MakePickInput,
  ): Promise<DraftPickDto> {
    return this.prisma.transaction(async (tx) => {
      const draft = await lockDraft(tx, leagueId);
      const league = await tx.league.findUnique({ where: { id: leagueId } });
      if (!league || !(await isMember(tx, leagueId, user.id))) {
        throw ApiError.notFound('Liga não encontrada');
      }
      if (!draft || draft.status === 'scheduled') {
        throw conflict('DRAFT_NOT_LIVE', 'O draft ainda não começou');
      }
      if (draft.status === 'done') {
        throw conflict('DRAFT_FINISHED', 'O draft já terminou');
      }
      const ctx: Ctx = {
        league,
        draft,
        teams: await orderedTeams(tx, leagueId),
      };

      if (input.pickNo < draft.currentPickNo) {
        // Reenvio da mesma escolha (rede ruim): devolve o que foi gravado.
        const done = await tx.draftPick.findUnique({
          where: {
            draftId_pickNo: { draftId: draft.id, pickNo: input.pickNo },
          },
          include: { team: true },
        });
        if (
          done?.playerId === input.playerId &&
          done.team.ownerId === user.id
        ) {
          return pickDto(tx, done.id);
        }
        throw conflict('NOT_ON_CLOCK', 'Essa vez já passou');
      }
      if (input.pickNo > draft.currentPickNo) {
        throw conflict('NOT_ON_CLOCK', 'Ainda não é essa escolha');
      }
      if (draft.status === 'paused') {
        throw conflict('DRAFT_NOT_LIVE', 'O draft está pausado');
      }
      const team = teamOnClock(ctx, draft.currentPickNo);
      if (team.ownerId !== user.id) {
        throw conflict('NOT_YOUR_TURN', 'Não é a vez do seu time');
      }
      const [{ expired } = { expired: true }] = await tx.$queryRaw<
        { expired: boolean }[]
      >`select now() > pick_deadline + ${PICK_GRACE_MS} * interval '1 millisecond' as expired
          from public.drafts where id = ${draft.id}::uuid`;
      if (expired) {
        throw conflict('PICK_EXPIRED', 'O tempo da escolha acabou');
      }

      const player = await tx.player.findFirst({
        where: { id: input.playerId, seasonId: league.seasonId },
      });
      if (!player || player.status === 'left' || player.clubId === null) {
        throw conflict(
          'PLAYER_NOT_AVAILABLE',
          'Jogador não está disponível nesta temporada',
        );
      }
      const taken = await tx.draftPick.findUnique({
        where: { draftId_playerId: { draftId: draft.id, playerId: player.id } },
      });
      if (taken) throw conflict('PLAYER_TAKEN', 'Jogador já foi escolhido');

      const mine = await teamPositions(tx, draft.id, team.id);
      if (
        !allowedPositions(
          countPositions(mine),
          mine.length,
          league.rosterSize,
        ).includes(player.position)
      ) {
        throw conflict(
          'FORMATION_IMPOSSIBLE',
          'Com essa escolha o elenco não fecha nenhuma formação válida',
        );
      }

      if (team.autoDraft) {
        // O usuário voltou: sai do modo automático.
        await tx.team.update({
          where: { id: team.id },
          data: { autoDraft: false },
        });
        team.autoDraft = false;
        await this.emit(tx, ctx, 'auto_draft_changed', {
          teamId: team.id,
          autoDraft: false,
        });
      }
      const pickId = await this.makePick(tx, ctx, team, player.id, 'user');
      return pickDto(tx, pickId);
    });
  }

  // -------------------------------------------------------------------------
  // Fila de preferência e modo automático
  // -------------------------------------------------------------------------

  async queue(user: AuthUser, teamId: string): Promise<DraftQueueDto> {
    const team = await this.ownTeam(this.prisma.db, user, teamId);
    return readQueue(this.prisma.db, team);
  }

  async replaceQueue(
    user: AuthUser,
    teamId: string,
    input: ReplaceQueueInput,
  ): Promise<DraftQueueDto> {
    return this.prisma.transaction(async (tx) => {
      await tx.$queryRaw`select id from public.teams where id = ${teamId}::uuid for update`;
      const team = await this.ownTeam(tx, user, teamId);
      const league = await tx.league.findUniqueOrThrow({
        where: { id: team.leagueId },
        include: { draft: true },
      });
      assertDraftNotOver(league);
      const valid = await tx.player.findMany({
        where: {
          id: { in: input.playerIds },
          seasonId: league.seasonId,
          status: { not: 'left' },
          clubId: { not: null },
          ...(league.draft
            ? { draftPicks: { none: { draftId: league.draft.id } } }
            : {}),
        },
        select: { id: true },
      });
      const ok = new Set(valid.map((p) => p.id));
      const ids = input.playerIds.filter((id) => ok.has(id));
      await tx.draftQueueItem.deleteMany({ where: { teamId } });
      await tx.draftQueueItem.createMany({
        data: ids.map((playerId, i) => ({
          leagueId: team.leagueId,
          teamId,
          playerId,
          rank: i + 1,
        })),
      });
      return readQueue(tx, team);
    });
  }

  /**
   * "Estou pronto" na sala de espera. Só informativo: não muda quando o
   * draft começa. Só o dono, e só antes do início.
   */
  async setReady(
    user: AuthUser,
    teamId: string,
    ready: boolean,
  ): Promise<DraftStateDto> {
    return this.prisma.transaction(async (tx) => {
      const found = await this.ownTeam(tx, user, teamId);
      await tx.$queryRaw`select id from public.leagues where id = ${found.leagueId}::uuid for update`;
      const league = await tx.league.findUniqueOrThrow({
        where: { id: found.leagueId },
      });
      const existing = await lockDraft(tx, league.id);
      if (
        existing?.status === 'paused' &&
        existing.pauseReason === 'round_break'
      ) {
        return this.setReadyInBreak(tx, league, existing, teamId, ready);
      }
      assertCanStart(league);
      if (existing && existing.status !== 'scheduled') {
        throw conflict('DRAFT_ALREADY_STARTED', 'O draft já começou');
      }
      // O evento sobe drafts.version: cria a linha se o draft não foi marcado.
      const draft =
        existing ??
        (await tx.draft.create({
          data: {
            leagueId: league.id,
            totalPicks: totalPicks(league.size, league.rosterSize),
          },
        }));
      const [row] = await tx.$queryRaw<{ draft_ready_at: Date | null }[]>`
        update public.teams
           set draft_ready_at = case when ${ready} then coalesce(draft_ready_at, now()) end
         where id = ${teamId}::uuid
         returning draft_ready_at`;
      await this.emit(tx, { league, draft, teams: [] }, 'draft_ready_changed', {
        teamId,
        ready,
        readyAt: row?.draft_ready_at?.toISOString() ?? null,
      });
      return readState(tx, league);
    });
  }

  /**
   * "Pronto" na pausa entre rodadas. Quando todos os times com dono
   * presente (fora do modo automático) estão prontos, a rodada começa sem
   * esperar o comissário.
   */
  private async setReadyInBreak(
    tx: Tx,
    league: League,
    draft: Draft,
    teamId: string,
    ready: boolean,
  ): Promise<DraftStateDto> {
    const ctx: Ctx = {
      league,
      draft,
      teams: await orderedTeams(tx, league.id),
    };
    const [row] = await tx.$queryRaw<{ draft_ready_at: Date | null }[]>`
      update public.teams
         set draft_ready_at = case when ${ready} then coalesce(draft_ready_at, now()) end
       where id = ${teamId}::uuid
       returning draft_ready_at`;
    await this.emit(tx, ctx, 'draft_ready_changed', {
      teamId,
      ready,
      readyAt: row?.draft_ready_at?.toISOString() ?? null,
    });
    if (ready) await this.resumeBreakIfAllReady(tx, ctx);
    return readState(tx, league);
  }

  /**
   * Na pausa entre rodadas, começa a próxima se ninguém mais é esperado:
   * todo time com dono fora do automático já marcou pronto.
   */
  private async resumeBreakIfAllReady(tx: Tx, ctx: Ctx): Promise<void> {
    const waiting = await tx.team.count({
      where: {
        leagueId: ctx.league.id,
        draftSlot: { not: null },
        ownerId: { not: null },
        autoDraft: false,
        draftReadyAt: null,
      },
    });
    if (waiting === 0) await this.resumeLocked(tx, ctx, 'all_ready');
  }

  async setAutoDraft(
    user: AuthUser,
    teamId: string,
    enabled: boolean,
  ): Promise<AutoDraftResultDto> {
    return this.prisma.transaction(async (tx) => {
      const found = await this.ownTeam(tx, user, teamId);
      const draft = await lockDraft(tx, found.leagueId);
      const league = await tx.league.findUniqueOrThrow({
        where: { id: found.leagueId },
        include: { draft: true },
      });
      assertDraftNotOver(league);
      const team = await tx.team.update({
        where: { id: teamId },
        data: { autoDraft: enabled },
      });
      if (draft && (draft.status === 'live' || draft.status === 'paused')) {
        const ctx: Ctx = {
          league,
          draft,
          teams: await orderedTeams(tx, league.id),
        };
        const onClock =
          draft.status === 'live' &&
          teamOnClock(ctx, draft.currentPickNo).id === teamId;
        if (enabled && onClock) {
          // Na vez: escolhe logo, sem esperar o cronômetro inteiro (mas
          // depois do anúncio da escolha anterior).
          await tx.$executeRaw`
            update public.drafts
               set pick_deadline = least(pick_deadline,
                     greatest(clock_starts_at, clock_timestamp())
                       + ${AUTO_TEAM_PICK_MS} * interval '1 millisecond')
             where id = ${draft.id}::uuid`;
        } else if (!enabled && onClock) {
          // Desligou na própria vez (por exemplo, para sair do draft
          // simulado): ganha o tempo inteiro para escolher.
          await tx.$executeRaw`
            update public.drafts
               set pick_deadline = greatest(pick_deadline,
                     greatest(clock_starts_at, clock_timestamp())
                       + ${league.pickSeconds * 1000} * interval '1 millisecond')
             where id = ${draft.id}::uuid`;
        }
        await this.emit(tx, ctx, 'auto_draft_changed', {
          teamId,
          autoDraft: enabled,
          simulated: isSimulated(ctx.teams),
        });
        if (
          enabled &&
          draft.status === 'paused' &&
          draft.pauseReason === 'round_break'
        ) {
          // Quem liga o automático na pausa deixa de ser esperado.
          await this.resumeBreakIfAllReady(tx, ctx);
        }
      } else if (league.status === 'setup') {
        // Antes do início: a sala vê quem topou simular o draft. O evento
        // sobe drafts.version, então cria a linha se ainda não existe.
        const row =
          draft ??
          (await tx.draft.create({
            data: {
              leagueId: league.id,
              totalPicks: totalPicks(league.size, league.rosterSize),
            },
          }));
        const lobby = await tx.team.findMany({
          where: { leagueId: league.id },
          select: { autoDraft: true, ownerId: true },
        });
        await this.emit(
          tx,
          { league, draft: row, teams: [] },
          'auto_draft_changed',
          { teamId, autoDraft: enabled, simulated: isSimulated(lobby) },
        );
      }
      return { teamId, autoDraft: team.autoDraft };
    });
  }

  // -------------------------------------------------------------------------
  // Relógio
  // -------------------------------------------------------------------------

  /**
   * Faz uma escolha automática vencida e diz se fez alguma. O relógio
   * chama em laço até não sobrar nada. Com várias instâncias, skip locked garante que duas nunca pegam o mesmo draft.
   */
  async processDue(): Promise<boolean> {
    return this.prisma.transaction(async (tx) => {
      // Escolhas vencidas. A tolerância é a mesma da rota de escolha, então
      // nunca há um instante em que as duas valem.
      const due = await tx.$queryRaw<{ league_id: string }[]>`
        select league_id from public.drafts
         where status = 'live'
           and pick_deadline < now() - ${PICK_GRACE_MS} * interval '1 millisecond'
         order by pick_deadline
         limit 1
         for update skip locked`;
      if (due[0]) {
        await this.autoPickLocked(tx, due[0].league_id, true);
        return true;
      }
      // O horário marcado é só informativo: quem começa é o comissário.
      return false;
    });
  }

  // -------------------------------------------------------------------------
  // Passos internos (sempre com o draft travado)
  // -------------------------------------------------------------------------

  /** Sorteia a ordem, marca order_drawn_at e avisa a sala. */
  private async drawLocked(tx: Tx, league: League, draft: Draft) {
    await drawOrder(tx, league.id);
    const [row] = await tx.$queryRaw<{ order_drawn_at: Date }[]>`
      update public.drafts set order_drawn_at = now()
       where id = ${draft.id}::uuid returning order_drawn_at`;
    const updated = { ...draft, orderDrawnAt: row!.order_drawn_at };
    const teams = await orderedTeams(tx, league.id);
    await this.emit(
      tx,
      // Sem times no contexto: antes do início não há vez para anunciar.
      { league, draft: updated, teams: [] },
      'draft_order_drawn',
      {
        orderDrawnAt: row!.order_drawn_at.toISOString(),
        order: orderDto(teams),
      },
    );
    return updated;
  }

  private async startLocked(tx: Tx, league: League): Promise<void> {
    // A ordem já foi sorteada (startProblem exige); só fecha buracos.
    await settleOrder(tx, league.id);
    const order = await orderedTeams(tx, league.id);
    const updatedLeague = await tx.league.update({
      where: { id: league.id },
      // O tamanho passa a ser o número real de times (calendário da liga).
      data: { status: 'drafting', size: order.length },
    });
    await lockDraft(tx, league.id);
    const draft = await tx.draft.upsert({
      where: { leagueId: league.id },
      create: {
        leagueId: league.id,
        status: 'live',
        totalPicks: totalPicks(order.length, league.rosterSize),
      },
      update: {
        status: 'live',
        totalPicks: totalPicks(order.length, league.rosterSize),
        currentPickNo: 1,
        pausedRemainingMs: null,
        pauseReason: null,
      },
    });
    await tx.$executeRaw`
      update public.drafts
         set started_at = now(), order_drawn_at = coalesce(order_drawn_at, now())
       where id = ${draft.id}::uuid`;
    const firstMs = turnMs(updatedLeague, order[0]!);
    await setDeadline(tx, draft.id, firstMs);
    const startCtx = { league: updatedLeague, draft, teams: order };
    await this.emit(tx, startCtx, 'draft_started', { order: orderDto(order) });
    // Quem está na vez já recebe "sua vez"; o comissário foi quem começou.
    const first = isAutoTeam(order[0]!) ? null : order[0]!.ownerId;
    await notify(
      tx,
      order
        .map((t) => t.ownerId)
        .filter((id) => id !== first && id !== league.commissionerId),
      draftStartedNote({ leagueId: league.id, leagueName: league.name }),
      { pushUntil: new Date(Date.now() + 60 * 60 * 1000) },
    );
    await this.notifyTurn(tx, startCtx, order[0]!, 1, firstMs);
  }

  private async pauseLocked(
    tx: Tx,
    ctx: Ctx,
    reason: 'commissioner' | 'no_players',
  ): Promise<void> {
    await tx.$executeRaw`
      update public.drafts
         set status = 'paused',
             paused_remaining_ms = greatest(0, floor(extract(epoch from
                 (pick_deadline - greatest(clock_starts_at, clock_timestamp())))
                 * 1000))::int,
             pick_deadline = null,
             clock_starts_at = null,
             pause_reason = ${reason}
       where id = ${ctx.draft.id}::uuid`;
    const draft = await tx.draft.findUniqueOrThrow({
      where: { id: ctx.draft.id },
    });
    await this.emit(tx, { ...ctx, draft }, 'draft_paused', {
      reason,
      remainingMs: draft.pausedRemainingMs,
    });
  }

  /**
   * Retoma a vez atual: depois de pausa do comissário, com o tempo que
   * sobrava; depois da pausa entre rodadas, com o tempo inteiro.
   */
  private async resumeLocked(
    tx: Tx,
    ctx: Ctx,
    by: 'commissioner' | 'all_ready',
  ): Promise<void> {
    const team = teamOnClock(ctx, ctx.draft.currentPickNo);
    const roundBreak = ctx.draft.pauseReason === 'round_break';
    const ms = isAutoTeam(team)
      ? AUTO_TEAM_PICK_MS
      : roundBreak
        ? turnMs(ctx.league, team)
        : Math.max(ctx.draft.pausedRemainingMs ?? 0, MIN_RESUME_MS);
    await tx.draft.update({
      where: { id: ctx.draft.id },
      data: { status: 'live', pausedRemainingMs: null, pauseReason: null },
    });
    if (roundBreak) {
      // O "pronto" vale para uma pausa só.
      await tx.team.updateMany({
        where: { leagueId: ctx.league.id },
        data: { draftReadyAt: null },
      });
    }
    await setDeadline(tx, ctx.draft.id, ms);
    await this.emit(tx, ctx, 'draft_resumed', {
      by,
      round: draftRound(ctx.draft.currentPickNo, ctx.teams.length),
    });
    await this.notifyTurn(tx, ctx, team, ctx.draft.currentPickNo, ms);
  }

  /** Escolha automática da vez atual (tempo esgotado ou time automático). */
  private async autoPickLocked(
    tx: Tx,
    leagueId: string,
    timedOut: boolean,
  ): Promise<void> {
    const draft = (await tx.draft.findUnique({ where: { leagueId } }))!;
    const league = (await tx.league.findUnique({ where: { id: leagueId } }))!;
    const ctx: Ctx = { league, draft, teams: await orderedTeams(tx, leagueId) };
    const team = teamOnClock(ctx, draft.currentPickNo);

    const mine = await teamPositions(tx, draft.id, team.id);
    const allowed = allowedPositions(
      countPositions(mine),
      mine.length,
      league.rosterSize,
    );
    const playerId =
      (await queuePick(tx, draft.id, team.id, allowed)) ??
      (await bestAvailable(tx, draft.id, league.seasonId, allowed));
    if (!playerId) {
      this.logger.error(
        `Draft ${draft.id}: nenhum jogador disponível para ${team.id}`,
      );
      await this.pauseLocked(tx, ctx, 'no_players');
      return;
    }

    if (timedOut && !isAutoTeam(team)) {
      // Depois de 2 automáticas seguidas, o time fica em modo automático
      // até o dono voltar.
      const previous = await tx.draftPick.findMany({
        where: { draftId: draft.id, teamId: team.id },
        orderBy: { pickNo: 'desc' },
        take: AUTO_PICKS_TO_AUTODRAFT - 1,
        select: { madeBy: true },
      });
      if (
        previous.length === AUTO_PICKS_TO_AUTODRAFT - 1 &&
        previous.every((p) => p.madeBy === 'auto')
      ) {
        await tx.team.update({
          where: { id: team.id },
          data: { autoDraft: true },
        });
        team.autoDraft = true;
        await this.emit(tx, ctx, 'auto_draft_changed', {
          teamId: team.id,
          autoDraft: true,
        });
      }
    }
    await this.makePick(tx, ctx, team, playerId, 'auto');
  }

  /** Grava a escolha, tira o jogador das filas e passa a vez (ou encerra). */
  private async makePick(
    tx: Tx,
    ctx: Ctx,
    team: Team,
    playerId: string,
    madeBy: 'user' | 'auto',
  ): Promise<string> {
    const { draft } = ctx;
    const pickNo = draft.currentPickNo;
    let pick;
    try {
      pick = await tx.draftPick.create({
        data: {
          draftId: draft.id,
          leagueId: ctx.league.id,
          pickNo,
          round: draftRound(pickNo, ctx.teams.length),
          teamId: team.id,
          playerId,
          madeBy,
        },
        include: { player: { include: { club: true } } },
      });
    } catch (err) {
      // Com o draft travado não deveria acontecer; se acontecer, 409.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw conflict('PLAYER_TAKEN', 'Jogador já foi escolhido');
      }
      throw err;
    }
    await tx.draftQueueItem.deleteMany({
      where: { leagueId: ctx.league.id, playerId },
    });

    const pickPayload = {
      pickNo,
      round: pick.round,
      teamId: team.id,
      playerId,
      playerName: pick.player.name,
      position: pick.player.position,
      clubShortName: pick.player.club?.shortName ?? null,
      clubBadgeUrl: pick.player.club?.badgeUrl ?? null,
      madeBy,
    };
    if (pickNo >= draft.totalPicks) {
      await this.emit(tx, ctx, 'pick_made', { pick: pickPayload, last: true });
      await this.finishLocked(tx, ctx);
    } else {
      const next = teamOnClock(ctx, pickNo + 1);
      const nextMs = turnMs(ctx.league, next);
      const nextRound = draftRound(pickNo + 1, ctx.teams.length);
      if (
        ctx.league.draftRoundBreak &&
        nextRound !== pick.round &&
        // Só com alguém para retomar: no draft simulado, segue direto.
        !isSimulated(ctx.teams)
      ) {
        // Fim da rodada: pausa até o comissário (ou todos prontos) começar
        // a próxima. A vez seguinte ganha o tempo inteiro.
        await tx.$executeRaw`
          update public.drafts
             set current_pick_no = ${pickNo + 1}, status = 'paused',
                 pick_deadline = null, clock_starts_at = null,
                 paused_remaining_ms = ${nextMs}, pause_reason = 'round_break'
           where id = ${draft.id}::uuid`;
        await tx.team.updateMany({
          where: { leagueId: ctx.league.id },
          data: { draftReadyAt: null },
        });
        await this.emit(tx, ctx, 'pick_made', { pick: pickPayload });
        await this.emit(tx, ctx, 'draft_paused', {
          reason: 'round_break',
          remainingMs: nextMs,
          finishedRound: pick.round,
          nextRound,
        });
        return pick.id;
      }
      await tx.draft.update({
        where: { id: draft.id },
        data: { currentPickNo: pickNo + 1 },
      });
      await setDeadline(
        tx,
        draft.id,
        nextMs,
        isSimulated(ctx.teams) ? 0 : PICK_ANNOUNCE_MS,
      );
      await this.emit(tx, ctx, 'pick_made', { pick: pickPayload });
      // Na virada da cobra o mesmo time escolhe de novo: quem acabou de
      // escolher já está na sala e não precisa de aviso.
      if (!(madeBy === 'user' && next.id === team.id)) {
        await this.notifyTurn(tx, ctx, next, pickNo + 1, nextMs);
      }
    }
    return pick.id;
  }

  /**
   * Fim do draft: elencos (roster_slots), histórico, escalação inicial,
   * confrontos da fase de liga, e a liga passa para a temporada regular.
   */
  private async finishLocked(tx: Tx, ctx: Ctx): Promise<void> {
    const { draft, league } = ctx;
    await tx.$executeRaw`
      update public.drafts
         set status = 'done', finished_at = now(), pick_deadline = null,
             clock_starts_at = null, pause_reason = null,
             current_pick_no = total_picks + 1
       where id = ${draft.id}::uuid`;
    await tx.league.update({
      where: { id: league.id },
      data: { status: 'regular' },
    });

    const picks = await tx.draftPick.findMany({
      where: { draftId: draft.id },
      include: { player: { select: { position: true } } },
      orderBy: { pickNo: 'asc' },
    });
    await tx.rosterSlot.createMany({
      data: picks.map((p) => ({
        leagueId: league.id,
        teamId: p.teamId,
        playerId: p.playerId,
        slotNo: p.round,
        acquiredVia: 'draft' as const,
      })),
    });
    const owners = new Map(ctx.teams.map((t) => [t.id, t.ownerId]));
    await tx.rosterTransaction.createMany({
      data: picks.map((p) => ({
        leagueId: league.id,
        teamId: p.teamId,
        playerId: p.playerId,
        type: 'draft' as const,
        createdBy: p.madeBy === 'user' ? (owners.get(p.teamId) ?? null) : null,
      })),
    });
    for (const team of ctx.teams) {
      const lineup = initialLineup(
        picks
          .filter((p) => p.teamId === team.id)
          .map((p) => ({
            playerId: p.playerId,
            position: p.player.position,
            pickNo: p.pickNo,
          })),
        formationFromEnum(team.formation),
      );
      if (!lineup) {
        // A regra de formação em cada escolha impede isto; só registra.
        this.logger.error(
          `Time ${team.id} terminou o draft sem formação válida`,
        );
        continue;
      }
      await tx.team.update({
        where: { id: team.id },
        data: {
          formation: formationToEnum(lineup.formation) as Team['formation'],
        },
      });
      await tx.lineupSlot.createMany({
        data: [
          ...lineup.starters.map((playerId) => ({
            leagueId: league.id,
            teamId: team.id,
            playerId,
            role: 'starter' as const,
          })),
          ...lineup.bench.map((playerId) => ({
            leagueId: league.id,
            teamId: team.id,
            playerId,
            role: 'bench' as const,
          })),
        ],
      });
    }
    // Fase de liga: confrontos de todas as rodadas e classificação zerada.
    await createLeagueSchedule(
      tx,
      league,
      ctx.teams.map((t) => t.id),
    );
    await this.emit(tx, ctx, 'draft_finished', {});
  }

  /**
   * Push "sua vez" para o dono do time na vez. Time automático ou sem dono
   * não recebe (a escolha sai sozinha). Expira junto com o prazo da vez.
   */
  private async notifyTurn(
    tx: Tx,
    ctx: Ctx,
    team: Team,
    pickNo: number,
    ms: number,
  ): Promise<void> {
    if (isAutoTeam(team)) return;
    await notify(
      tx,
      [team.ownerId],
      draftTurnPush({
        leagueId: ctx.league.id,
        leagueName: ctx.league.name,
        pickNo,
        totalPicks: ctx.draft.totalPicks,
        pickSeconds: Math.round(ms / 1000),
      }),
      { pushUntil: new Date(Date.now() + ms) },
    );
  }

  /**
   * Sobe a versão do draft e publica o evento com o estado atual, para o
   * app descartar evento velho e refazer o GET quando vir um buraco.
   */
  private async emit(
    tx: Tx,
    ctx: Ctx,
    event: DraftEvent,
    extra: Record<string, unknown>,
  ): Promise<void> {
    const [row] = await tx.$queryRaw<
      {
        version: number;
        status: string;
        current_pick_no: number;
        pick_deadline: Date | null;
        clock_starts_at: Date | null;
        total_picks: number;
        server_now: Date;
      }[]
    >`update public.drafts set version = version + 1
       where id = ${ctx.draft.id}::uuid
       returning version, status::text, current_pick_no, pick_deadline,
                 clock_starts_at, total_picks, clock_timestamp() as server_now`;
    const current =
      row && ctx.teams.length > 0 && row.current_pick_no <= row.total_picks
        ? currentPick(
            ctx,
            row.current_pick_no,
            row.pick_deadline,
            row.clock_starts_at,
          )
        : null;
    await this.events.send(tx, ctx.league.id, event, {
      leagueId: ctx.league.id,
      version: row?.version,
      status: row?.status,
      serverNow: row?.server_now.toISOString(),
      currentPick:
        row?.status === 'live' || row?.status === 'paused' ? current : null,
      ...extra,
    });
  }

  // -------------------------------------------------------------------------
  // Permissões
  // -------------------------------------------------------------------------

  private async lockLeagueForCommissioner(
    tx: Tx,
    user: AuthUser,
    leagueId: string,
  ): Promise<League> {
    await tx.$queryRaw`select id from public.leagues where id = ${leagueId}::uuid for update`;
    const league = await tx.league.findUnique({ where: { id: leagueId } });
    if (!league) throw ApiError.notFound('Liga não encontrada');
    if (league.commissionerId !== user.id) {
      if (await isMember(tx, leagueId, user.id)) {
        throw ApiError.forbidden('Só o comissário pode fazer isso');
      }
      throw ApiError.notFound('Liga não encontrada');
    }
    return league;
  }

  private async lockForCommissioner(
    tx: Tx,
    user: AuthUser,
    leagueId: string,
  ): Promise<Ctx> {
    const draft = await lockDraft(tx, leagueId);
    const league = await tx.league.findUnique({ where: { id: leagueId } });
    if (!league) throw ApiError.notFound('Liga não encontrada');
    if (league.commissionerId !== user.id) {
      if (await isMember(tx, leagueId, user.id)) {
        throw ApiError.forbidden('Só o comissário pode fazer isso');
      }
      throw ApiError.notFound('Liga não encontrada');
    }
    if (!draft || draft.status === 'scheduled') {
      throw conflict('DRAFT_NOT_LIVE', 'O draft ainda não começou');
    }
    if (draft.status === 'done') {
      throw conflict('DRAFT_FINISHED', 'O draft já terminou');
    }
    return { league, draft, teams: await orderedTeams(tx, leagueId) };
  }

  /** Time do usuário; 403 para colega de liga, 404 para quem é de fora. */
  private async ownTeam(db: Tx, user: AuthUser, teamId: string): Promise<Team> {
    const team = await db.team.findUnique({ where: { id: teamId } });
    if (!team || !(await isMember(db, team.leagueId, user.id))) {
      throw ApiError.notFound('Time não encontrado');
    }
    if (team.ownerId !== user.id) {
      throw ApiError.forbidden('Só o dono do time');
    }
    return team;
  }
}

// ---------------------------------------------------------------------------

/**
 * Avisa os donos de time (menos o comissário, que marcou) que o draft foi
 * marcado, remarcado ou desmarcado, cada um no próprio fuso.
 */
async function notifyScheduled(
  tx: Tx,
  league: League,
  scheduledAt: Date | null,
  previous: Date | null,
): Promise<void> {
  const owners = await tx.team.findMany({
    where: { leagueId: league.id, ownerId: { not: league.commissionerId } },
    select: { owner: { select: { id: true, timezone: true } } },
  });
  // Push até a hora marcada (ou por um dia, quando desmarca).
  const pushUntil = scheduledAt ?? new Date(Date.now() + 24 * 60 * 60 * 1000);
  for (const { owner } of owners) {
    if (!owner) continue;
    await notify(
      tx,
      [owner.id],
      draftScheduledNote({
        leagueId: league.id,
        leagueName: league.name,
        scheduledAt,
        previous,
        timeZone: owner.timezone,
      }),
      { pushUntil },
    );
  }
}

async function lockDraft(tx: Tx, leagueId: string): Promise<Draft | null> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    select id from public.drafts where league_id = ${leagueId}::uuid for update`;
  if (rows.length === 0) return null;
  return tx.draft.findUnique({ where: { leagueId } });
}

async function dbNow(tx: Tx): Promise<Date> {
  const [row] = await tx.$queryRaw<
    { now: Date }[]
  >`select clock_timestamp() as now`;
  return row!.now;
}

async function isMember(db: Tx, leagueId: string, userId: string) {
  const count = await db.league.count({
    where: {
      id: leagueId,
      OR: [
        { commissionerId: userId },
        { teams: { some: { ownerId: userId } } },
      ],
    },
  });
  return count > 0;
}

/** Times com slot sorteado, na ordem do slot. */
function orderedTeams(db: Tx, leagueId: string): Promise<Team[]> {
  return db.team.findMany({
    where: { leagueId, draftSlot: { not: null } },
    orderBy: { draftSlot: 'asc' },
  });
}

function teamOnClock(ctx: Ctx, pickNo: number): Team {
  return ctx.teams[slotForPick(pickNo, ctx.teams.length) - 1]!;
}

function currentPick(
  ctx: Ctx,
  pickNo: number,
  deadline: Date | null,
  clockStartsAt: Date | null,
): CurrentPickDto {
  return {
    pickNo,
    round: draftRound(pickNo, ctx.teams.length),
    teamId: teamOnClock(ctx, pickNo).id,
    deadline: deadline?.toISOString() ?? null,
    clockStartsAt: deadline ? (clockStartsAt?.toISOString() ?? null) : null,
  };
}

function turnMs(league: League, team: Team): number {
  return isAutoTeam(team) ? AUTO_TEAM_PICK_MS : league.pickSeconds * 1000;
}

/**
 * Prazo a partir do relógio do banco, nunca do Node. O cronômetro começa
 * depois de announceMs (anúncio da escolha anterior).
 */
async function setDeadline(
  tx: Tx,
  draftId: string,
  ms: number,
  announceMs = 0,
): Promise<void> {
  await tx.$executeRaw`
    update public.drafts
       set clock_starts_at = clock_timestamp() + ${announceMs} * interval '1 millisecond',
           pick_deadline = clock_timestamp() + ${announceMs + ms} * interval '1 millisecond'
     where id = ${draftId}::uuid`;
}

async function teamPositions(
  tx: Tx,
  draftId: string,
  teamId: string,
): Promise<Position[]> {
  const picks = await tx.draftPick.findMany({
    where: { draftId, teamId },
    select: { player: { select: { position: true } } },
  });
  return picks.map((p) => p.player.position);
}

/** Primeiro da fila do time que ainda está livre e cabe numa formação. */
async function queuePick(
  tx: Tx,
  draftId: string,
  teamId: string,
  allowed: Position[],
): Promise<string | null> {
  if (allowed.length === 0) return null;
  const rows = await tx.$queryRaw<{ player_id: string }[]>`
    select q.player_id from public.draft_queue q
      join public.players p on p.id = q.player_id
     where q.team_id = ${teamId}::uuid
       and p.position = any(${allowed}::player_position[])
       and p.status <> 'left' and p.club_id is not null
       and not exists (select 1 from public.draft_picks dp
                        where dp.draft_id = ${draftId}::uuid and dp.player_id = q.player_id)
     order by q.rank
     limit 1`;
  return rows[0]?.player_id ?? null;
}

/**
 * Sem fila: quem mais pontuou na temporada anterior e cabe numa formação.
 * Lesionado ou suspenso só entra se não houver outro. Empate: mais jogos na
 * temporada, depois nome.
 */
async function bestAvailable(
  tx: Tx,
  draftId: string,
  seasonId: string,
  allowed: Position[],
): Promise<string | null> {
  if (allowed.length === 0) return null;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    select p.id from public.players p
     where p.season_id = ${seasonId}::uuid
       and p.position = any(${allowed}::player_position[])
       and p.status <> 'left' and p.club_id is not null
       and not exists (select 1 from public.draft_picks dp
                        where dp.draft_id = ${draftId}::uuid and dp.player_id = p.id)
     order by (p.status in ('injured', 'suspended')), p.prev_season_points desc,
              p.games_played desc, p.name, p.id
     limit 1`;
  return rows[0]?.id ?? null;
}

/** Por que o draft não pode começar agora (null = pode). */
async function startProblem(tx: Tx, league: League): Promise<ApiError | null> {
  if (league.status !== 'setup') {
    return conflict('DRAFT_ALREADY_STARTED', 'O draft já começou');
  }
  const teams = await tx.team.count({ where: { leagueId: league.id } });
  if (teams < MIN_TEAMS) {
    return conflict(
      'NOT_ENOUGH_TEAMS',
      `O draft precisa de pelo menos ${MIN_TEAMS} times`,
    );
  }
  if (league.playoffFormat === 'quarters' && teams < 8) {
    return conflict(
      'PLAYOFF_FORMAT_NEEDS_8',
      'Quartas de final só com 8 times ou mais',
    );
  }
  const [open] = await tx.$queryRaw<{ number: number | null }[]>`
    select min(number)::int as number from public.rounds
     where season_id = ${league.seasonId}::uuid and status = 'scheduled'
       and (locks_at is null or locks_at > now())`;
  const fits = startRoundIfDraftNow(
    league.startRound,
    open?.number ?? null,
    teams,
    league.playoffFormat,
  );
  if (fits === null) {
    return conflict(
      'ROUNDS_DONT_FIT',
      'A liga não cabe mais nas rodadas que restam do Brasileirão: diminua o número de times ou use semifinal direto',
    );
  }
  const draft = await tx.draft.findUnique({ where: { leagueId: league.id } });
  if (!draft?.orderDrawnAt) {
    return conflict(
      'ORDER_NOT_DRAWN',
      'Sorteie a ordem do draft antes de começar',
    );
  }
  return null;
}

function assertCanStart(league: League): void {
  if (league.status !== 'setup') {
    throw conflict('DRAFT_ALREADY_STARTED', 'O draft já começou');
  }
}

function assertDraftNotOver(league: League & { draft: Draft | null }): void {
  if (league.status !== 'setup' && league.status !== 'drafting') {
    throw conflict('DRAFT_FINISHED', 'O draft já terminou');
  }
}

async function pickDto(db: Tx, pickId: string): Promise<DraftPickDto> {
  const p = await db.draftPick.findUniqueOrThrow({
    where: { id: pickId },
    include: { player: { include: { club: true } } },
  });
  return toPickDto(p);
}

function toPickDto(p: {
  pickNo: number;
  round: number;
  teamId: string;
  playerId: string;
  madeBy: 'user' | 'auto';
  pickedAt: Date;
  player: {
    name: string;
    position: string;
    club: { shortName: string; badgeUrl: string | null } | null;
  };
}): DraftPickDto {
  return {
    pickNo: p.pickNo,
    round: p.round,
    teamId: p.teamId,
    playerId: p.playerId,
    playerName: p.player.name,
    position: p.player.position,
    clubShortName: p.player.club?.shortName ?? null,
    clubBadgeUrl: p.player.club?.badgeUrl ?? null,
    madeBy: p.madeBy,
    pickedAt: p.pickedAt.toISOString(),
  };
}

async function readQueue(db: Tx, team: Team): Promise<DraftQueueDto> {
  const items = await db.draftQueueItem.findMany({
    where: { teamId: team.id },
    include: { player: { include: { club: true } } },
    orderBy: { rank: 'asc' },
  });
  const fresh = await db.team.findUniqueOrThrow({ where: { id: team.id } });
  return {
    teamId: team.id,
    autoDraft: fresh.autoDraft,
    items: items.map((i) => ({
      rank: i.rank,
      playerId: i.playerId,
      name: i.player.name,
      position: i.player.position,
      clubShortName: i.player.club?.shortName ?? null,
      clubBadgeUrl: i.player.club?.badgeUrl ?? null,
    })),
  };
}

function orderDto(teams: Team[]): DraftStateDto['order'] {
  return teams.map((t) => ({
    slot: t.draftSlot!,
    teamId: t.id,
    teamName: t.name,
    ownerId: t.ownerId,
    autoDraft: isAutoTeam(t),
  }));
}

async function readState(db: Tx, league: League): Promise<DraftStateDto> {
  // Em sequência: dentro de uma transação a conexão é uma só.
  const draft = await db.draft.findUnique({ where: { leagueId: league.id } });
  const teams = await orderedTeams(db, league.id);
  const lobby = await db.team.findMany({
    where: { leagueId: league.id },
    include: { owner: { select: { displayName: true } } },
    orderBy: [
      { draftSlot: { sort: 'asc', nulls: 'last' } },
      { createdAt: 'asc' },
    ],
  });
  const [now] = await db.$queryRaw<
    { now: Date }[]
  >`select clock_timestamp() as now`;
  const picks = draft
    ? await db.draftPick.findMany({
        where: { draftId: draft.id },
        include: { player: { include: { club: true } } },
        orderBy: { pickNo: 'asc' },
      })
    : [];
  // A linha de drafts pode existir sem horário (sorteio, "pronto" ou data
  // desmarcada): para o app, isso ainda é "não marcado".
  const status =
    !draft || (draft.status === 'scheduled' && !draft.scheduledAt)
      ? 'not_scheduled'
      : draft.status;
  const started = draft && draft.status !== 'scheduled';
  const ctx = draft ? { league, draft, teams } : null;
  return {
    leagueId: league.id,
    status,
    scheduledAt: draft?.scheduledAt?.toISOString() ?? null,
    waitingForCommissioner:
      status === 'scheduled' &&
      draft?.scheduledAt != null &&
      draft.scheduledAt <= now!.now,
    startedAt: draft?.startedAt?.toISOString() ?? null,
    finishedAt: draft?.finishedAt?.toISOString() ?? null,
    pickSeconds: league.pickSeconds,
    rosterSize: league.rosterSize,
    totalPicks: started ? draft.totalPicks : 0,
    currentPick:
      ctx && (status === 'live' || status === 'paused') && teams.length > 0
        ? currentPick(
            ctx,
            ctx.draft.currentPickNo,
            ctx.draft.pickDeadline,
            ctx.draft.clockStartsAt,
          )
        : null,
    pausedRemainingMs: draft?.pausedRemainingMs ?? null,
    pauseReason:
      status === 'paused'
        ? ((draft?.pauseReason as DraftStateDto['pauseReason']) ?? null)
        : null,
    roundBreak: league.draftRoundBreak,
    simulated:
      status === 'live' || status === 'paused'
        ? isSimulated(teams)
        : league.status === 'setup' && isSimulated(lobby),
    serverNow: now!.now.toISOString(),
    orderDrawnAt: draft?.orderDrawnAt?.toISOString() ?? null,
    order: started || draft?.orderDrawnAt ? orderDto(teams) : [],
    teams: lobby.map((t) => ({
      teamId: t.id,
      teamName: t.name,
      ownerId: t.ownerId,
      ownerName: t.owner?.displayName ?? null,
      draftSlot: t.draftSlot,
      isCommissioner: t.ownerId !== null && t.ownerId === league.commissionerId,
      ready: t.draftReadyAt !== null,
      readyAt: t.draftReadyAt?.toISOString() ?? null,
      autoDraft: isAutoTeam(t),
    })),
    picks: picks.map(toPickDto),
  };
}
