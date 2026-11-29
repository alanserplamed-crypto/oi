import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import rateLimit from '@fastify/rate-limit';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';
import fstatic from '@fastify/static';
import argon2 from 'argon2';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { ZodError } from 'zod';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { Hub } from './hub.js';
import { TokenService } from './lib/auth.js';
import { HttpError } from './lib/errors.js';
import { parseAdminPolicy } from './lib/permissions.js';
import { authRoutes, ARGON } from './routes/auth.js';
import { guardianRoutes } from './routes/guardian.js';
import { deviceRoutes } from './routes/device.js';
import { adminRoutes } from './routes/admin.js';
import { MediaService, mediaRoutes } from './media.js';
import { FileVault, fileRoutes, logRoutes } from './files.js';
import { wsRoutes } from './ws.js';

export interface AppDeps { cfg: Config; db: Db; hub?: Hub; logger?: boolean | object }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', fileURLToPath(import.meta.url).includes('/dist/') ? '..' : '');

export async function buildApp({ cfg, db, hub = new Hub(), logger }: AppDeps): Promise<{ app: FastifyInstance; hub: Hub; media: MediaService }> {
  const app = Fastify({
    logger: logger ?? { level: cfg.LOG_LEVEL, redact: ['req.headers.authorization', 'req.body.password', 'req.body.refreshToken'] },
    trustProxy: cfg.TRUST_PROXY === '1',
    bodyLimit: 512 * 1024,
  });
  const tokens = new TokenService(cfg.JWT_SECRET);
  const media = new MediaService(db, hub, cfg);
  const vault = new FileVault(cfg);
  const policy = parseAdminPolicy(cfg);

  await app.register(helmet, {
    global: true,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:', 'https://tile.openstreetmap.org'],
        mediaSrc: ["'self'", 'blob:'],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        frameSrc: ["'self'", 'blob:'],
        objectSrc: ["'none'"],
      },
    },
  });
  const origins = cfg.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  if (origins.length) await app.register(cors, { origin: origins });
  await app.register(rateLimit, { max: 600, timeWindow: '1 minute' });
  await app.register(websocket, { options: { maxPayload: 256 * 1024 } });

  app.setErrorHandler((err, req, rep) => {
    if (err instanceof ZodError) return rep.code(400).send({ error: 'validation_error', issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    if (err instanceof HttpError) return rep.code(err.statusCode).send({ error: err.code, message: err.message !== err.code ? err.message : undefined });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return rep.code(status).send({ error: (err as { code?: string }).code ?? 'request_error', message: (err as Error).message });
    req.log.error(err);
    return rep.code(500).send({ error: 'internal_error' });
  });

  app.get('/health', async () => {
    await db.query('SELECT 1');
    return { ok: true };
  });

  await app.register(authRoutes, { db, tokens });
  await app.register(guardianRoutes, { db, tokens, hub });
  await app.register(deviceRoutes, { db, hub });
  await app.register(adminRoutes, { db, tokens, hub, policy, media });
  await app.register(mediaRoutes, { db, tokens, media, cfg });
  await app.register(fileRoutes, { db, tokens, hub, vault, cfg });
  await app.register(logRoutes, { db, tokens });
  await app.register(wsRoutes, { db, hub, tokens, media });

  // Web panels (family + admin), plain ES modules, no build step.
  await app.register(fstatic, { root: path.join(ROOT, 'web'), prefix: '/', index: 'index.html' });
  const require = createRequire(import.meta.url);
  await app.register(fstatic, { root: path.dirname(require.resolve('leaflet/dist/leaflet.js')), prefix: '/vendor/leaflet/', decorateReply: false });

  await app.register(fstatic, { root: path.dirname(require.resolve('qrcode-generator/qrcode.js')), prefix: '/vendor/qrcode/', decorateReply: false });

  await media.recoverAfterRestart();
  app.addHook('onClose', async () => hub.closeAll());
  return { app, hub, media };
}

/** Creates the first superadmin from env if none exists (idempotent). */
export async function bootstrapAdmin(db: Db, cfg: Config, log: (m: string) => void) {
  if (!cfg.BOOTSTRAP_ADMIN_EMAIL || !cfg.BOOTSTRAP_ADMIN_PASSWORD) return;
  const has = await db.query(`SELECT 1 FROM users WHERE role = 'superadmin' AND deleted_at IS NULL`);
  if (has.rowCount) return;
  const exists = await db.query('SELECT id FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL', [cfg.BOOTSTRAP_ADMIN_EMAIL]);
  if (exists.rows[0]) await db.query(`UPDATE users SET role = 'superadmin' WHERE id = $1`, [exists.rows[0].id]);
  else await db.query(`INSERT INTO users (email, password_hash, display_name, role) VALUES ($1,$2,'Superadmin','superadmin')`,
    [cfg.BOOTSTRAP_ADMIN_EMAIL, await argon2.hash(cfg.BOOTSTRAP_ADMIN_PASSWORD, ARGON)]);
  log(`superadmin bootstrapped: ${cfg.BOOTSTRAP_ADMIN_EMAIL}`);
}
