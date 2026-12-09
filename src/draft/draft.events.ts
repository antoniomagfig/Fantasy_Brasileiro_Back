import { Injectable } from '@nestjs/common';
import type { Tx } from '../database/prisma.service.js';

export const DRAFT_EVENTS = [
  'draft_order_drawn',
  'draft_scheduled',
  'draft_ready_changed',
  'draft_started',
  'pick_made',
  'auto_draft_changed',
  'draft_paused',
  'draft_resumed',
  'draft_finished',
] as const;
export type DraftEvent = (typeof DRAFT_EVENTS)[number];

export const draftTopic = (leagueId: string) => `draft:${leagueId}`;

/**
 * Publica no canal privado draft:{league_id} do Supabase Realtime.
 *
 * Usa realtime.send dentro da transação que mudou o draft: a mensagem só
 * sai se a transação confirmar, e sai na ordem em que as transações (que
 * travam a linha do draft) confirmaram. O app só escuta; quem pode ouvir é
 * decidido pela política de realtime.messages (can_read_topic).
 */
@Injectable()
export class DraftEvents {
  async send(
    tx: Tx,
    leagueId: string,
    event: DraftEvent,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await tx.$executeRaw`
      select realtime.send(${JSON.stringify(payload)}::jsonb, ${event}::text,
                           ${draftTopic(leagueId)}::text, true)`;
  }
}
