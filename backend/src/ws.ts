import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import type { Db } from './db.js';
import type { Hub } from './hub.js';
import { bearer, principalFor, requireUser, resolveDevice, resolveUser, type DevicePrincipal, type TokenService, type UserPrincipal } from './lib/auth.js';
import { randomToken, sha256 } from './lib/crypto.js';
import { unauthorized } from './lib/errors.js';
import type { MediaService } from './media.js';
import { flushPendingCommands, getPolicy, type Ctx } from './services.js';

const sid = z.string().uuid();
const deviceMsg = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('ack'), commandId: z.string().uuid() }),
  z.object({ type: z.literal('media_accept'), sessionId: sid, battery: z.number().int().min(0).max(100).nullable().optional() }),
  z.object({ type: z.literal('media_decline'), sessionId: sid, reason: z.string().max(200).optional() }),
  z.object({ type: z.literal('media_end'), sessionId: sid, reason: z.string().max(200).optional(), battery: z.number().int().min(0).max(100).nullable().optional(), error: z.string().max(500).optional(), postMortem: z.boolean().optional() }),
  z.object({ type: z.literal('media_state'), sessionId: sid, state: z.enum(['connecting', 'live', 'reconnecting', 'capture_paused']), cause: z.string().max(80).optional(),
    detail: z.record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean(), z.null()])).refine((o) => Object.keys(o).length <= 20).optional() }),
  z.object({ type: z.literal('media_resume'), sessionId: sid }),
  z.object({ type: z.literal('signal'), sessionId: sid, data: z.unknown() }),
]);
const viewerMsg = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('signal'), sessionId: sid, data: z.unknown() }),
]);

const HEARTBEAT_MS = 30_000;

/**
 * Realtime channel. Auth on upgrade:
 *  - apps/devices: `Authorization: Bearer <token>` header;
 *  - browsers: `?ticket=` from POST /v1/ws-ticket (single use, 60 s) because browsers can't set WS headers.
 */
export async function wsRoutes(app: FastifyInstance, { db, hub, tokens, media }: { db: Db; hub: Hub; tokens: TokenService; media: MediaService }) {
  const ctx: Ctx = { db, hub };

  app.post('/v1/ws-ticket', { preHandler: requireUser(db, tokens) }, async (req) => {
    const ticket = randomToken(24);
    await db.query(`INSERT INTO ws_tickets (ticket_hash, user_id, chain_id, expires_at) VALUES ($1,$2,$3, now() + interval '60 seconds')`, [sha256(ticket), req.user!.userId, req.user!.sessionChain]);
    await db.query('DELETE FROM ws_tickets WHERE expires_at < now()');
    return { ticket };
  });

  async function fromTicket(ticket: string): Promise<UserPrincipal | null> {
    const r = await db.query('DELETE FROM ws_tickets WHERE ticket_hash = $1 AND expires_at > now() RETURNING user_id, chain_id', [sha256(ticket)]);
    return r.rows[0] ? principalFor(db, r.rows[0].user_id, r.rows[0].chain_id) : null;
  }

  app.get('/v1/ws', {
    websocket: true,
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    preValidation: async (req) => {
      const t = bearer(req);
      const ticket = (req.query as { ticket?: string }).ticket;
      let principal: UserPrincipal | DevicePrincipal | null = null;
      if (t) principal = t.includes('.') ? await resolveUser(db, tokens, t) : await resolveDevice(db, t);
      else if (ticket) principal = await fromTicket(ticket);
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

    // Messages of one socket are handled strictly in order (e.g. media_state "reconnecting" then "live").
    let queue: Promise<void> = Promise.resolve();
    socket.on('message', (raw) => {
      let msg;
      try { msg = deviceMsg.parse(JSON.parse(raw.toString())); } catch { return socket.send(JSON.stringify({ type: 'error', error: 'bad_message' })); }
      const run = async () => {
        switch (msg.type) {
          case 'ping':
            socket.send(JSON.stringify({ type: 'pong', t: Date.now() }));
            await db.query('UPDATE devices SET last_seen_at = now() WHERE id = $1', [d.deviceId]);
            break;
          case 'ack':
            await db.query(`UPDATE commands SET status = 'delivered', delivered_at = coalesce(delivered_at, now()) WHERE id = $1 AND device_id = $2 AND status = 'pending'`, [msg.commandId, d.deviceId]);
            break;
          case 'media_accept': await media.onDeviceAccept(d, msg.sessionId, msg.battery ?? null); break;
          case 'media_decline': await media.onDeviceDecline(d, msg.sessionId, msg.reason ?? 'declined_on_device'); break;
          case 'media_end':
            if (msg.postMortem) await media.onDevicePostMortem(d, msg.sessionId, msg.reason ?? 'process_killed', msg.error);
            else await media.end(msg.sessionId, 'device', msg.reason ?? 'ended_on_device_notification', undefined, d.deviceId, msg.battery ?? null, msg.error);
            break;
          case 'media_state': app.log.debug({ sessionId: msg.sessionId, state: msg.state, cause: msg.cause }, 'device media_state'); await media.onDeviceState(d, msg.sessionId, msg.state, msg.cause, msg.detail ?? {}); break;
          case 'media_resume': await media.onDeviceResume(d, msg.sessionId); break;
          case 'signal': await media.signalFromDevice(d, msg.sessionId, msg.data); break;
        }
      };
      queue = queue.then(run).catch((e) => app.log.error(e, 'device ws message failed'));
    });
    socket.on('close', () => {
      const last = hub.removeDevice(d.deviceId, socket);
      if (!last) return;
      void db.query('UPDATE devices SET last_seen_at = now() WHERE id = $1', [d.deviceId]).catch(() => {});
      void media.onDeviceGone(d.deviceId).catch(() => {});
      hub.sendToFamily(d.familyId, { type: 'event', event: { kind: 'device_offline', deviceId: d.deviceId } });
    });
  }

  function onGuardian(socket: WebSocket, u: UserPrincipal) {
    for (const f of u.familyIds) hub.addGuardian(f, socket);
    hub.addUser(u.userId, socket);
    socket.send(JSON.stringify({ type: 'hello', role: u.role === 'user' ? 'guardian' : u.role, families: u.familyIds }));
    void media.onViewerBack(u.userId).catch((e) => app.log.error(e, 'viewer resume failed'));
    let queue: Promise<void> = Promise.resolve(); // keep SDP/ICE order per viewer socket
    socket.on('message', (raw) => {
      let msg;
      try { msg = viewerMsg.parse(JSON.parse(raw.toString())); } catch { return socket.send(JSON.stringify({ type: 'error', error: 'bad_message' })); }
      if (msg.type === 'ping') return socket.send(JSON.stringify({ type: 'pong', t: Date.now() }));
      const m = msg;
      queue = queue.then(() => media.signalFromViewer(u, m.sessionId, m.data)).then((ok) => {
        if (!ok) socket.send(JSON.stringify({ type: 'error', error: 'signal_rejected', sessionId: m.sessionId }));
      }).catch((e) => app.log.error(e, 'viewer signal failed'));
    });
    socket.on('close', () => {
      for (const f of u.familyIds) hub.removeGuardian(f, socket);
      if (hub.removeUser(u.userId, socket)) void media.onViewerGone(u.userId).catch((e) => app.log.error(e, 'viewer gone failed'));
    });
  }
}
