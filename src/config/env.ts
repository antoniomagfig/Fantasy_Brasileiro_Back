import { z } from 'zod';

/** Provedores de dados disponíveis. Novos adaptadores entram aqui. */
export const DATA_PROVIDERS = ['cartola'] as const;
export type DataProviderName = (typeof DATA_PROVIDERS)[number];

export const envSchema = z.object({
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
  // Supabase ainda não é usado; as variáveis já ficam reservadas.
  SUPABASE_URL: z.url().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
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
