# Fantasy Brasileirão — API

Backend do fantasy com draft do Brasileirão. NestJS 12 (ESM), Swagger, Vitest e oxlint.

Já tem banco (Supabase com Prisma), login pelo Supabase Auth, perfil, ligas com configuração do comissário e convites, e a sincronização dos dados do provedor. Draft, escalação, confrontos, trocas e free agency vêm na próxima etapa.

## Como rodar

Requer Node 22 ou mais novo (recomendado 24).

```bash
npm install
cp .env.example .env   # troque [YOUR-PASSWORD] pela senha do banco
npm run db:migrate:deploy  # aplica as migrações no banco do .env (DIRECT_URL)
npm run start:dev      # http://localhost:3000
```

- Swagger: http://localhost:3000/docs (JSON em `/docs-json`, para gerar o cliente do app)
- Saúde: `GET /health`

| Comando                           | O que faz                                   |
| --------------------------------- | ------------------------------------------- |
| `npm test`                        | testes unitários                            |
| `npm run test:e2e`                | testes de ponta a ponta (Cartola simulado)  |
| `npm run test:db`                 | testes com Postgres (migrações, RLS, rotas) |
| `npm run db:migrate:dev`          | gera migração a partir do schema.prisma     |
| `npm run db:migrate:deploy`       | aplica as migrações pendentes               |
| `npm run sync:rounds`             | importa os scouts rodada a rodada pela API  |
| `npm run lint`                    | oxlint                                      |
| `npm run format` / `format:check` | Prettier                                    |
| `npm run typecheck`               | TypeScript sem gerar arquivos               |
| `npm run build` / `start:prod`    | build e execução em produção                |

O CI (GitHub Actions) roda formatação, lint, tipos, testes e build em todo PR.

## Variáveis de ambiente

Ver [.env.example](.env.example). São validadas com Zod na subida; valor inválido derruba o app com mensagem dizendo qual variável está errada.

| Variável                    | Padrão                          | Uso                                                 |
| --------------------------- | ------------------------------- | --------------------------------------------------- |
| `PORT`                      | `3000`                          | porta HTTP                                          |
| `SWAGGER_ENABLED`           | `true`                          | liga o `/docs`                                      |
| `DATA_PROVIDER`             | `cartola`                       | provedor de dados de futebol                        |
| `CARTOLA_BASE_URL`          | `https://api.cartola.globo.com` | URL da API do Cartola                               |
| `CARTOLA_TIMEOUT_MS`        | `10000`                         | timeout por requisição                              |
| `DATABASE_URL`              | —                               | pooler em modo transação (6543), usado pelo app     |
| `DIRECT_URL`                | —                               | pooler em modo sessão (5432), usado pelas migrações |
| `DATABASE_POOL_MAX`         | `10`                            | conexões do app                                     |
| `SUPABASE_URL`              | —                               | emissor do JWT e JWKS                               |
| `SUPABASE_JWT_SECRET`       | —                               | só para projetos com o segredo HS256 legado         |
| `SUPABASE_SERVICE_ROLE_KEY` | —                               | autoriza as rotas `/v1/internal`                    |
| `SYNC_CRON`                 | —                               | sincronização automática (cron com segundos)        |

Sem `DATABASE_URL` o app sobe (saúde, Swagger e `/data`) e as rotas do banco respondem 503.

## Módulo de dados (`src/data`)

O jogo nunca fala direto com um provedor. Tudo passa pela interface `FootballDataProvider` (`src/data/football-data-provider.ts`), injetada pelo token `FOOTBALL_DATA_PROVIDER`:

- `getRoundStatus()`: temporada, rodada atual, mercado aberto e horário da trava
- `getClubs()`: clubes da Série A
- `getPlayers()`: jogadores com posição (GOL, LAT, ZAG, MEI, ATA) e status (provável, dúvida, etc.)
- `getMatches(round)`: partidas com placar e status (agendada, ao vivo, encerrada, inválida/adiada)
- `getRoundStats(round)`: scouts de cada jogador na rodada e se entrou em campo

