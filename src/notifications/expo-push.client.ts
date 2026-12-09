import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
/** Limite da Expo por requisição. */
export const EXPO_BATCH = 100;
/** Canal Android criado pelo app (o nome precisa bater com o do app). */
export const ANDROID_CHANNEL = 'default';

export interface PushMessage {
  to: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  /** Segundos que a Expo/FCM/APNs podem guardar para reentregar. */
  ttl: number;
  priority: 'high';
  sound: 'default';
  channelId: string;
}

export type PushTicket =
  | { status: 'ok'; id: string }
  | { status: 'error'; message: string; details?: { error?: string } };

/** Quem manda as mensagens. Nos testes entra um falso no lugar. */
export interface PushSender {
  /** Um ticket por mensagem, na mesma ordem. Lança se a requisição falhar. */
  send(messages: readonly PushMessage[]): Promise<PushTicket[]>;
}

export const PUSH_SENDER = Symbol('PUSH_SENDER');

/**
 * Expo Push Service: a Expo repassa para o FCM (Android) e o APNs (iOS) com
 * as credenciais do projeto no EAS. Sem SDK: um POST com até 100 mensagens.
 * EXPO_ACCESS_TOKEN só é exigido se o projeto ligar o "enhanced security".
 */
@Injectable()
export class ExpoPushClient implements PushSender {
  private readonly accessToken: string | undefined;
  private readonly timeoutMs: number;

  constructor(config: ConfigService<Env, true>) {
    this.accessToken = config.get('EXPO_ACCESS_TOKEN', { infer: true });
    this.timeoutMs = 10_000;
  }

  async send(messages: readonly PushMessage[]): Promise<PushTicket[]> {
    const tickets: PushTicket[] = [];
    for (let i = 0; i < messages.length; i += EXPO_BATCH) {
      tickets.push(
        ...(await this.sendBatch(messages.slice(i, i + EXPO_BATCH))),
      );
    }
    return tickets;
  }

  private async sendBatch(
    batch: readonly PushMessage[],
  ): Promise<PushTicket[]> {
    const res = await fetch(EXPO_PUSH_URL, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'accept-encoding': 'gzip, deflate',
        'content-type': 'application/json',
        ...(this.accessToken
          ? { authorization: `Bearer ${this.accessToken}` }
          : {}),
      },
      body: JSON.stringify(batch),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const json = (await res.json().catch(() => null)) as {
      data?: PushTicket[];
      errors?: { code?: string; message?: string }[];
    } | null;
    if (!res.ok || !Array.isArray(json?.data)) {
      const why =
        json?.errors?.map((e) => e.code ?? e.message).join(', ') ||
        `HTTP ${res.status}`;
      throw new Error(`Expo recusou o envio: ${why}`);
    }
    if (json.data.length !== batch.length) {
      throw new Error(
        `Expo devolveu ${json.data.length} tickets para ${batch.length} mensagens`,
      );
    }
    return json.data;
  }
}
