import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import type { Db } from './db.js';
import type { Hub } from './hub.js';
import { bearer, resolveDevice, resolveUser, type DevicePrincipal, type TokenService, type UserPrincipal } from './lib/auth.js';
import { unauthorized } from './lib/errors.js';
import { flushPendingCommands, getPolicy, type Ctx } from './services.js';

const deviceMsg = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('ack'), commandId: z.string().uuid() }),
]);

const HEARTBEAT_MS = 30_000;

/**
 * Realtime channel. Auth: `Authorization: Bearer <token>` on the upgrade request.
 * Device tokens are opaque; guardian tokens are JWTs.
 */
export async function wsRoutes(app: FastifyInstance, { db, hub, tokens }: { db: Db; hub: Hub; tokens: TokenService }) {
  const ctx: Ctx = { db, hub };

  app.get('/v1/ws', {
    websocket: true,
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    preValidation: async (req) => {
      const t = bearer(req);
      if (!t) throw unauthorized();
      const principal = t.includes('.') ? await resolveUser(db, tokens, t) : await resolveDevice(db, t);
      if (!principal) throw unauthorized('invalid_token');
      (req as unknown as { principal: UserPrincipal | DevicePrincipal }).principal = principal;
    },
  }, (socket: WebSocket, req) => {
    const p = (req as unknown as { principal: UserPrincipal | DevicePrincipal }).principal;
    let alive = true;
    socket.on('pong', () => { alive = true; });
    const hb = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, HEARTBEAT_MS);
    socket.on('close', () => clearInterval(hb));

    if (p.kind === 'device') onDevice(socket, p);
    else onGuardian(socket, p);
  });

  function onDevice(socket: WebSocket, d: DevicePrincipal) {
    hub.addDevice(d.deviceId, socket);
    void (async () => {
      await db.query('UPDATE devices SET last_seen_at = now(), offline_alerted_at = NULL WHERE id = $1', [d.deviceId]);
      socket.send(JSON.stringify({ type: 'hello', role: 'device', deviceId: d.deviceId, policy: await getPolicy(db, d.childId) }));
      hub.sendToFamily(d.familyId, { type: 'event', event: { kind: 'device_online', deviceId: d.deviceId } });
      await flushPendingCommands(ctx, d.deviceId);
    })().catch((e) => app.log.error(e, 'device ws init failed'));

    socket.on('message', (raw) => {
      let msg;
      try { msg = deviceMsg.parse(JSON.parse(raw.toString())); } catch { return socket.send(JSON.stringify({ type: 'error', error: 'bad_message' })); }
      if (msg.type === 'ping') {
        socket.send(JSON.stringify({ type: 'pong', t: Date.now() }));
        void db.query('UPDATE devices SET last_seen_at = now() WHERE id = $1', [d.deviceId]);
      } else if (msg.type === 'ack') {
        void db.query(`UPDATE commands SET status = 'delivered', delivered_at = coalesce(delivered_at, now()) WHERE id = $1 AND device_id = $2 AND status = 'pending'`, [msg.commandId, d.deviceId]);
      }
    });
    socket.on('close', () => {
      const last = hub.removeDevice(d.deviceId, socket);
      if (!last) return;
      void db.query('UPDATE devices SET last_seen_at = now() WHERE id = $1', [d.deviceId]).catch(() => {});
      hub.sendToFamily(d.familyId, { type: 'event', event: { kind: 'device_offline', deviceId: d.deviceId } });
    });
  }

  function onGuardian(socket: WebSocket, u: UserPrincipal) {
    for (const f of u.familyIds) hub.addGuardian(f, socket);
    socket.send(JSON.stringify({ type: 'hello', role: 'guardian', families: u.familyIds }));
    socket.on('message', (raw) => {
      // Guardians use REST for mutations; only keepalive here.
      if (raw.toString() === '{"type":"ping"}') socket.send(JSON.stringify({ type: 'pong', t: Date.now() }));
    });
    socket.on('close', () => { for (const f of u.familyIds) hub.removeGuardian(f, socket); });
  }
}
