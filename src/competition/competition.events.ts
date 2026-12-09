import type { Tx } from '../database/prisma.service.js';

export type CompetitionEvent =
  | 'round_locked'
  | 'round_closed'
  | 'scores_updated'
  | 'playoffs_updated'
  | 'league_finished';

export const leagueTopic = (leagueId: string) => `league:${leagueId}`;
export const liveTopic = (leagueId: string) => `live:${leagueId}`;

/**
 * Publica no Realtime dentro da transação que mudou a rodada, como o
 * draft: a mensagem só sai se a transação confirmar. Placar ao vivo vai no
 * canal live:{liga}; trava, fechamento e mata-mata, no league:{liga}. Os dois são
 * autorizados por can_read_topic (membros da liga).
 */
export async function sendCompetitionEvent(
  tx: Tx,
  leagueId: string,
  event: CompetitionEvent,
  payload: Record<string, unknown>,
): Promise<void> {
  const topic =
    event === 'scores_updated' ? liveTopic(leagueId) : leagueTopic(leagueId);
  await tx.$executeRaw`
    select realtime.send(${JSON.stringify({ leagueId, ...payload })}::jsonb,
                         ${event}::text, ${topic}::text, true)`;
}
