import { Logger } from '@nestjs/common';
import type { Tx } from '../database/prisma.service.js';
import type { PushContent } from './push-messages.js';

const logger = new Logger('PushOutbox');

/**
 * Enfileira uma notificação para cada usuário que tem token, dentro da
 * transação do evento: só sai se ela confirmar. Usuário sem token não gera
 * linha. O envio de verdade é do PushDispatcher, fora da transação.
 *
 * Nunca derruba o fluxo principal: roda num savepoint e, se a gravação
 * falhar (por exemplo, migração ainda não aplicada), desfaz só ela e segue.
 */
export async function enqueuePush(
  tx: Tx,
  userIds: readonly (string | null | undefined)[],
  content: PushContent,
  expiresAt: Date,
): Promise<void> {
  const ids = [...new Set(userIds.filter((id): id is string => !!id))];
  if (ids.length === 0) return;
  await tx.$executeRawUnsafe('savepoint push_outbox');
  try {
    await tx.$executeRaw`
      insert into public.push_outbox (user_id, kind, title, body, data, expires_at)
      select p.id, ${content.kind}::public.push_kind, ${content.title},
             ${content.body}, ${JSON.stringify(content.data)}::jsonb,
             ${expiresAt}::timestamptz
        from public.profiles p
       where p.id = any(${ids}::uuid[])
         and exists (select 1 from public.push_tokens t where t.user_id = p.id)`;
    await tx.$executeRawUnsafe('release savepoint push_outbox');
  } catch (err) {
    await tx.$executeRawUnsafe('rollback to savepoint push_outbox');
    logger.warn(
      `Push ${content.kind} não enfileirado: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}
