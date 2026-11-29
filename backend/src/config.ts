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
  /** Optional bootstrap of the first superadmin (created on startup if no superadmin exists). */
  BOOTSTRAP_ADMIN_EMAIL: z.string().email().optional(),
  BOOTSTRAP_ADMIN_PASSWORD: z.string().min(12).optional(),
  ADMIN_DEFAULT_PERMISSIONS: z.string().default('families.read,families.write,family.access'),
  /** Lab phase: admins may test every family feature. Tighten before commercial launch. */
  ADMIN_GRANT_ALLOWED_SCOPES: z.string().default('read,control,media,files'),
  ADMIN_GRANT_MAX_MINUTES: z.coerce.number().int().min(5).max(1440).default(240),
  /** 32-byte key, base64. Wraps per-file keys of shared files (AES-256-GCM). */
  FILES_MASTER_KEY: z.string().refine((k) => Buffer.from(k, 'base64').length === 32, 'FILES_MASTER_KEY must be 32 bytes base64'),
  FILES_DIR: z.string().default('./data/files'),
  FILES_MAX_MB: z.coerce.number().int().min(1).max(500).default(50),
  /** STUN/TURN for WebRTC. TURN uses coturn's REST "use-auth-secret" scheme. */
  STUN_URLS: z.string().default('stun:stun.l.google.com:19302'),
  TURN_URLS: z.string().default(''),
  TURN_SECRET: z.string().default(''),
  MEDIA_MAX_MINUTES: z.coerce.number().int().min(1).max(240).default(30),
  /** How long a live session may stay interrupted (device/viewer offline, WebRTC reconnecting) before it is ended. */
  MEDIA_RECONNECT_GRACE_SECONDS: z.coerce.number().int().min(1).max(600).default(60),
  RETENTION_DEVICE_LOG_DAYS: z.coerce.number().int().positive().default(14),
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
