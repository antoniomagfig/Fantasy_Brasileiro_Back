import { Module } from '@nestjs/common';
import { ExpoPushClient, PUSH_SENDER } from './expo-push.client.js';
import { InboxController } from './inbox.controller.js';
import { InboxService } from './inbox.service.js';
import { PushDispatcher } from './push.dispatcher.js';

/**
 * Notificações: central do app (rotas em v1/notifications) e push pela
 * Expo. Os módulos de draft, ligas e elenco só gravam (notify, dentro da
 * transação do evento); o PushDispatcher envia o push.
 */
@Module({
  controllers: [InboxController],
  providers: [
    InboxService,
    { provide: PUSH_SENDER, useClass: ExpoPushClient },
    PushDispatcher,
  ],
  exports: [PushDispatcher],
})
export class NotificationsModule {}
