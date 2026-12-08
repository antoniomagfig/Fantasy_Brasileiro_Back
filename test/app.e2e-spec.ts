import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setupSwagger } from '../src/swagger.js';
import { mockCartolaFetch } from './fixtures/cartola/index.js';

describe('API (e2e, Cartola simulado)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    setupSwagger(app);
    await app.init();
  });

  beforeEach(() => {
    // Sem chaves, o spy devolvido viraria hook de limpeza do Vitest.
    mockCartolaFetch();
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(() => app.close());

  it('GET /health', () =>
    request(app.getHttpServer()).get('/health').expect(200, { status: 'ok' }));

  it('GET /data/status', () =>
    request(app.getHttpServer())
      .get('/data/status')
      .expect(200)
      .expect((res) => {
        expect(res.body).toMatchObject({ season: 2026, currentRound: 38 });
      }));

  it('GET /data/rounds/38/stats', () =>
    request(app.getHttpServer())
      .get('/data/rounds/38/stats')
      .expect(200)
      .expect((res) => {
        expect(res.body).toHaveLength(4);
      }));

  it('GET /data/rounds/39/matches recusa rodada inválida', () =>
    request(app.getHttpServer()).get('/data/rounds/39/matches').expect(400));

  it('GET /data/rounds/abc/matches recusa texto', () =>
    request(app.getHttpServer()).get('/data/rounds/abc/matches').expect(400));

  it('provedor fora do ar responde 502', async () => {
    vi.restoreAllMocks();
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('', { status: 503 }),
    );
    await request(app.getHttpServer()).get('/data/players').expect(502);
  });

  it('GET /docs-json expõe o OpenAPI com as rotas de dados', () =>
    request(app.getHttpServer())
      .get('/docs-json')
      .expect(200)
      .expect((res) => {
        const body = res.body as { paths: Record<string, unknown> };
        expect(Object.keys(body.paths)).toEqual(
          expect.arrayContaining([
            '/health',
            '/data/players',
            '/data/rounds/{round}/stats',
            '/v1/me',
            '/v1/leagues',
            '/v1/leagues/join',
            '/v1/leagues/{id}/scoring',
            '/v1/internal/sync/catalog',
            '/v1/internal/ingest/rounds/{number}',
            '/v1/leagues/{id}/draft',
            '/v1/leagues/{id}/draft/start',
            '/v1/leagues/{id}/draft/picks',
            '/v1/leagues/{id}/draft/pause',
            '/v1/leagues/{id}/draft/resume',
            '/v1/teams/{id}/draft-queue',
            '/v1/teams/{id}/auto-draft',
          ]),
        );
      }));

  it('rotas /v1 exigem o JWT do Supabase', () =>
    request(app.getHttpServer())
      .get('/v1/me')
      .expect(401)
      .expect((res) => {
        expect(res.body).toMatchObject({ code: 'UNAUTHORIZED' });
      }));
});
