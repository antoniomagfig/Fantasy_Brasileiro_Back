import { z } from 'zod';

/** Provedores de dados disponíveis. Novos adaptadores entram aqui. */
export const DATA_PROVIDERS = ['cartola'] as const;
export type DataProviderName = (typeof DATA_PROVIDERS)[number];

const postgresUrl = z
  .string()
  .regex(/^postgres(ql)?:\/\//, 'deve começar com postgresql://');

export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production'])
      .default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    SWAGGER_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    DATA_PROVIDER: z.enum(DATA_PROVIDERS).default('cartola'),
    CARTOLA_BASE_URL: z.url().default('https://api.cartola.globo.com'),
    CARTOLA_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
    /**
     * Conexão direta com o Postgres do Supabase (string do pooler). O NestJS
     * grava por aqui, ignorando a RLS. Sem ela, as rotas que usam o banco
     * respondem 503.
     */
    DATABASE_URL: postgresUrl.optional(),
    /** Pooler em modo sessão: só a CLI do Prisma usa (prisma.config.ts). */
    DIRECT_URL: postgresUrl.optional(),
    DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
    /** Projeto Supabase: emissor do JWT e JWKS em /auth/v1/.well-known/jwks.json. */
    SUPABASE_URL: z.url().optional(),
    /** Segredo HS256 legado do JWT. Se existir, é usado no lugar do JWKS. */
    SUPABASE_JWT_SECRET: z.string().min(16).optional(),
    /** Chave de serviço: autoriza as rotas /v1/internal (Bearer). */
    SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
    /**
     * Admins da plataforma: ids de usuário (auth.users.id, o mesmo
     * profile.id de GET /v1/me) separados por vírgula. Só eles abrem e
     * fecham o mercado de todas as ligas. Vazio = ninguém.
     */
    ADMIN_USER_IDS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((id) => id.trim().toLowerCase())
          .filter(Boolean),
      )
      .pipe(z.array(z.uuid())),
    /**
     * Intervalo do relógio do draft (escolha automática e início agendado).
     * 0 desliga, por exemplo numa instância que só serve leitura.
     */
    DRAFT_CLOCK_MS: z.coerce.number().int().min(0).default(1000),
    /**
     * Intervalo do relógio das rodadas (trava da escalação, fechamento e fim
     * da janela de correção). 0 desliga.
     */
    ROUNDS_CLOCK_MS: z.coerce.number().int().min(0).default(30000),
    /**
     * Intervalo do envio de notificações push (fila push_outbox → Expo).
     * 0 desliga o envio; os eventos continuam enfileirando.
     */
    PUSH_CLOCK_MS: z.coerce.number().int().min(0).default(2000),
    /** Lembrete de escalação: minutos antes da trava da rodada. 0 desliga. */
    PUSH_LINEUP_REMINDER_MINUTES: z.coerce
      .number()
      .int()
      .min(0)
      .max(48 * 60)
      .default(180),
    /** Só se o projeto da Expo ligar o "enhanced push security". */
    EXPO_ACCESS_TOKEN: z.string().min(1).optional(),
    // Cron da sincronização com o provedor, ex.: "0 0 */6 * * *". Vazio = desligada.
    SYNC_CRON: z.string().min(1).optional(),
    /**
     * Modo replay (só desenvolvimento e teste): a temporada atual vira um
     * calendário simulado. As rotas /v1/internal/replay reabrem as rodadas
     * e as jogam uma a uma com os scouts já importados, e a sincronização
     * deixa de mexer em locks_at. Proibido com NODE_ENV=production.
     */
    SEASON_REPLAY: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
  })
  .refine((env) => !(env.SEASON_REPLAY && env.NODE_ENV === 'production'), {
    path: ['SEASON_REPLAY'],
    message: 'o modo replay não pode ser ligado com NODE_ENV=production',
  });

export type Env = z.infer<typeof envSchema>;

/** Usado pelo ConfigModule: falha na subida se alguma variável for inválida. */
export function validateEnv(raw: Record<string, unknown>): Env {
  // Variáveis vazias no .env contam como ausentes.
  const cleaned = Object.fromEntries(
    Object.entries(raw).filter(([, v]) => v !== ''),
  );
  const result = envSchema.safeParse(cleaned);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Variáveis de ambiente inválidas:\n${issues}`);
  }
  return result.data;
}
