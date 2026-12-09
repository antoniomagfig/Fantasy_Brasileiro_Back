import { validateEnv } from './env.js';

describe('validateEnv', () => {
  it('aplica os valores padrão', () => {
    const env = validateEnv({});
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      PORT: 3000,
      SWAGGER_ENABLED: true,
      DATA_PROVIDER: 'cartola',
      CARTOLA_BASE_URL: 'https://api.cartola.globo.com',
      CARTOLA_TIMEOUT_MS: 10000,
    });
  });

  it('converte números e booleanos vindos como texto', () => {
    const env = validateEnv({ PORT: '8080', SWAGGER_ENABLED: 'false' });
    expect(env.PORT).toBe(8080);
    expect(env.SWAGGER_ENABLED).toBe(false);
  });

  it('trata variável vazia como ausente', () => {
    expect(validateEnv({ SUPABASE_URL: '' }).SUPABASE_URL).toBeUndefined();
  });

  it('recusa provedor desconhecido com mensagem legível', () => {
    expect(() => validateEnv({ DATA_PROVIDER: 'sofascore' })).toThrow(
      /DATA_PROVIDER/,
    );
  });

  it('modo replay vem desligado e nunca liga em produção', () => {
    expect(validateEnv({}).SEASON_REPLAY).toBe(false);
    expect(validateEnv({ SEASON_REPLAY: 'true' }).SEASON_REPLAY).toBe(true);
    expect(() =>
      validateEnv({ SEASON_REPLAY: 'true', NODE_ENV: 'production' }),
    ).toThrow(/SEASON_REPLAY/);
    expect(
      validateEnv({ SEASON_REPLAY: 'false', NODE_ENV: 'production' })
        .SEASON_REPLAY,
    ).toBe(false);
  });
});
