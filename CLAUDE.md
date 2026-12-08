# Notas para agentes

- NestJS 12, ESM: imports relativos terminam em `.js`; use `import.meta.dirname` no lugar de `__dirname`.
- Testes com Vitest (`vi.fn()`, não `jest.fn()`). Unitários ao lado do código (`*.spec.ts`), e2e em `test/`.
- Regra do jogo nunca depende do formato de um provedor: use os tipos de `src/data/domain` e a interface `FootballDataProvider`.
- Testes não chamam APIs externas: use as fixtures de `test/fixtures/`.
- Antes de abrir PR: `npm run format:check && npm run lint && npm run typecheck && npm test && npm run test:e2e`.
