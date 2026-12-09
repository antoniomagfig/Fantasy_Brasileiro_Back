# Fantasy Brasileirão — API

Backend do fantasy com draft do Brasileirão. NestJS 12 (ESM), Swagger, Vitest e oxlint.

Já tem banco (Supabase com Prisma), login pelo Supabase Auth, perfil, ligas com configuração do comissário e convites, a sincronização dos dados do provedor e o draft ao vivo. Escalação, confrontos, trocas e free agency vêm na próxima etapa.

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
| `DRAFT_CLOCK_MS`            | `1000`                          | intervalo do relógio do draft (0 desliga)           |
| `ROUNDS_CLOCK_MS`           | `30000`                         | relógio das rodadas: trava e fechamento (0 desliga) |
| `PUSH_CLOCK_MS`             | `2000`                          | envio das notificações push (0 desliga o envio)     |
| `PUSH_LINEUP_REMINDER_MINUTES` | `180`                        | lembrete de escalação antes da trava (0 desliga)    |
| `EXPO_ACCESS_TOKEN`         | —                               | só com o "enhanced push security" da Expo ligado    |
| `SEASON_REPLAY`             | `false`                         | modo replay, só fora de produção (ver abaixo)       |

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
  - `20261209040000_roster_size_draft_order`: `leagues.roster_size` (15 a 18, só muda em `setup`; trigger recusa vaga de elenco acima dele), fim de `fa_adds_per_round` (free agents ilimitados), `drafts.order_drawn_at`, `teams.draft_ready_at`, `clubs.badge_url` e a política de INSERT de presença no Realtime.
- `prisma.config.ts`: a CLI usa `DIRECT_URL` (migrações não funcionam no pooler em modo transação).

Regras importantes:

- O app (papel `authenticated`) só **lê**; toda escrita passa pela API, que conecta como dono das tabelas e confere dono do time e comissário em cada rota.
- Não há FK de `profiles.id` para `auth.users`: o Prisma não aceita FK entre schemas sem gerenciar o schema `auth` (erro P4002 no `migrate dev`). Dois triggers em `auth.users` criam e apagam o perfil.
- Fora do Supabase (banco sombra do `prisma migrate dev`, CI, testes), a migração de RLS cria imitações mínimas de `auth.users`, `auth.uid()`, `realtime.messages` e dos papéis `anon`/`authenticated`/`service_role`. No Supabase esse bloco não faz nada.
- Desvios do modelo aprovado: `player_status` ganhou `doubtful`; `players` ganhou `season_id`; a nova tabela `player_match_appearances` guarda "entrou em campo" (o Cartola não dá minutos, e quem entra sem scout não teria linha); scouts usam os códigos do enum `Scout` (`GOAL`, `TACKLE`...) com a sigla em `short_code`, e `SHOT_OFF_TARGET` (FF) vale 0 por padrão.

## API `/v1`

Todas as rotas `/v1` pedem `Authorization: Bearer <access token do Supabase>`. O JWT é validado pelo JWKS do projeto (`SUPABASE_URL/auth/v1/.well-known/jwks.json`), ou com `SUPABASE_JWT_SECRET` em projetos com o segredo legado; audiência `authenticated`. Erros esperados voltam com um `code` legível (`LEAGUE_FULL`, `INVALID_INVITE`, `ROUNDS_DONT_FIT`...). A lista completa está no Swagger.

