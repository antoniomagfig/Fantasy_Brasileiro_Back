import { Module } from '@nestjs/common';
import { ExpoPushClient, PUSH_SENDER } from './expo-push.client.js';
import { PushDispatcher } from './push.dispatcher.js';

/**
 * Notificações push pela Expo. Os módulos de draft e elenco só gravam na
 * fila (enqueuePush, dentro da transação do evento); o PushDispatcher envia.
 */
@Module({
  providers: [
    { provide: PUSH_SENDER, useClass: ExpoPushClient },
    PushDispatcher,
  ],
  exports: [PushDispatcher],
})
export class NotificationsModule {}
