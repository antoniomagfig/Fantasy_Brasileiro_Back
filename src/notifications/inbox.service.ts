import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth-user.js';
import { ApiError } from '../common/api-error.js';
import { PrismaService } from '../database/prisma.service.js';
import type {
  ListNotificationsQuery,
  NotificationDto,
  NotificationPageDto,
  UnreadCountDto,
} from './inbox.dto.js';
import type { NotificationKind } from './push-messages.js';

interface Row {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  url: string | null;
  league_id: string | null;
  league_name: string | null;
  read_at: Date | null;
  created_at: Date;
}

/** Central de notificações: cada usuário vê só as próprias. */
@Injectable()
export class InboxService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    user: AuthUser,
    query: ListNotificationsQuery,
  ): Promise<NotificationPageDto> {
    const db = this.prisma.db;
    // Página por (created_at, id), da mais nova para a mais antiga.
    const rows = await db.$queryRaw<Row[]>`
      select n.id, n.kind::text as kind, n.title, n.body, n.url, n.league_id,
             l.name as league_name, n.read_at, n.created_at
        from public.notifications n
        left join public.leagues l on l.id = n.league_id
       where n.user_id = ${user.id}::uuid
         and (${query.before ?? null}::uuid is null
              or (n.created_at, n.id) < (
                   select c.created_at, c.id from public.notifications c
                    where c.id = ${query.before ?? null}::uuid
                      and c.user_id = ${user.id}::uuid))
       order by n.created_at desc, n.id desc
       limit ${query.limit + 1}`;
    const page = rows.slice(0, query.limit);
    return {
      items: page.map(toDto),
      nextBefore: rows.length > query.limit ? page.at(-1)!.id : null,
      unread: (await this.unread(user)).unread,
    };
  }

  async unread(user: AuthUser): Promise<UnreadCountDto> {
    const unread = await this.prisma.db.notification.count({
      where: { userId: user.id, readAt: null },
    });
    return { unread };
  }

  async markRead(user: AuthUser, id: string): Promise<void> {
    const found = await this.prisma.db.notification.findFirst({
      where: { id, userId: user.id },
      select: { readAt: true },
    });
    if (!found) throw ApiError.notFound('Notificação não encontrada');
    if (found.readAt) return;
    await this.prisma.db.notification.update({
      where: { id },
      data: { readAt: new Date() },
    });
  }

  async markAllRead(user: AuthUser): Promise<UnreadCountDto> {
    await this.prisma.db.notification.updateMany({
      where: { userId: user.id, readAt: null },
      data: { readAt: new Date() },
    });
    return { unread: 0 };
  }
}

function toDto(r: Row): NotificationDto {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    body: r.body,
    url: r.url,
    leagueId: r.league_id,
    leagueName: r.league_name,
    readAt: r.read_at?.toISOString() ?? null,
    createdAt: r.created_at.toISOString(),
  };
}
