import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { vi } from 'vitest';

/**
 * Respostas da API do Cartola. O formato (campos e tipos) foi conferido
 * em 08/12/2026 contra a API real; os valores foram reduzidos e alguns
 * jogadores são fictícios para cobrir os casos (técnico, scout desconhecido,
 * partida adiada, jogo em andamento).
 */
export function cartolaFixture<T = unknown>(name: string): T {
  const file = join(import.meta.dirname, `${name}.json`);
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

/** Rotas da API do Cartola para o nome do arquivo de resposta. */
export const CARTOLA_ROUTES: Record<string, string> = {
  '/mercado/status': 'mercado-status',
  '/atletas/mercado': 'atletas-mercado',
  '/partidas/38': 'partidas-38',
  '/atletas/pontuados/38': 'atletas-pontuados-38',
};

/**
 * Substitui o fetch global por um que responde com as fixtures.
 * Rotas fora da tabela respondem 204, como o Cartola faz com rodada sem dados.
 */
export function mockCartolaFetch(routes = CARTOLA_ROUTES) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
    const url = new URL(
      typeof input === 'string' || input instanceof URL ? input : input.url,
    );
    const fixture = routes[url.pathname];
    if (!fixture) return Promise.resolve(new Response(null, { status: 204 }));
    return Promise.resolve(
      new Response(JSON.stringify(cartolaFixture(fixture)), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  });
}
