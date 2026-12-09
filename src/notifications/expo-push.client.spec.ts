import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import {
  EXPO_PUSH_URL,
  ExpoPushClient,
  type PushMessage,
} from './expo-push.client.js';

const config = (token?: string) =>
  ({ get: () => token }) as unknown as ConfigService<Env, true>;

const msg = (to: string): PushMessage => ({
  to,
  title: 't',
  body: 'b',
  data: {},
  ttl: 60,
  priority: 'high',
  sound: 'default',
  channelId: 'default',
});

describe('ExpoPushClient', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const reply = (status: number, body: unknown) =>
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(body), { status }),
    );

  it('manda em lotes de 100 e devolve os tickets na ordem', async () => {
    const messages = Array.from({ length: 150 }, (_, i) => msg(`T${i}`));
    reply(200, {
      data: Array.from({ length: 100 }, (_, i) => ({
        status: 'ok',
        id: `${i}`,
      })),
    });
    reply(200, {
      data: Array.from({ length: 50 }, (_, i) => ({
        status: 'ok',
        id: `${100 + i}`,
      })),
    });
    const tickets = await new ExpoPushClient(config()).send(messages);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tickets).toHaveLength(150);
    expect(tickets[149]).toEqual({ status: 'ok', id: '149' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(EXPO_PUSH_URL);
    expect(JSON.parse(init.body)).toHaveLength(100);
    expect(init.headers.authorization).toBeUndefined();
  });

  it('manda o access token quando configurado', async () => {
    reply(200, { data: [{ status: 'ok', id: '1' }] });
    await new ExpoPushClient(config('segredo')).send([msg('T')]);
    expect(fetchMock.mock.calls[0]![1].headers.authorization).toBe(
      'Bearer segredo',
    );
  });

  it('lança quando a Expo recusa a requisição inteira', async () => {
    reply(429, { errors: [{ code: 'TOO_MANY_REQUESTS', message: 'x' }] });
    await expect(new ExpoPushClient(config()).send([msg('T')])).rejects.toThrow(
      'TOO_MANY_REQUESTS',
    );
  });

  it('erro de um aparelho vem no ticket, sem lançar', async () => {
    reply(200, {
      data: [
        {
          status: 'error',
          message: 'not registered',
          details: { error: 'DeviceNotRegistered' },
        },
      ],
    });
    const [t] = await new ExpoPushClient(config()).send([msg('T')]);
    expect(t).toMatchObject({ details: { error: 'DeviceNotRegistered' } });
  });
});
