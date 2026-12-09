import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuthUser } from '../auth/auth-user.js';
import { CurrentUser } from '../auth/decorators.js';
import { ApiErrorDto } from '../common/api-error.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  type ListNotificationsQuery,
  listNotificationsSchema,
  NotificationPageDto,
  UnreadCountDto,
} from './inbox.dto.js';
import { InboxService } from './inbox.service.js';

const uuid = new ParseUUIDPipe({ version: '4' });

@ApiTags('notifications')
@ApiBearerAuth()
@ApiUnauthorizedResponse({
  type: ApiErrorDto,
  description: 'JWT ausente ou inválido',
})
@Controller('v1/notifications')
export class InboxController {
  constructor(private readonly inbox: InboxService) {}

  @Get()
  @ApiOperation({
    summary: 'Central de notificações do usuário',
    description:
      'Da mais nova para a mais antiga, de todas as ligas (e as gerais). Guardadas por 90 dias; as de uma liga somem quando ela é excluída. Sem Realtime: o app consulta o contador ao abrir e de tempos em tempos.',
  })
  @ApiQuery({ name: 'before', required: false, type: String })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 30 })
  @ApiOkResponse({ type: NotificationPageDto })
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodPipe(listNotificationsSchema)) query: ListNotificationsQuery,
  ): Promise<NotificationPageDto> {
    return this.inbox.list(user, query);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Quantas notificações não lidas (sino)' })
  @ApiOkResponse({ type: UnreadCountDto })
  unread(@CurrentUser() user: AuthUser): Promise<UnreadCountDto> {
    return this.inbox.unread(user);
  }

  @Post('read-all')
  @HttpCode(200)
  @ApiOperation({ summary: 'Marca todas como lidas' })
  @ApiOkResponse({ type: UnreadCountDto })
  readAll(@CurrentUser() user: AuthUser): Promise<UnreadCountDto> {
    return this.inbox.markAllRead(user);
  }

  @Post(':id/read')
  @HttpCode(204)
  @ApiOperation({ summary: 'Marca uma notificação como lida' })
  @ApiNoContentResponse()
  @ApiNotFoundResponse({ type: ApiErrorDto })
  read(
    @CurrentUser() user: AuthUser,
    @Param('id', uuid) id: string,
  ): Promise<void> {
    return this.inbox.markRead(user, id);
  }
}