- **Perfil**: `GET/PATCH /v1/me` (nome e `defaultTeamName`, o nome do time padrão: o cadastro manda `display_name` e `team_name` em `options.data` do `signUp`, e criar/entrar numa liga sem `teamName` usa esse nome), `POST /v1/me/push-tokens`, `DELETE /v1/me/push-tokens/:token`.
- **Brasileirão**: `GET /v1/brasileirao/standings` (classificação pelos jogos encerrados: pontos, vitórias, saldo, gols marcados; últimos 5) e `GET /v1/brasileirao/round?number=&top=` (jogos da rodada e quem mais pontuou pela tabela padrão; sem `number`, a última rodada que já começou).
- **Ligas**: `POST /v1/leagues`, `GET/PATCH /v1/leagues/:id` (configuração só antes do draft; o nome muda até a liga acabar), `GET/PUT /v1/leagues/:id/scoring`, `POST /v1/leagues/join`, `POST /v1/leagues/:id/invite-code`, `DELETE /v1/leagues/:id/teams/:teamId`, `POST /v1/leagues/:id/teams/:teamId/handover`, `PATCH /v1/teams/:id`.
- **Dados esportivos**: `GET /v1/seasons/current`, `/v1/clubs`, `/v1/players`, `/v1/scoring/defaults`, `/v1/formations`. `/v1/players` é paginado (`limit` até 200, `offset`, `total`): para listar todos, peça páginas até `offset >= total`. `availableInLeague=<liga>` esconde quem já foi escolhido ou está num elenco da liga; `sort=name|prevSeasonPoints|gamesPlayed`. Clubes e jogadores trazem o escudo (`badgeUrl`/`clubBadgeUrl`, URL do Cartola, só para desenvolvimento: é marca dos clubes, sem licença para uso comercial).
- **Interno** (Bearer = `SUPABASE_SERVICE_ROLE_KEY`): `POST /v1/internal/sync/catalog` (temporada, 38 rodadas, clubes, jogadores e calendário) e `POST /v1/internal/ingest/rounds/:number` (jogos e scouts da rodada) e `POST /v1/internal/ingest/rounds?from=1&to=38` (várias rodadas, uma de cada vez; sem `to`, vai até a rodada atual). Com `SYNC_CRON`, os dois rodam sozinhos, com advisory lock para só uma instância trabalhar. A gravação é em lote (`createMany` e `unnest`), em transações curtas com um número fixo de consultas por etapa (cerca de 20 para o catálogo inteiro), porque pelo pooler do Supabase cada consulta é uma ida e volta pela rede.

- **Escalação e competição**: `GET/PUT /v1/teams/:id/lineup`, `GET /v1/teams/:id/rounds/:number`, `GET /v1/leagues/:id/schedule`, `GET /v1/leagues/:id/matchups?round=`, `GET /v1/matchups/:id`, `GET /v1/leagues/:id/standings`; interno: `POST /v1/internal/rounds/tick` e `POST /v1/internal/rounds/:number/recompute`; modo replay: `POST /v1/internal/replay/reset` e `POST /v1/internal/replay/advance`. Detalhes na seção "Escalação, pontuação e confrontos".
- **Free agency e trocas**: `GET /v1/leagues/:id/free-agents`, `POST /v1/teams/:id/free-agency`, `POST /v1/teams/:id/drops`, `GET /v1/leagues/:id/transactions`, `POST/GET /v1/leagues/:id/trades`, `GET /v1/trades/:id`, `POST /v1/trades/:id/accept|reject|cancel`. Detalhes na seção "Free agency e trocas".
- **Draft**: `GET/PUT /v1/leagues/:id/draft`, `POST /v1/leagues/:id/draft/order`, `/start`, `/picks`, `/pause`, `/resume`, `GET/PUT /v1/teams/:id/draft-queue`, `PUT /v1/teams/:id/draft-ready`, `PATCH /v1/teams/:id/auto-draft`. Detalhes na seção abaixo.

Suposições (S) nas ligas: a rodada de início padrão é a primeira ainda aberta; o comissário não sai da própria liga; o repasse gera um código de uso único e quem entra com ele assume o time (o dono atual, se houver, perde o time); quem sai depois do draft deixa o time abandonado em modo automático.

## Draft ao vivo (`src/draft`)

Snake com `rosterSize` escolhas por time (11 titulares + 4 a 7 reservas, 15 a 18, padrão 18, escolhido pelo comissário antes do draft), de 4 a 12 times. O mesmo número é o teto do elenco na free agency, que não tem limite de contratações por rodada.

