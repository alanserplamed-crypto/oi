import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import rateLimit from '@fastify/rate-limit';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';
import { ZodError } from 'zod';
import type { Config } from './config.js';
import type { Db } from './db.js';
import { Hub } from './hub.js';
import { TokenService } from './lib/auth.js';
import { HttpError } from './lib/errors.js';
import { authRoutes } from './routes/auth.js';
import { guardianRoutes } from './routes/guardian.js';
import { deviceRoutes } from './routes/device.js';
import { wsRoutes } from './ws.js';

export interface AppDeps { cfg: Config; db: Db; hub?: Hub; logger?: boolean | object }

export async function buildApp({ cfg, db, hub = new Hub(), logger }: AppDeps): Promise<{ app: FastifyInstance; hub: Hub }> {
  const app = Fastify({
    logger: logger ?? { level: cfg.LOG_LEVEL, redact: ['req.headers.authorization', 'req.body.password', 'req.body.refreshToken'] },
    trustProxy: cfg.TRUST_PROXY === '1',
    bodyLimit: 512 * 1024,
  });
  const tokens = new TokenService(cfg.JWT_SECRET);

  await app.register(helmet, { global: true });
  const origins = cfg.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  if (origins.length) await app.register(cors, { origin: origins });
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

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
  await app.register(wsRoutes, { db, hub, tokens });

  app.addHook('onClose', async () => hub.closeAll());
  return { app, hub };
}
