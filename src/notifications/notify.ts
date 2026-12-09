import { Logger } from '@nestjs/common';
import type { Tx } from '../database/prisma.service.js';
import type { NotificationContent } from './push-messages.js';

const logger = new Logger('Notify');

export interface NotifyOptions {
  /**
   * Também manda push até esse momento (para quem tem token). null = só a
   * central do app, sem push.
   */
  pushUntil: Date | null;
}

/**
 * Grava a notificação na central de cada usuário e, se pedido, na fila de
 * push (só para quem tem token), dentro da transação do evento: só aparece
 * se ela confirmar. O envio do push é do PushDispatcher, fora da transação.
 *
 * data.leagueId liga a notificação à liga (botão "Ver liga" no app); se a
 * liga não existe, a notificação fica sem liga.
 *
 * Nunca derruba o fluxo principal: roda num savepoint e, se a gravação
 * falhar (por exemplo, migração ainda não aplicada), desfaz só ela e segue.
 */
export async function notify(
  tx: Tx,
  userIds: readonly (string | null | undefined)[],
  content: NotificationContent,
  options: NotifyOptions,
): Promise<void> {
  const ids = [...new Set(userIds.filter((id): id is string => !!id))];
  if (ids.length === 0) return;
  const data = JSON.stringify(content.data);
  const leagueId = content.data.leagueId ?? null;
  await tx.$executeRawUnsafe('savepoint notify');
  try {
    await tx.$executeRaw`
      insert into public.notifications
             (user_id, league_id, kind, title, body, url, data)
      select p.id,
             (select l.id from public.leagues l
               where l.id = ${leagueId}::uuid),
             ${content.kind}::public.notification_kind, ${content.title},
             ${content.body}, ${content.data.url}, ${data}::jsonb
        from public.profiles p
       where p.id = any(${ids}::uuid[])`;
    if (options.pushUntil) {
      await tx.$executeRaw`
        insert into public.push_outbox (user_id, kind, title, body, data, expires_at)
        select p.id, ${content.kind}::public.notification_kind, ${content.title},
               ${content.body}, ${data}::jsonb,
               ${options.pushUntil}::timestamptz
          from public.profiles p
         where p.id = any(${ids}::uuid[])
           and exists (select 1 from public.push_tokens t where t.user_id = p.id)`;
    }
    await tx.$executeRawUnsafe('release savepoint notify');
  } catch (err) {
    await tx.$executeRawUnsafe('rollback to savepoint notify');
    logger.warn(
      `Notificação ${content.kind} não gravada: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
