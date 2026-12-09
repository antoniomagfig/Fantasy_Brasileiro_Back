import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiError } from '../common/api-error.js';
import type { Env } from '../config/env.js';
import { PrismaService, type Tx } from '../database/prisma.service.js';
import type {
  ReplayAdvanceResultDto,
  ReplayResetResultDto,
} from './competition.dto.js';
import { RoundsService } from './rounds.service.js';

/**
 * Modo replay (SEASON_REPLAY=true, nunca em produção): testa o ciclo
 * inteiro (criar liga, draft, escalação, pontuação, mata-mata) com uma
 * temporada que já passou.
 *
 * - reset: as rodadas a partir de `from` voltam a scheduled, sem locks_at
 *   (aberta até alguém avançar). A sincronização não recoloca locks_at
 *   enquanto o modo estiver ligado.
 * - advance: joga a próxima rodada com os scouts já importados: trava
 *   (escalação congelada, confrontos ao vivo) e, se todos os jogos não
 *   adiados terminaram, fecha (substituições, classificação, mata-mata).
 *   Se uma rodada já está travada, só tenta fechá-la. A free agency abre
 *   já no fechamento (fora do replay, abre no horário fixo seguinte).
 *
 * As rodadas são da temporada, não da liga: o replay vale para todas as
 * ligas do banco. Use num banco de desenvolvimento.
 */
@Injectable()
export class ReplayService {
  private readonly logger = new Logger(ReplayService.name);

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly prisma: PrismaService,
    private readonly rounds: RoundsService,
  ) {}

  get enabled(): boolean {
    return this.config.get('SEASON_REPLAY', { infer: true });
  }

  async reset(from: number): Promise<ReplayResetResultDto> {
    this.assertEnabled();
    return this.prisma.transaction(async (tx) => {
      const season = await this.currentSeason(tx);
      // Rodadas já jogadas por alguma liga não podem voltar: a escalação
      // congelada e os pontos dela ficariam pela metade.
      const played = await tx.$queryRaw<{ number: number }[]>`
        select distinct r.number from public.rounds r
          join public.matchups m on m.round_id = r.id
         where r.season_id = ${season.id}::uuid and r.number >= ${from}
           and m.status <> 'scheduled'
         order by r.number`;
      if (played.length > 0) {
        throw ApiError.conflict(
          'REPLAY_ROUNDS_PLAYED',
          `Rodadas já jogadas por alguma liga: ${played.map((r) => r.number).join(', ')}. Apague essas ligas ou reabra a partir da rodada ${played[played.length - 1]!.number + 1}`,
        );
      }
      const reopened = await tx.$executeRaw`
        update public.rounds
           set status = 'scheduled', locks_at = null, closed_at = null,
               fa_opens_at = null, settles_at = null, updated_at = now()
         where season_id = ${season.id}::uuid and number >= ${from}`;
      this.logger.warn(
        `Replay: rodadas ${from} a 38 da temporada ${season.year} reabertas`,
      );
      return { season: season.year, from, reopened };
    });
  }

  async advance(): Promise<ReplayAdvanceResultDto> {
    this.assertEnabled();
    const target = await this.prisma.transaction(async (tx) => {
      const season = await this.currentSeason(tx);
      // Uma rodada em andamento vem antes: só falta fechar.
      const [current] = await tx.$queryRaw<
        { id: string; number: number; status: string }[]
      >`
        select id, number, status::text as status from public.rounds
         where season_id = ${season.id}::uuid
           and status in ('scheduled', 'locked', 'live')
         order by (status = 'scheduled'), number
         limit 1
         for update`;
      if (!current) {
        throw ApiError.conflict(
          'NO_OPEN_ROUND',
          'Nenhuma rodada para jogar: reabra a temporada com /v1/internal/replay/reset',
        );
      }
      const locked = current.status === 'scheduled';
      if (locked) await this.rounds.lockRound(tx, current.id, current.number);
      const [counts] = await tx.$queryRaw<
        { matches: number; unfinished: number; scouts: number }[]
      >`
        select (select count(*)::int from public.matches
                 where round_id = ${current.id}::uuid) as matches,
               (select count(*)::int from public.matches
                 where round_id = ${current.id}::uuid
                   and status in ('scheduled', 'live')) as unfinished,
               (select count(*)::int from public.player_match_scouts s
                  join public.matches m on m.id = s.match_id
                 where m.round_id = ${current.id}::uuid) as scouts`;
      return { ...current, locked, ...counts! };
    }, 60_000);

    const processed = await this.rounds.processRoundById(target.id);
    if (processed.closed) {
      // No replay não há o dia seguinte: a free agency abre no fechamento.
      await this.prisma.db.$executeRaw`
        update public.rounds set fa_opens_at = closed_at
         where id = ${target.id}::uuid`;
    }
    const warnings: string[] = [];
    if (target.matches === 0) {
      warnings.push(
        'A rodada não tem jogos: rode POST /v1/internal/sync/catalog',
      );
    } else if (target.unfinished > 0) {
      warnings.push(
        `${target.unfinished} jogos ainda não terminaram no provedor: a rodada fica travada até terminarem`,
      );
    }
    if (target.scouts === 0) {
      warnings.push(
        `Sem scouts importados para a rodada ${target.number}: rode npm run sync:rounds -- --from ${target.number} --to ${target.number} (todo mundo fica com 0)`,
      );
    }
    this.logger.log(
      `Replay: rodada ${target.number} ${processed.closed ? 'jogada e fechada' : 'travada'}`,
    );
    return {
      round: target.number,
      locked: target.locked,
      closed: processed.closed,
      status: processed.status,
      leagues: processed.leagues,
      scoutRows: target.scouts,
      warnings,
    };
  }

  private assertEnabled(): void {
    if (!this.enabled) {
      throw new ApiError(
        HttpStatus.FORBIDDEN,
        'REPLAY_DISABLED',
        'Modo replay desligado: defina SEASON_REPLAY=true (só fora de produção)',
      );
    }
  }

  private async currentSeason(tx: Tx) {
    const season = await tx.season.findFirst({ where: { isCurrent: true } });
    if (!season) {
      throw ApiError.conflict(
        'SEASON_NOT_SYNCED',
        'Nenhuma temporada importada ainda: rode a sincronização do provedor',
      );
    }
    return season;
  }
}
