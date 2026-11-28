import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { migrate } from './migrate.js';
import { bootstrapAdmin, buildApp } from './app.js';
import { checkOfflineDevices, runRetention } from './maintenance.js';

const cfg = loadConfig();
const db = createPool(cfg.DATABASE_URL);
await migrate(cfg.DATABASE_URL, (m) => console.log(m));
await bootstrapAdmin(db, cfg, (m) => console.log(m));
const { app, hub } = await buildApp({ cfg, db });

const timers = [
  setInterval(() => checkOfflineDevices(db, hub).catch((e) => app.log.error(e)), 60_000),
  setInterval(() => runRetention(db, cfg).then((r) => app.log.info({ retention: r }, 'retention')).catch((e) => app.log.error(e)), 6 * 3600_000),
];

await app.listen({ port: cfg.PORT, host: cfg.HOST });

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    timers.forEach(clearInterval);
    await app.close();
    await db.end();
    process.exit(0);
  });
}