- **Sorteio antes do início.** O comissário sorteia a ordem com `POST .../draft/order`, uma vez só (de novo dá 409 `ORDER_ALREADY_DRAWN`); marcar a data também sorteia, se ainda não houver ordem. Todos veem a ordem no `GET .../draft` (`order`, `orderDrawnAt`) e em `teams[].draftSlot` da liga, e podem montar a fila de favoritos sabendo quando escolhem. Quem entra depois do sorteio vai para o fim; quem sai fecha o buraco. Fisher-Yates com `crypto.randomInt`.
- **Horário e início.** O horário marcado (`PUT .../draft`, `null` desmarca) é só informativo: o servidor não começa sozinho, para ninguém que se atrase sair prejudicado. Só o comissário começa (`POST .../draft/start`); depois do horário, `waitingForCommissioner` fica `true` até ele começar. Para começar: pelo menos 4 times (8 com quartas), ordem já sorteada (senão 409 `ORDER_NOT_DRAWN`) e a liga ainda cabendo nas rodadas abertas do Brasileirão (senão 409 `ROUNDS_DONT_FIT`). Ao começar: a ordem sorteada é mantida, liga em `drafting` (ninguém mais entra, configuração e pontuação travadas; o nome da liga continua editável até ela acabar) e `leagues.size` passa a ser o número real de times.
- **Sala de espera.** `PUT /v1/teams/:id/draft-ready` com `{ ready }` marca "Estou pronto" (só o dono, só antes do início); o `GET` traz `teams[]` com `ready`. É informativo: o comissário começa com ou sem todos prontos, e ninguém precisa estar online, porque quem não estiver recebe a escolha automática. Quem está online o app mostra com Presence do Supabase Realtime no canal `draft:{league_id}`.
- **Escolha.** `POST .../draft/picks` com `{ pickNo, playerId }`. Uma transação trava a linha de `drafts` (`for update`) e confere a vez (`pickNo`), o dono do time, o prazo (com 1 s de tolerância), se o jogador está livre (`unique (draft_id, player_id)` como última defesa) e se o elenco ainda fecha uma formação do Cartola com as escolhas que faltam. Reenviar a mesma escolha devolve a gravada (não precisa de `Idempotency-Key`).
- **Cronômetro.** O prazo da vez fica em `drafts.pick_deadline`, calculado com o relógio do banco. O `DraftClock` roda a cada `DRAFT_CLOCK_MS` e procura prazos vencidos há mais de 1 s (`for update skip locked`, então várias instâncias não pegam a mesma vez). Nada fica em memória: depois de um reinício, a primeira volta encontra a vez vencida, escolhe e dá o tempo inteiro à vez seguinte.
- **Modo automático x tempo esgotado.** Com o modo automático ligado (`PATCH .../auto-draft`), o servidor escolhe pelo time cerca de 1 s depois de a vez chegar. Desligado, o dono tem `pickSeconds`; se o tempo acabar, o servidor escolhe do mesmo jeito, então o draft nunca para esperando alguém. Nos dois casos a escolha é a mesma, descrita abaixo.
- **Escolha automática.** Primeiro da fila do time que ainda está livre e cabe numa formação; sem fila, quem tem mais `prev_season_points` (empate: mais jogos, depois nome), deixando lesionado e suspenso por último. Duas automáticas seguidas por tempo esgotado ligam o modo automático do time; escolher pela API desliga. Time em modo automático ou abandonado escolhe cerca de 1 s depois de a vez chegar. Se não sobrar jogador que caiba, o draft pausa.
- **Pausa.** O comissário pausa (guarda o tempo que sobrava) e retoma (no mínimo 5 s).
- **Fim.** Na última escolha: `roster_slots` (slot = rodada do draft), `roster_transactions` do tipo `draft`, escalação inicial em `lineup_slots` (a formação do time se der, senão a primeira que fecha; titulares são as escolhas mais altas de cada posição), confrontos da fase de liga e classificação zerada, e a liga vai para `regular`.
- **Realtime.** Cada mudança publica no canal privado `draft:{league_id}` com `realtime.send`, dentro da mesma transação (evento de transação desfeita não sai). Eventos: `draft_order_drawn`, `draft_scheduled`, `draft_ready_changed`, `draft_started`, `pick_made`, `auto_draft_changed`, `draft_paused`, `draft_resumed`, `draft_finished`. Todo evento leva `version` (sobe 1 a cada evento), `status`, `serverNow` e `currentPick`; o app descarta evento com `version` menor e refaz o `GET` quando a versão pula. A migração `20261208034357_draft` cria uma imitação de `realtime.send` fora do Supabase.

