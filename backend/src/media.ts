import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Config } from './config.js';
import type { Db } from './db.js';
import type { Hub } from './hub.js';
import { audit } from './lib/audit.js';
import { assertFamily, requireUser, requireDevice, type DevicePrincipal, type TokenService, type UserPrincipal } from './lib/auth.js';
import { badRequest, conflict, notFound } from './lib/errors.js';

/**
 * Live media sessions (WebRTC). Rules enforced here and on the device:
 *  - every session must be ACCEPTED on the supervised device (no silent start);
 *  - the device shows a persistent notification with "Encerrar" plus the OS privacy indicator;
 *  - screen sharing additionally goes through Android's MediaProjection system dialog;
 *  - sessions expire if not accepted in 60 s and are capped at MEDIA_MAX_MINUTES.
 * The backend only relays signaling (SDP/ICE); media flows peer-to-peer or via TURN.
 */
export const MEDIA_KINDS = ['camera', 'microphone', 'screen'] as const;
const ACCEPT_TIMEOUT_MS = 60_000;
const LIVE = ['requested', 'accepted', 'active'];

export function iceServers(cfg: Config, identity: string) {
  const servers: { urls: string[]; username?: string; credential?: string }[] = [];
  const stun = cfg.STUN_URLS.split(',').map((s) => s.trim()).filter(Boolean);
  if (stun.length) servers.push({ urls: stun });
  const turn = cfg.TURN_URLS.split(',').map((s) => s.trim()).filter(Boolean);
  if (turn.length && cfg.TURN_SECRET) {
    // coturn "use-auth-secret": username = expiry:identity, credential = base64(HMAC-SHA1(secret, username))
    const username = `${Math.floor(Date.now() / 1000) + 3600}:${identity}`;
    servers.push({ urls: turn, username, credential: createHmac('sha1', cfg.TURN_SECRET).update(username).digest('base64') });
  }
  return servers;
}

export class MediaService {
  private timers = new Map<string, NodeJS.Timeout>();
  constructor(private db: Db, private hub: Hub, private cfg: Config) {}

  async get(id: string) {
    const r = await this.db.query('SELECT * FROM media_sessions WHERE id = $1', [id]);
    return r.rows[0] as { id: string; family_id: string; device_id: string; kind: string; status: string; requested_by: string | null; options: Record<string, unknown> } | undefined;
  }

  private notify(s: { id: string; family_id: string; requested_by: string | null }, payload: Record<string, unknown>) {
    const msg = { type: 'media', sessionId: s.id, ...payload };
    if (s.requested_by) this.hub.sendToUser(s.requested_by, msg);
    this.hub.sendToFamily(s.family_id, { type: 'event', event: { kind: 'media_session', sessionId: s.id, ...payload } });
  }