O formato interno fica em `src/data/domain`. Os scouts usam códigos próprios (`GOAL`, `TACKLE`, `SAVE`...), não os do Cartola. Códigos do provedor sem equivalente vão para `unmappedScouts`, para auditoria. Ids são prefixados pelo provedor (`cartola:262`).

As rotas `GET /data/...` leem o provedor ao vivo e servem para conferir o adaptador. Quando o banco existir, o app vai ler os dados importados de lá.

### Adicionar um provedor (ex.: API-Football)

1. Criar `src/data/providers/<nome>/` com a classe que implementa `FootballDataProvider` e um mapper para o formato interno.
2. Registrar a classe no `DataModule` e no `switch` da factory.
3. Incluir o nome em `DATA_PROVIDERS` (`src/config/env.ts`).

### Adaptador do Cartola

Usa a API **não oficial** do Cartola (`/mercado/status`, `/atletas/mercado`, `/partidas/{rodada}`, `/atletas/pontuados/{rodada}`). Não tem termos de uso para terceiros: serve para desenvolvimento, não para produção.

- Técnicos (posição 6) são descartados.
- O Cartola não tem interceptação, então esse scout nunca vem dele.
- `SHOT_ON_TARGET` é a finalização defendida (`FD`); gol não conta como finalização no alvo.
- O Cartola não devolve o nome completo dos clubes, só a sigla (`FLA`) e o slug (`flamengo`).
- Partida com `valida: false` vira `NOT_VALID` (jogo adiado não pontua).

### Testes e o que não foi testado ao vivo

Os testes usam respostas gravadas em `test/fixtures/cartola/`. O formato foi conferido contra a API real em 08/12/2026 (temporada 2026 encerrada, rodada 38), mas os arquivos foram reduzidos e alguns jogadores são fictícios para cobrir casos como técnico, scout desconhecido, jogo ao vivo e partida adiada.

Não foi testado ao vivo:

- o adaptador rodando contra a API real (o ambiente de desenvolvimento bloqueia o domínio do Cartola);
- uma rodada em andamento: os valores `EM_ANDAMENTO` e `PRE_JOGO` de `status_transmissao_tr` e o mercado aberto (`status_mercado: 1`) vêm da documentação da comunidade, não de uma resposta observada;
- os scouts `CV`, `DP` e `PP`, que não apareceram na rodada conferida.

## Banco de dados (`prisma/`)