Diferenças do modelo aprovado: os eventos saem de `realtime.send` chamado pela API, não de trigger com `realtime.broadcast_changes` (assim o payload é o evento pronto, um por ação); `drafts.version` é coluna nova.

Ainda não feito: push "sua vez" (Expo), `prev_season_points` (a sincronização ainda não preenche; até lá todos têm 0 e o desempate é por jogos na temporada).

## Escalação, pontuação e confrontos (`src/competition`)

- **Escalação persistente.** `PUT /v1/teams/:id/lineup` com `{ formation, starters, version }`: formação do Cartola e 11 titulares do elenco; o resto vira banco. Cada posição precisa do que a formação pede, a não ser que o elenco não tenha jogadores da posição (depois de uma dispensa): aí entram todos e o buraco pontua 0. `version` é o `lineupVersion` do `GET`; se outro aparelho gravou antes, 409 `LINEUP_VERSION_CONFLICT`. Só o dono edita, com a liga em `regular`/`playoffs`, o time vivo, nenhuma rodada em andamento e a próxima rodada antes de `locks_at` (`ROUND_LOCKED`). A transação lê a próxima rodada com `for share`; a trava pega `for update`, então uma edição em andamento termina antes da cópia e uma que chega depois é recusada.
- **Confrontos.** No fim do draft, todos contra todos só ida pelo método do círculo, a partir de `start_round` (se essa rodada já travou, a fase anda para a primeira aberta e `start_round` é atualizado). Com N ímpar, cada time folga uma vez (`away_team_id` nulo). Índices únicos e um trigger garantem um confronto por time por rodada.
- **Ciclo da rodada** (`RoundsClock`, a cada `ROUNDS_CLOCK_MS`, com advisory lock; cada rodada numa transação que trava a linha da rodada):
  - *Trava* (`locks_at` vencido): rodada `locked`, `lineup_slots` dos times com confronto copiados para `round_lineups` (com a posição e a formação daquele momento), confrontos `live`, propostas de troca pendentes da liga expiram.
  - *Pontuação*: a cada importação de scouts (`ingest/rounds`), a rodada travada ou fechada é recalculada: pontos dos escalados com a tabela da liga (quantidade × valor, só nos scouts que valem para a posição; jogo adiado não conta), total parcial dos times (sem substituição) e placar dos confrontos.
  - *Fechamento* (todos os jogos não adiados terminaram): substituição automática (titular que não entrou em campo sai para o reserva da mesma posição que entrou e fez mais pontos; cada reserva entra uma vez), confrontos `final` com vencedor (empate sem vencedor), classificação, `settles_at` = fechamento + 48 h e `fa_opens_at` = próximo 10h de Brasília.
  - *Correções*: até `settles_at`, cada importação recalcula a rodada e a classificação. Depois, a rodada vira `settled` e nada recalcula.
- **Classificação.** Pontos (3 por vitória, empate e derrota 0), pontos fantasy somados nos confrontos, confronto direto entre os empatados (vitórias entre eles, em `h2h_rank`) e sorteio fixo pela `tiebreak_seed` da liga. A folga não conta jogo nem pontos.
- **Realtime.** `round_locked` e `round_closed` no canal `league:{league_id}`; `scores_updated` (placar dos confrontos) no `live:{league_id}`. Saem com `realtime.send` dentro da transação.

