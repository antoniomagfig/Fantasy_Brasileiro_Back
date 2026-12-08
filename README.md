# Fantasy Brasileirão — API

Backend do fantasy com draft do Brasileirão. NestJS 12 (ESM), Swagger, Vitest e oxlint.

Ainda não tem banco, ligas nem draft: por enquanto só a base do projeto e o módulo de dados de futebol.

## Como rodar

Requer Node 22 ou mais novo (recomendado 24).

```bash
npm install
cp .env.example .env   # opcional: todas as variáveis têm padrão
npm run start:dev      # http://localhost:3000
```

- Swagger: http://localhost:3000/docs (JSON em `/docs-json`, para gerar o cliente do app)
- Saúde: `GET /health`

| Comando                           | O que faz                                  |
| --------------------------------- | ------------------------------------------ |
| `npm test`                        | testes unitários                           |
| `npm run test:e2e`                | testes de ponta a ponta (Cartola simulado) |
| `npm run lint`                    | oxlint                                     |
| `npm run format` / `format:check` | Prettier                                   |
| `npm run typecheck`               | TypeScript sem gerar arquivos              |
| `npm run build` / `start:prod`    | build e execução em produção               |

O CI (GitHub Actions) roda formatação, lint, tipos, testes e build em todo PR.

## Variáveis de ambiente

Ver [.env.example](.env.example). São validadas com Zod na subida; valor inválido derruba o app com mensagem dizendo qual variável está errada.

| Variável                                    | Padrão                          | Uso                          |
| ------------------------------------------- | ------------------------------- | ---------------------------- |
| `PORT`                                      | `3000`                          | porta HTTP                   |
| `SWAGGER_ENABLED`                           | `true`                          | liga o `/docs`               |
| `DATA_PROVIDER`                             | `cartola`                       | provedor de dados de futebol |
| `CARTOLA_BASE_URL`                          | `https://api.cartola.globo.com` | URL da API do Cartola        |
| `CARTOLA_TIMEOUT_MS`                        | `10000`                         | timeout por requisição       |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | —                               | reservadas, ainda não usadas |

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
