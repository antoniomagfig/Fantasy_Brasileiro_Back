# Notas para agentes

- NestJS 12, ESM: imports relativos terminam em `.js`; use `import.meta.dirname` no lugar de `__dirname`.
- Testes com Vitest (`vi.fn()`, não `jest.fn()`). Unitários ao lado do código (`*.spec.ts`), e2e em `test/`.
- Regra do jogo nunca depende do formato de um provedor: use os tipos de `src/data/domain` e a interface `FootballDataProvider`.
- Testes não chamam APIs externas: use as fixtures de `test/fixtures/`.
- Banco: Prisma 7 (`prisma/schema.prisma`, cliente gerado em `src/generated/prisma`, fora do git). O que o Prisma não expressa (checks, índices parciais, triggers, RLS) vai em SQL dentro da migração. Nunca rode migração contra o banco do Supabase: o Antonio roda as dele.
- Testes de banco (`test/db/*.db-spec.ts`) precisam de `TEST_DATABASE_URL` num Postgres local; o banco é recriado a cada execução e o nome precisa terminar em `_test`.
- Antes de abrir PR: `npm run format:check && npm run lint && npm run typecheck && npm test && npm run test:e2e && npm run test:db`.