- **Mata-mata** (`playoffs.ts`, regras puras em `playoffs-rules.ts`). No fechamento da última rodada da fase de liga, a liga vai para `playoffs` e a primeira fase entra na rodada seguinte: top 4 em semifinal (1x4 e 2x3) e final, ou, com `playoff_format = quarters` (8+ times), top 8 em quartas (1x8, 4x5, 3x6, 2x7), semis cruzadas e final. Cada fase é uma rodada; a seguinte é criada no fechamento da anterior. Mandante = melhor campanha; `home_seed`/`away_seed` guardam a posição na fase de liga e `bracket_slot` a posição na chave. Empate: avança o menor seed. Quem fica de fora ou perde recebe `eliminated_at`. Final decidida: `leagues.champion_team_id`, `finished_at` e liga `finished`. `GET /v1/leagues/:id/playoffs` devolve a chave.
  - *Correções*: a chave é recalculada em toda pontuação final. Se uma correção de scout muda a classificação ou um vencedor e a rodada da fase seguinte ainda não travou, a fase é refeita (e um eliminado pode voltar). Se já travou, a chave fica.
  - *Elenco por fase*: trocas só em `regular` (propostas pendentes expiram quando a fase de liga acaba); no mata-mata, times vivos dispensam e contratam; eliminados e liga terminada ficam congelados. Triggers em `roster_transactions` e `trades` garantem isso no banco (SQLSTATE 55000, 409 `PHASE_NOT_ALLOWED` na API); `rosterMoveProblem` é a mesma regra para as rotas de free agency e trocas.
  - *Realtime*: `playoffs_updated` (recarregue a chave) e `league_finished` (`championTeamId`) no canal `league:{league_id}`.

Ainda não feito: push de trava e fechamento.

## Free agency e trocas (`src/roster`)

Regras puras em `roster-rules.ts`; o que é comum às duas (travar times, janela, ajuste da escalação, eventos) em `roster-moves.ts`.

- **Janela.** Abre em `fa_opens_at` da última rodada fechada (próximo 10h de Brasília depois do fechamento) e fecha na trava da rodada seguinte; com rodada travada ou ao vivo, fechada. Antes da primeira rodada fechada (logo depois do draft) está aberta. No modo replay, abre já no fechamento. Fora da janela, 409 `WINDOW_CLOSED` com `details[0].reason` (`ROUND_IN_PROGRESS`, `NOT_OPEN_YET`, `NO_OPEN_ROUND`), `opensAt` e `closesAt`; o `GET .../free-agents` traz o mesmo em `window`.
- **Contratar** (`POST /v1/teams/:id/free-agency` com `{ addPlayerId, dropPlayerId? }`). Sem waivers, quem confirmar primeiro leva: a transação trava o time e lê a próxima rodada com `for share` (como a escalação), e o `unique (league_id, player_id)` de `roster_slots` decide a corrida; o segundo recebe 409 `PLAYER_TAKEN` e a dispensa dele é desfeita junto. Sem limite por rodada; o teto é `leagues.roster_size` (`ROSTER_FULL` se não houver vaga, então mande `dropPlayerId`). O novo jogador pega o menor `slot_no` livre.
- **Dispensar** (`POST /v1/teams/:id/drops` ou junto da contratação). O jogador volta na hora para os outros times e fica 24 h bloqueado só para quem o dispensou (`player_blocks`, agora com `team_id`; 409 `PLAYER_BLOCKED`). Propostas de troca pendentes que o oferecem viram `invalidated` (trigger em `roster_slots`).
- **Escalação ajustada.** Depois de cada movimento, quem saiu sai da escalação, quem chegou entra no banco, e cada posição sem titular suficiente pela formação do time é completada primeiro por quem chegou e depois pelo banco (ordem do elenco). Sem ninguém da posição, fica o buraco (pontua 0). `lineup_version` sobe, então um PUT antigo de outro aparelho dá conflito.
- **Trocas.** `POST /v1/leagues/:id/trades` com `{ receiverTeamId, give, get, message? }`: 1 a 5 jogadores por lado, quantidades diferentes valem se os dois elencos couberem em `roster_size`. Quem recebe aceita ou recusa; quem propôs cancela. Sem veto, nem do comissário. O aceite trava os dois times em ordem de id, depois a proposta, confere que cada jogador ainda está com quem o ofereceu (senão a proposta vira `invalidated`, 409 `TRADE_INVALID`) e o tamanho dos elencos, e troca tudo na mesma transação (`trade_out`/`trade_in` em `roster_transactions`), ajustando as duas escalações. Não aceita com rodada em andamento (`ROUND_LOCKED`). Propostas pendentes expiram na trava da rodada e no início do mata-mata.
- **Fases.** Trocas só em `regular` (`TRADES_CLOSED`); no mata-mata, vivos contratam e dispensam; eliminados ficam congelados (`TEAM_FROZEN`). Os triggers do mata-mata são a última defesa.
- **Visibilidade.** `GET .../trades` e `GET /v1/trades/:id` mostram as propostas do seu time em qualquer estado e as trocas aceitas da liga (igual à RLS de `trades`).
- **Realtime.** `player_added`, `player_dropped` e `trade_accepted` no canal `league:{league_id}`; `trade_proposed` (para quem recebe), `trade_rejected`, `trade_cancelled` e `trade_accepted` (para o outro lado) no `team:{team_id}`.

