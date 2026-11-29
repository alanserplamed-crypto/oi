import pg from 'pg';
import WebSocket from 'ws';
import { migrate } from '../src/migrate.js';
import { bootstrapAdmin, buildApp } from '../src/app.js';
import { createPool } from '../src/db.js';
import { loadConfig } from '../src/config.js';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://pp:pp_dev_only@localhost:5432/parental_platform_test';

export async function startServer() {
  const c = new pg.Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await migrate(TEST_DB, () => {});
  const cfg = loadConfig({ DATABASE_URL: TEST_DB, JWT_SECRET: "test-secret-test-secret-test-secret-0123", LOG_LEVEL: "silent", FILES_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"), FILES_DIR: "/tmp/pp-test-files", BOOTSTRAP_ADMIN_EMAIL: "root@lab.test", BOOTSTRAP_ADMIN_PASSWORD: "root-password-123", TURN_URLS: "turn:turn.lab.test:3478", TURN_SECRET: "turnsecret", MEDIA_RECONNECT_GRACE_SECONDS: "1" } as NodeJS.ProcessEnv);
  const db = createPool(TEST_DB);
  await bootstrapAdmin(db, cfg, () => {});
  const { app, hub, media } = await buildApp({ cfg, db, logger: false });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const addr = app.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const base = `http://127.0.0.1:${port}`;
  return {
    app, hub, media, db, cfg, base, wsUrl: `ws://127.0.0.1:${port}/v1/ws`,
    async stop() { await app.close(); await db.end(); },
  };
}

export async function api(base: string, method: string, path: string, opts: { token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** WebSocket client that buffers messages so tests can await specific ones. */
export class TestSocket {
  ws: WebSocket;
  private queue: any[] = [];
  private waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
  opened: Promise<void>;
  closed: Promise<{ code: number }>;
  constructor(url: string, token: string) {
    this.ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });
    this.opened = new Promise((res, rej) => { this.ws.once('open', () => res()); this.ws.once('unexpected-response', (_r, resp) => rej(new Error('http ' + resp.statusCode))); this.ws.once('error', rej); });
    this.closed = new Promise((res) => this.ws.once('close', (code) => res({ code })));
    this.ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      const i = this.waiters.findIndex((w) => w.pred(m));
      if (i >= 0) this.waiters.splice(i, 1)[0]!.resolve(m); else this.queue.push(m);
    });
  }
  next(pred: (m: any) => boolean, timeoutMs = 5000): Promise<any> {
    const i = this.queue.findIndex(pred);
    if (i >= 0) return Promise.resolve(this.queue.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timeout waiting for ws message')), timeoutMs);
      this.waiters.push({ pred, resolve: (m) => { clearTimeout(t); resolve(m); } });
    });
  }
  send(m: unknown) { this.ws.send(JSON.stringify(m)); }
  close() { this.ws.close(); }
}
