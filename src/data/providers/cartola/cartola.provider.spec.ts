import { ConfigService } from '@nestjs/config';
import { validateEnv } from '../../../config/env.js';
import { ProviderError } from '../../football-data-provider.js';
import { mockCartolaFetch } from '../../../../test/fixtures/cartola/index.js';
import { CartolaClient } from './cartola.client.js';
import { CartolaProvider } from './cartola.provider.js';

function build(env: Record<string, string> = {}) {
  const config = new ConfigService(validateEnv(env));
  return new CartolaProvider(new CartolaClient(config as never));
}

describe('CartolaProvider', () => {
  afterEach(() => vi.restoreAllMocks());

  it('chama a URL base configurada', async () => {
    const fetch = mockCartolaFetch();
    await build({
      CARTOLA_BASE_URL: 'https://cartola.exemplo/',
    }).getRoundStatus();
    expect(fetch.mock.calls[0][0]).toBe(
      'https://cartola.exemplo/mercado/status',
    );
  });

  it('lista os clubes do mercado (só Série A)', async () => {
    mockCartolaFetch();
    const clubs = await build().getClubs();
    expect(clubs.map((c) => c.id)).toEqual([
      'cartola:262',
      'cartola:282',
      'cartola:315',
    ]);
  });

  it('lista jogadores sem técnicos', async () => {
    mockCartolaFetch();
    const players = await build().getPlayers();
    expect(players).toHaveLength(5);
    expect(players.every((p) => p.id !== 'cartola:90005')).toBe(true);
  });

  it('lista partidas da rodada', async () => {
    mockCartolaFetch();
    expect(await build().getMatches(38)).toHaveLength(4);
  });

  it('lista scouts da rodada sem técnicos e guarda códigos desconhecidos', async () => {
    mockCartolaFetch();
    const stats = await build().getRoundStats(38);
    expect(stats).toHaveLength(4);
    const atacante = stats.find((s) => s.playerId === 'cartola:90003');
    expect(atacante?.unmappedScouts).toEqual({ PI: 4 });
  });

  it('rodada sem dados (204) devolve lista vazia', async () => {
    mockCartolaFetch();
    expect(await build().getRoundStats(1)).toEqual([]);
    expect(await build().getMatches(1)).toEqual([]);
  });

  it('HTTP de erro vira ProviderError com o status', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('bloqueado', { status: 403 }),
    );
    const err = await build()
      .getPlayers()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ provider: 'cartola', status: 403 });
  });

  it('falha de rede vira ProviderError', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(
      new TypeError('fetch failed'),
    );
    await expect(build().getRoundStatus()).rejects.toThrow(/fetch failed/);
  });

  it('JSON inválido vira ProviderError', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('<html>', { status: 200 }),
    );
    await expect(build().getClubs()).rejects.toBeInstanceOf(ProviderError);
  });

  it('endpoint obrigatório vazio vira ProviderError', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, { status: 204 }),
    );
    await expect(build().getRoundStatus()).rejects.toThrow(/vazio/);
  });

  it('respeita o timeout configurado', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(init.signal!.reason as Error),
          );
        }),
    );
    await expect(
      build({ CARTOLA_TIMEOUT_MS: '20' }).getRoundStatus(),
    ).rejects.toBeInstanceOf(ProviderError);
  });
});