Ainda não feito: push de free agency aberta, `Idempotency-Key` nas rotas de elenco (reenviar uma contratação já feita dá `PLAYER_TAKEN`, sem efeito duplicado).

## Notificações push (`src/notifications`)

Pelo Expo Push Service: o backend faz um `POST` em `https://exp.host/--/api/v2/push/send` (até 100 mensagens por requisição) e a Expo repassa para o FCM e o APNs com as credenciais do projeto no EAS. Sem SDK do Firebase.

- **Tokens.** `POST /v1/me/push-tokens` com `{ token, platform }` (um token por aparelho; se outra pessoa logar, muda de dono) e `DELETE /v1/me/push-tokens/:token` no logout.
- **Fila (`push_outbox`).** O evento grava a notificação na mesma transação (`enqueuePush`), então ela só existe se a ação confirmar, e só para quem tem token. A gravação roda num savepoint: se falhar (por exemplo, migração não aplicada), só ela é desfeita e a ação segue.
- **Envio (`PushDispatcher`, a cada `PUSH_CLOCK_MS`).** Pega até 100 linhas (`for update skip locked`), manda para todos os aparelhos do usuário fora de qualquer transação e marca `sent_at`. Expo fora: volta para a fila, até 3 tentativas. `DeviceNotRegistered` apaga o token. O que passou de `expires_at` não sai. Linhas com mais de 7 dias são apagadas.
- **Eventos.**
  - Sua vez no draft: no início, a cada escolha e na retomada, para o dono do time na vez (time automático não recebe; na virada da cobra, quem acabou de escolher também não). Expira com o prazo da vez. Abre `/liga/{id}/draft`.
  - Proposta de troca recebida (para quem recebe) e troca aceita (para quem propôs). Abre `/free-agency?liga={id}&aba=trocas`.
  - Lembrete de escalação: `PUSH_LINEUP_REMINDER_MINUTES` antes de `locks_at`, para o dono de cada time com confronto na rodada (ligas em `regular` ou `playoffs`, time não eliminado), um por usuário mesmo em várias ligas, com o horário no fuso do perfil. `rounds.lineup_reminder_at` garante um só por rodada. No modo replay não há `locks_at`, então não há lembrete.
- **Não feito.** Recibos da Expo (`getReceipts`): o `DeviceNotRegistered` que só aparece no recibo não apaga o token ainda.

### Não testado