  async request(user: UserPrincipal, familyId: string, viaGrant: string | null, deviceId: string, kind: (typeof MEDIA_KINDS)[number], options: Record<string, unknown>) {
    const d = await this.db.query('SELECT id, platform, name FROM devices WHERE id = $1 AND family_id = $2 AND revoked_at IS NULL', [deviceId, familyId]);
    if (!d.rows[0]) throw notFound('device_not_found');
    if (d.rows[0].platform !== 'android') throw badRequest('unsupported_platform', 'live media is implemented on Android only');
    if (!this.hub.isDeviceOnline(deviceId)) throw conflict('device_offline');
    const busy = await this.db.query(`SELECT id FROM media_sessions WHERE device_id = $1 AND status = ANY($2)`, [deviceId, LIVE]);
    if (busy.rowCount) throw conflict('device_busy');
    const u = await this.db.query('SELECT display_name, role FROM users WHERE id = $1', [user.userId]);
    const r = await this.db.query(
      `INSERT INTO media_sessions (family_id, device_id, kind, options, requested_by, via_grant) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [familyId, deviceId, kind, JSON.stringify(options), user.userId, viaGrant]);
    const s = r.rows[0];
    await audit(this.db, { familyId, actorType: 'user', actorId: user.userId, viaGrant, action: `media.${kind}_requested`, target: deviceId, meta: { sessionId: s.id } });
    this.hub.sendToDevice(deviceId, {
      type: 'media_request',
      session: { id: s.id, kind, options, requestedBy: u.rows[0]?.display_name ?? 'Responsável', requestedByAdmin: !!viaGrant, maxMinutes: this.cfg.MEDIA_MAX_MINUTES,
                 iceServers: iceServers(this.cfg, `device:${deviceId}`) },
    });
    this.timers.set(s.id, setTimeout(() => void this.end(s.id, 'server', 'not_accepted_in_time', 'expired'), ACCEPT_TIMEOUT_MS));
    this.notify(s, { status: 'requested', kind });
    return s;
  }

  async onDeviceAccept(d: DevicePrincipal, id: string, battery: number | null) {
    const r = await this.db.query(`UPDATE media_sessions SET status = 'accepted', accepted_at = now(), battery_start = $3 WHERE id = $1 AND device_id = $2 AND status = 'requested' RETURNING *`, [id, d.deviceId, battery]);
    const s = r.rows[0];
    if (!s) return;
    clearTimeout(this.timers.get(id));
    this.timers.set(id, setTimeout(() => void this.end(id, 'server', 'max_duration'), this.cfg.MEDIA_MAX_MINUTES * 60_000));
    await audit(this.db, { familyId: d.familyId, actorType: 'device', actorId: d.deviceId, action: `media.${s.kind}_accepted`, target: id });
    // Viewer creates the offer once it sees 'accepted'.
    this.notify(s, { status: 'accepted', kind: s.kind });
  }

  async onDeviceDecline(d: DevicePrincipal, id: string, reason: string) {
    await this.end(id, 'device', reason || 'declined_on_device', 'declined', d.deviceId);
  }

  async end(id: string, by: 'viewer' | 'device' | 'server', reason: string, status: 'ended' | 'declined' | 'expired' | 'failed' = 'ended', deviceId?: string, battery?: number | null, error?: string) {
    const r = await this.db.query(
      `UPDATE media_sessions SET status = $2, ended_at = now(), ended_by = $3, end_reason = $4, battery_end = coalesce($6, battery_end), error = coalesce($7, error)
        WHERE id = $1 AND status = ANY($5) ${deviceId ? 'AND device_id = $8' : ''} RETURNING *`,
      deviceId ? [id, status, by, reason.slice(0, 200), LIVE, battery ?? null, error ?? null, deviceId] : [id, status, by, reason.slice(0, 200), LIVE, battery ?? null, error ?? null]);
    const s = r.rows[0];
    if (!s) return null;
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.hub.sendToDevice(s.device_id, { type: 'media_end', sessionId: id, reason });
    this.notify(s, { status, endedBy: by, reason });
    await audit(this.db, { familyId: s.family_id, actorType: by === 'device' ? 'device' : by === 'viewer' ? 'user' : 'system', action: `media.${s.kind}_${status}`, target: id, meta: { reason, by } });
    return s;
  }

  /** Relays SDP/ICE between the requesting viewer and the device. */
  async signalFromViewer(user: UserPrincipal, id: string, data: unknown) {
    const s = await this.get(id);
    if (!s || s.requested_by !== user.userId || !['accepted', 'active'].includes(s.status)) return false;
    if (!user.familyIds.includes(s.family_id)) return false;
    if (s.status === 'accepted') await this.db.query(`UPDATE media_sessions SET status = 'active' WHERE id = $1 AND status = 'accepted'`, [id]);
    return this.hub.sendToDevice(s.device_id, { type: 'signal', sessionId: id, data });
  }

  async signalFromDevice(d: DevicePrincipal, id: string, data: unknown) {
    const s = await this.get(id);
    if (!s || s.device_id !== d.deviceId || !s.requested_by || !LIVE.includes(s.status)) return false;
    return this.hub.sendToUser(s.requested_by, { type: 'signal', sessionId: id, data });
  }

  async stats(source: 'viewer' | 'device', id: string, familyId: string, stats: Record<string, unknown>) {
    await this.db.query(`UPDATE media_sessions SET stats = stats || jsonb_build_object($3::text, $4::jsonb) WHERE id = $1 AND family_id = $2`,
      [id, familyId, source, JSON.stringify({ ...stats, at: new Date().toISOString() })]);
    if (source === 'device') {
      const s = await this.get(id);
      if (s?.requested_by) this.hub.sendToUser(s.requested_by, { type: 'media_stats', sessionId: id, stats });
    }
  }

  /** Device disconnected: any live session is over. */
  async onDeviceGone(deviceId: string) {
    const r = await this.db.query(`SELECT id FROM media_sessions WHERE device_id = $1 AND status = ANY($2)`, [deviceId, LIVE]);
    for (const row of r.rows) await this.end(row.id, 'server', 'device_disconnected', 'failed');
  }
}

const statsBody = z.record(z.string().max(40), z.union([z.number(), z.string().max(200), z.boolean(), z.null()])).refine((o) => Object.keys(o).length <= 40);

export async function mediaRoutes(app: FastifyInstance, { db, tokens, media, cfg }: { db: Db; tokens: TokenService; media: MediaService; cfg: Config }) {
  const uuid = z.string().uuid();
  const user = requireUser(db, tokens);

  app.get('/v1/rtc/config', { preHandler: user }, async (req) => ({ iceServers: iceServers(cfg, `user:${req.user!.userId}`) }));

  app.post<{ Params: { fid: string; did: string } }>('/v1/families/:fid/devices/:did/media-sessions', { preHandler: user, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, rep) => {
    const fid = uuid.parse(req.params.fid), did = uuid.parse(req.params.did);
    const { viaGrant } = assertFamily(req.user, fid, 'media');
    const b = z.object({ kind: z.enum(MEDIA_KINDS), options: z.object({ facing: z.enum(['front', 'back']).optional(), withAudio: z.boolean().optional(), maxWidth: z.number().int().min(160).max(1920).optional(), fps: z.number().int().min(1).max(30).optional() }).default({}) }).parse(req.body);
    const s = await media.request(req.user!, fid, viaGrant, did, b.kind, b.options);
    rep.code(201);
    return { id: s.id, status: s.status, kind: s.kind, iceServers: iceServers(cfg, `user:${req.user!.userId}`) };
  });

  app.get<{ Params: { fid: string } }>('/v1/families/:fid/media-sessions', { preHandler: user }, async (req) => {
    const fid = uuid.parse(req.params.fid);
    assertFamily(req.user, fid, 'read');
    const r = await db.query(
      `SELECT m.id, m.device_id AS "deviceId", m.kind, m.status, m.created_at AS "createdAt", m.accepted_at AS "acceptedAt", m.ended_at AS "endedAt",
              m.end_reason AS "endReason", m.ended_by AS "endedBy", m.battery_start AS "batteryStart", m.battery_end AS "batteryEnd", m.stats, m.error,
              u.display_name AS "requestedBy", m.via_grant IS NOT NULL AS "byAdmin"
         FROM media_sessions m LEFT JOIN users u ON u.id = m.requested_by WHERE m.family_id = $1 ORDER BY m.created_at DESC LIMIT 100`, [fid]);
    return { sessions: r.rows };
  });

  app.post<{ Params: { fid: string; id: string } }>('/v1/families/:fid/media-sessions/:id/end', { preHandler: user }, async (req, rep) => {
    const fid = uuid.parse(req.params.fid), id = uuid.parse(req.params.id);
    assertFamily(req.user, fid, 'media');
    const s = await media.get(id);
    if (!s || s.family_id !== fid) throw notFound();
    await media.end(id, 'viewer', z.object({ reason: z.string().max(200).default('ended_by_viewer') }).parse(req.body ?? {}).reason);
    rep.code(204);
  });

  app.post<{ Params: { fid: string; id: string } }>('/v1/families/:fid/media-sessions/:id/stats', { preHandler: user }, async (req, rep) => {
    const fid = uuid.parse(req.params.fid), id = uuid.parse(req.params.id);
    assertFamily(req.user, fid, 'media');
    await media.stats('viewer', id, fid, statsBody.parse(req.body));
    rep.code(204);
  });

  app.post<{ Params: { id: string } }>('/v1/device/media-sessions/:id/stats', { preHandler: requireDevice(db) }, async (req, rep) => {
    await media.stats('device', uuid.parse(req.params.id), req.device!.familyId, statsBody.parse(req.body));
    rep.code(204);
  });
}