Postgres do Supabase, com Prisma 7 e o adaptador `@prisma/adapter-pg`. O modelo segue o documento aprovado ([modelo de dados e API](https://claude.ai/artifact/7s23HEZnURhnkYWuLx7UMZ)).

- `prisma/schema.prisma`: as 29 tabelas. O cliente é gerado em `src/generated/prisma` no `npm install` (fica fora do git).
- `prisma/migrations/`:
  - `20261208000100_init`: tabelas geradas pelo Prisma e, no fim, o que ele não expressa: checks (tamanho da liga, 15 a 60 s por escolha, quartas só com 8+, liga cabendo nas 38 rodadas, slot do elenco de 1 a 18, pontos de -10 a +10...), índices parciais, `updated_at` por trigger e histórico de transações imutável.
  - `20261208000200_supabase_auth_rls`: perfil criado e apagado junto com a conta do Supabase Auth, funções `is_league_member`, `is_team_owner`, `shares_league_with` e `can_read_topic`, RLS em todas as tabelas e a política dos canais privados do Realtime.
  - `20261208000300_scout_types`: a tabela padrão de pontuação da especificação.
- `prisma.config.ts`: a CLI usa `DIRECT_URL` (migrações não funcionam no pooler em modo transação).

Regras importantes:

- O app (papel `authenticated`) só **lê**; toda escrita passa pela API, que conecta como dono das tabelas e confere dono do time e comissário em cada rota.
- Não há FK de `profiles.id` para `auth.users`: o Prisma não aceita FK entre schemas sem gerenciar o schema `auth` (erro P4002 no `migrate dev`). Dois triggers em `auth.users` criam e apagam o perfil.
- Fora do Supabase (banco sombra do `prisma migrate dev`, CI, testes), a migração de RLS cria imitações mínimas de `auth.users`, `auth.uid()`, `realtime.messages` e dos papéis `anon`/`authenticated`/`service_role`. No Supabase esse bloco não faz nada.
- Desvios do modelo aprovado: `player_status` ganhou `doubtful`; `players` ganhou `season_id`; a nova tabela `player_match_appearances` guarda "entrou em campo" (o Cartola não dá minutos, e quem entra sem scout não teria linha); scouts usam os códigos do enum `Scout` (`GOAL`, `TACKLE`...) com a sigla em `short_code`, e `SHOT_OFF_TARGET` (FF) vale 0 por padrão.

## API `/v1`

Todas as rotas `/v1` pedem `Authorization: Bearer <access token do Supabase>`. O JWT é validado pelo JWKS do projeto (`SUPABASE_URL/auth/v1/.well-known/jwks.json`), ou com `SUPABASE_JWT_SECRET` em projetos com o segredo legado; audiência `authenticated`. Erros esperados voltam com um `code` legível (`LEAGUE_FULL`, `INVALID_INVITE`, `ROUNDS_DONT_FIT`...). A lista completa está no Swagger.

- **Perfil**: `GET/PATCH /v1/me`, `POST /v1/me/push-tokens`, `DELETE /v1/me/push-tokens/:token`.
- **Ligas**: `POST /v1/leagues`, `GET/PATCH /v1/leagues/:id`, `GET/PUT /v1/leagues/:id/scoring`, `POST /v1/leagues/join`, `POST /v1/leagues/:id/invite-code`, `DELETE /v1/leagues/:id/teams/:teamId`, `POST /v1/leagues/:id/teams/:teamId/handover`, `PATCH /v1/teams/:id`.
- **Dados esportivos**: `GET /v1/seasons/current`, `/v1/clubs`, `/v1/players`, `/v1/scoring/defaults`, `/v1/formations`.
- **Interno** (Bearer = `SUPABASE_SERVICE_ROLE_KEY`): `POST /v1/internal/sync/catalog` (temporada, 38 rodadas, clubes, jogadores e calendário) e `POST /v1/internal/ingest/rounds/:number` (jogos e scouts da rodada) e `POST /v1/internal/ingest/rounds?from=1&to=38` (várias rodadas, uma de cada vez; sem `to`, vai até a rodada atual). Com `SYNC_CRON`, os dois rodam sozinhos, com advisory lock para só uma instância trabalhar. A gravação é em lote (`createMany` e `unnest`), em transações curtas com um número fixo de consultas por etapa (cerca de 20 para o catálogo inteiro), porque pelo pooler do Supabase cada consulta é uma ida e volta pela rede.

Suposições (S) nas ligas: a rodada de início padrão é a primeira ainda aberta; o comissário não sai da própria liga; o repasse gera um código de uso único e quem entra com ele assume o time (o dono atual, se houver, perde o time); quem sai depois do draft deixa o time abandonado em modo automático.

### Não testado

- Nada foi aplicado num banco do Supabase. As migrações e a RLS foram testadas num Postgres 16 local com as imitações de `auth` e `realtime`, não com os objetos reais do Supabase.
- A validação do JWT pelo JWKS (chaves assimétricas) não foi testada contra um projeto real; os testes usam o modo HS256.
- A sincronização não rodou contra a API real do Cartola (só com as fixtures).
- A conexão pelo pooler do Supabase (`?pgbouncer=true`, modo transação) não foi testada.

### Carregar os scouts da temporada

Com a API rodando e o catálogo já importado (`POST /v1/internal/sync/catalog`):

```bash
npm run sync:rounds                        # da rodada 1 até a atual
npm run sync:rounds -- --from 10 --to 20   # um intervalo
npm run sync:rounds -- --api https://...   # outra API (padrão: localhost:PORT)
```

O script lê `SUPABASE_SERVICE_ROLE_KEY` do `.env` e chama `POST /v1/internal/ingest/rounds/:n` uma rodada por vez, com uma nova tentativa em caso de erro e o progresso no terminal. É idempotente: rodar de novo só atualiza. No fim, lista as rodadas que falharam.