- Push: só com uma Expo falsa nos testes; nenhum envio real para a Expo nem para um aparelho.
- Escalação, trava e pontuação só rodaram no Postgres local, com scouts inseridos pelo teste; não com uma rodada real importada do Cartola durante os jogos.
- O draft só rodou contra o Postgres local: `realtime.send` real do Supabase (dono `supabase_realtime_admin` desde 07/2026; o papel da API precisa ter `EXECUTE`), a entrega dos eventos ao app pelo Realtime e o relógio através do pooler em modo transação não foram testados.
- Nada foi aplicado num banco do Supabase. As migrações e a RLS foram testadas num Postgres 16 local com as imitações de `auth` e `realtime`, não com os objetos reais do Supabase.
- A validação do JWT pelo JWKS (chaves assimétricas) não foi testada contra um projeto real; os testes usam o modo HS256.
- A sincronização não rodou contra a API real do Cartola (só com as fixtures).
- A conexão pelo pooler do Supabase (`?pgbouncer=true`, modo transação) não foi testada.

### Testar fora da temporada (modo replay)

Com a temporada encerrada, todas as rodadas já travaram e criar liga dá 409 `NO_OPEN_ROUND`. O modo replay transforma a temporada atual num calendário simulado, para testar o fluxo inteiro com rodadas passadas e os scouts reais delas. É só para desenvolvimento: desligado por padrão, e a API não sobe com `SEASON_REPLAY=true` e `NODE_ENV=production`. As rodadas são da temporada, não da liga, então o replay vale para todas as ligas do banco: use num banco de desenvolvimento.

1. No `.env`: `SEASON_REPLAY=true` e `SUPABASE_SERVICE_ROLE_KEY` preenchida. Suba a API (`npm run start:dev`).
2. Catálogo e scouts, se ainda não estão no banco: `POST /v1/internal/sync/catalog` e `npm run sync:rounds -- --from 1 --to 38`. Com o replay ligado, a sincronização não mexe em `locks_at`.
3. Reabra as rodadas: `POST /v1/internal/replay/reset` (ou `?from=10` para começar da 10). Elas voltam a `scheduled` sem horário de trava, e o app passa a ver a rodada 1 aberta.
4. No app: crie a liga, chame os amigos (ou contas de teste), faça o draft e escale.
5. Jogue uma rodada por vez: `POST /v1/internal/replay/advance`. A rodada trava (escalações congeladas, confrontos ao vivo) e, com os jogos já terminados no provedor, fecha com os scouts importados: substituição automática, classificação e, no fim da fase de liga, o mata-mata. Entre uma chamada e outra, a próxima rodada fica aberta para escalar. A resposta traz `warnings` se a rodada não tem scouts.

```bash
KEY=$(grep ^SUPABASE_SERVICE_ROLE_KEY .env | cut -d= -f2)
curl -X POST -H "Authorization: Bearer $KEY" localhost:3000/v1/internal/replay/reset
curl -X POST -H "Authorization: Bearer $KEY" localhost:3000/v1/internal/replay/advance
```

As duas rotas também estão no Swagger (`/docs`, grupo internal). `GET /v1/seasons/current` devolve `replay: true` para o app mostrar que o calendário é simulado. O `reset` recusa (409 `REPLAY_ROUNDS_PLAYED`) rodadas que alguma liga já jogou: apague essas ligas ou reabra a partir da rodada seguinte. Para voltar ao calendário real, desligue a variável e rode `POST /v1/internal/sync/catalog`: as rodadas reabertas ganham de novo o horário de trava e, como ele já passou, o relógio trava e fecha todas.

### Carregar os scouts da temporada

Com a API rodando e o catálogo já importado (`POST /v1/internal/sync/catalog`):

```bash
npm run sync:rounds                        # da rodada 1 até a atual
npm run sync:rounds -- --from 10 --to 20   # um intervalo
npm run sync:rounds -- --api https://...   # outra API (padrão: localhost:PORT)
```

O script lê `SUPABASE_SERVICE_ROLE_KEY` do `.env` e chama `POST /v1/internal/ingest/rounds/:n` uma rodada por vez, com uma nova tentativa em caso de erro e o progresso no terminal. É idempotente: rodar de novo só atualiza. No fim, lista as rodadas que falharam.
