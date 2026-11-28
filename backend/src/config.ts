import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  PORT: z.coerce.number().int().default(8080),
  HOST: z.string().default('0.0.0.0'),
  CORS_ORIGINS: z.string().default(''),
  TRUST_PROXY: z.string().default('0'),
  RETENTION_LOCATION_DAYS: z.coerce.number().int().positive().default(30),
  RETENTION_USAGE_DAYS: z.coerce.number().int().positive().default(90),
  RETENTION_ALERT_DAYS: z.coerce.number().int().positive().default(90),
  RETENTION_AUDIT_DAYS: z.coerce.number().int().positive().default(365),
  LOG_LEVEL: z.string().default('info'),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new Error('Invalid configuration: ' + parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  return parsed.data;
}

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_DAYS = 30;
export const PAIRING_CODE_TTL_SECONDS = 10 * 60;
export const COMMAND_DEFAULT_TTL_SECONDS = 24 * 3600;
export const OFFLINE_ALERT_AFTER_MINUTES = 30;
