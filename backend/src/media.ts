import { createHmac } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Config } from './config.js';
import type { Db } from './db.js';
import type { Hub } from './hub.js';
import { audit } from './lib/audit.js';
import { assertFamily, requireUser, requireDevice, type DevicePrincipal, type TokenService, type UserPrincipal } from './lib/auth.js';
import { badRequest, conflict, notFound } from './lib/errors.js';
import { classify, INTERRUPTION_LABELS, statusFor } from './mediaReasons.js';
import { createAlert } from './services.js';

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
const LIVE = ['requested', 'accepted', 'active', 'interrupted'];
const CONNECTED = ['accepted', 'active', 'interrupted'];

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

type Slot = 'device_link' | 'viewer_link' | 'media';
type Row = { id: string; family_id: string; device_id: string; kind: string; status: string; requested_by: string | null; via_grant: string | null; options: Record<string, unknown>;
  accepted_at: Date | null; live_at: Date | null; end_reason: string | null; end_category: string | null; interrupted_at: Date | null };

/** Interruption cause -> end reason when the grace period runs out. */
function reasonForCause(cause: string) {
  if (cause === 'device_disconnected' || cause === 'viewer_disconnected') return cause;
  if (cause.startsWith('camera_')) return `camera_unavailable:${cause}`;
  if (cause === 'captured_app_hidden') return 'capture_lost:captured_app_hidden';
  return `reconnect_timeout:${cause}`;
}

export class MediaService {
  private timers = new Map<string, NodeJS.Timeout>();   // accept timeout / max duration
  private graces = new Map<string, NodeJS.Timeout>();   // reconnection grace while interrupted
  private causes = new Map<string, Map<Slot, string>>(); // active interruption causes per session
  constructor(private db: Db, private hub: Hub, private cfg: Config) {}

  async get(id: string) {
    const r = await this.db.query('SELECT * FROM media_sessions WHERE id = $1', [id]);
    return r.rows[0] as Row | undefined;
  }

  private async event(id: string, type: string, source: 'viewer' | 'device' | 'server', detail: Record<string, unknown> = {}) {
    await this.db.query('INSERT INTO media_session_events (session_id, type, source, detail) VALUES ($1,$2,$3,$4)', [id, type, source, JSON.stringify(detail)]);
  }

  private notify(s: { id: string; family_id: string; requested_by: string | null; kind?: string; device_id?: string }, payload: Record<string, unknown>) {
    const msg = { type: 'media', sessionId: s.id, kind: s.kind, deviceId: s.device_id, ...payload };
    if (s.requested_by) this.hub.sendToUser(s.requested_by, msg);
    this.hub.sendToFamily(s.family_id, { type: 'event', event: { kind: 'media_session', sessionId: s.id, mediaKind: s.kind, deviceId: s.device_id, ...payload } });
  }

  /** Sessions left live by a previous process can't be resumed (timers and signaling are in memory). */
  async recoverAfterRestart() {
    const r = await this.db.query(
      `UPDATE media_sessions SET status = 'failed', ended_at = now(), ended_by = 'server', end_reason = 'server_restarted', end_category = 'error', interrupted_at = NULL
        WHERE status = ANY($1) RETURNING id`, [LIVE]);
    for (const row of r.rows) await this.event(row.id, 'ended', 'server', { reason: 'server_restarted', category: 'error' });
    return r.rowCount ?? 0;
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
    await this.event(s.id, 'requested', 'viewer', { kind, options, byAdmin: !!viaGrant });
    this.hub.sendToDevice(deviceId, {
      type: 'media_request',
      session: { id: s.id, kind, options, requestedBy: u.rows[0]?.display_name ?? 'Responsável', requestedByAdmin: !!viaGrant, maxMinutes: this.cfg.MEDIA_MAX_MINUTES,
                 reconnectGraceSeconds: this.cfg.MEDIA_RECONNECT_GRACE_SECONDS, iceServers: iceServers(this.cfg, `device:${deviceId}`) },
    });
    this.timers.set(s.id, setTimeout(() => void this.end(s.id, 'server', 'not_accepted_in_time', 'expired'), ACCEPT_TIMEOUT_MS));
    this.notify(s, { status: 'requested' });
    return s;
  }

  async onDeviceAccept(d: DevicePrincipal, id: string, battery: number | null) {
    const r = await this.db.query(`UPDATE media_sessions SET status = 'accepted', accepted_at = now(), battery_start = $3 WHERE id = $1 AND device_id = $2 AND status = 'requested' RETURNING *`, [id, d.deviceId, battery]);
    const s = r.rows[0];
    if (!s) return;
    clearTimeout(this.timers.get(id));
    this.timers.set(id, setTimeout(() => void this.end(id, 'server', 'max_duration'), this.cfg.MEDIA_MAX_MINUTES * 60_000));
    await audit(this.db, { familyId: d.familyId, actorType: 'device', actorId: d.deviceId, action: `media.${s.kind}_accepted`, target: id });
    await this.event(id, 'accepted', 'device', { battery });
    // Viewer creates the offer once it sees 'accepted'.
    this.notify(s, { status: 'accepted' });
  }

  async onDeviceDecline(d: DevicePrincipal, id: string, reason: string) {
    await this.end(id, 'device', reason || 'declined_on_device', 'declined', d.deviceId);
  }

  async end(id: string, by: 'viewer' | 'device' | 'server', reason: string, status?: 'ended' | 'declined' | 'expired' | 'failed', deviceId?: string, battery?: number | null, error?: string) {
    const { category, label } = classify(reason);
    const final = status ?? statusFor(category);
    const params: unknown[] = [id, final, by, reason.slice(0, 200), LIVE, battery ?? null, error ?? null, category];
    if (deviceId) params.push(deviceId);
    const r = await this.db.query(
      `UPDATE media_sessions SET status = $2, ended_at = now(), ended_by = $3, end_reason = $4, battery_end = coalesce($6, battery_end), error = coalesce($7, error), end_category = $8,
              interrupted_ms = interrupted_ms + CASE WHEN interrupted_at IS NULL THEN 0 ELSE (extract(epoch FROM now() - interrupted_at) * 1000)::bigint END, interrupted_at = NULL
        WHERE id = $1 AND status = ANY($5) ${deviceId ? 'AND device_id = $9' : ''} RETURNING *`, params);
    const s = r.rows[0];
    if (!s) return null;
    for (const m of [this.timers, this.graces]) { clearTimeout(m.get(id)); m.delete(id); }
    this.causes.delete(id);
    this.hub.sendToDevice(s.device_id, { type: 'media_end', sessionId: id, reason });
    await this.event(id, 'ended', by, { reason, category, status: final, ...(error ? { error } : {}) });
    this.notify(s, { status: final, endedBy: by, reason, category, label });
    await audit(this.db, { familyId: s.family_id, actorType: by === 'device' ? 'device' : by === 'viewer' ? 'user' : 'system', action: `media.${s.kind}_${final}`, target: id, meta: { reason, by, category } });
    // Persistent alert for every stop the guardian didn't cause, once the session had been accepted.
    if (by !== 'viewer' && s.accepted_at) {
      await createAlert({ db: this.db, hub: this.hub }, { familyId: s.family_id, deviceId: s.device_id, type: 'media_stopped',
        payload: { sessionId: id, kind: s.kind, reason, category, label, endedBy: by } }).catch(() => {});
    }
    return s;
  }

  /** Marks the session interrupted (if it isn't already) and starts the reconnection grace period. */
  async interrupt(id: string, slot: Slot, cause: string, source: 'viewer' | 'device' | 'server') {
    const set = this.causes.get(id) ?? new Map<Slot, string>();
    const had = set.get(slot);
    set.set(slot, cause);
    this.causes.set(id, set);
    const r = await this.db.query(
      `UPDATE media_sessions SET status = 'interrupted', interrupted_at = now(), interruption_cause = $2, interruptions = interruptions + 1
        WHERE id = $1 AND status IN ('accepted','active') RETURNING *`, [id, cause]);
    let s: Row | undefined = r.rows[0];
    if (s) {
      const graceS = this.cfg.MEDIA_RECONNECT_GRACE_SECONDS;
      this.graces.set(id, setTimeout(() => {
        const first = [...(this.causes.get(id)?.values() ?? [cause])][0] ?? cause;
        void this.end(id, 'server', reasonForCause(first));
      }, graceS * 1000));
      await this.event(id, 'interrupted', source, { cause, slot, graceSeconds: graceS });
    } else {
      s = await this.get(id);
      if (!s || s.status !== 'interrupted') { set.delete(slot); return; }
      if (had === cause) return;
      await this.db.query('UPDATE media_sessions SET interruption_cause = $2 WHERE id = $1', [id, cause]);
      await this.event(id, 'interruption_cause', source, { cause, slot });
    }
    this.notify(s, { status: 'interrupted', cause, causeLabel: INTERRUPTION_LABELS[cause] ?? cause, graceSeconds: this.cfg.MEDIA_RECONNECT_GRACE_SECONDS });
  }

  /** Clears one interruption cause; when none remain the session is live again. */
  async resolve(id: string, slot: Slot, source: 'viewer' | 'device' | 'server') {
    const set = this.causes.get(id);
    if (!set?.delete(slot)) return;
    if (set.size) {
      const next = [...set.values()][0]!;
      await this.db.query(`UPDATE media_sessions SET interruption_cause = $2 WHERE id = $1 AND status = 'interrupted'`, [id, next]);
      return;
    }
    this.causes.delete(id);
    const r = await this.db.query(
      `UPDATE media_sessions SET status = CASE WHEN live_at IS NULL THEN 'accepted' ELSE 'active' END, interruption_cause = NULL, interrupted_at = NULL,
              interrupted_ms = interrupted_ms + (extract(epoch FROM now() - interrupted_at) * 1000)::bigint
        WHERE id = $1 AND status = 'interrupted' RETURNING *`, [id]);
    const s = r.rows[0];
    if (!s) return;
    clearTimeout(this.graces.get(id)); this.graces.delete(id);
    await this.event(id, 'resumed', source, { slot });
    this.notify(s, { status: s.status, resumed: true });
  }

  /** Device-reported media state: live | connecting | reconnecting | capture_paused (+ cause). */
  async onDeviceState(d: DevicePrincipal, id: string, state: string, cause: string | undefined, detail: Record<string, unknown>) {
    const s = await this.get(id);
    if (!s || s.device_id !== d.deviceId || !LIVE.includes(s.status)) return;
    await this.db.query(`UPDATE media_sessions SET live_state = $2 WHERE id = $1`, [id, JSON.stringify({ state, cause: cause ?? null, ...detail, at: new Date().toISOString() })]);
    if (s.requested_by) this.hub.sendToUser(s.requested_by, { type: 'media_state', sessionId: id, state, cause: cause ?? null, causeLabel: cause ? INTERRUPTION_LABELS[cause] ?? cause : null, ...detail });
    if (state === 'live') {
      const a = await this.db.query(`UPDATE media_sessions SET status = 'active', live_at = now() WHERE id = $1 AND status = 'accepted' AND live_at IS NULL RETURNING *`, [id]);
      if (a.rows[0]) { await this.event(id, 'live', 'device', detail); this.notify(a.rows[0], { status: 'active' }); }
      await this.resolve(id, 'media', 'device');
    } else if ((state === 'reconnecting' || state === 'capture_paused') && (s.live_at || s.status === 'interrupted')) {
      await this.interrupt(id, 'media', cause ?? state, 'device');
    }
  }

  /** Device reconnected its realtime channel and still holds the session. */
  async onDeviceResume(d: DevicePrincipal, id: string) {
    const s = await this.get(id);
    if (!s || s.device_id !== d.deviceId) { this.hub.sendToDevice(d.deviceId, { type: 'media_end', sessionId: id, reason: 'unknown_session' }); return; }
    if (!LIVE.includes(s.status)) { this.hub.sendToDevice(d.deviceId, { type: 'media_end', sessionId: id, reason: s.end_reason ?? 'ended' }); return; }
    await this.event(id, 'device_resumed', 'device');
    this.hub.sendToDevice(d.deviceId, { type: 'media_resumed', sessionId: id, iceServers: iceServers(this.cfg, `device:${d.deviceId}`) });
    await this.resolve(id, 'device_link', 'device');
    // Lets the viewer renegotiate if its peer connection didn't survive.
    if (s.requested_by) this.hub.sendToUser(s.requested_by, { type: 'media_state', sessionId: id, state: 'device_resumed', cause: null });
  }

  /** Device tells us what happened to a session it lost (e.g. the OS killed the app). */
  async onDevicePostMortem(d: DevicePrincipal, id: string, reason: string, error?: string) {
    const s = await this.get(id);
    if (!s || s.device_id !== d.deviceId) return;
    if (LIVE.includes(s.status)) { await this.end(id, 'device', reason, undefined, d.deviceId, null, error); return; }
    // Already ended by the server (grace ran out): refine the generic network reason with the real cause.
    if (s.end_reason && /^(device_disconnected|signaling_lost|reconnect_timeout)/.test(s.end_reason)) {
      const { category, label } = classify(reason);
      await this.db.query(`UPDATE media_sessions SET end_reason = $2, end_category = $3, status = $4, error = coalesce($5, error) WHERE id = $1`,
        [id, reason.slice(0, 200), category, statusFor(category), error ?? `server saw: ${s.end_reason}`]);
      await this.event(id, 'post_mortem', 'device', { reason, category, previous: s.end_reason, ...(error ? { error } : {}) });
      this.notify(s, { status: statusFor(category), endedBy: 'device', reason, category, label, postMortem: true });
    }
  }

  /** Relays SDP/ICE between the requesting viewer and the device. */
  async signalFromViewer(user: UserPrincipal, id: string, data: unknown) {
    const s = await this.get(id);
    if (!s || s.requested_by !== user.userId || !CONNECTED.includes(s.status)) return false;
    if (!user.familyIds.includes(s.family_id)) return false;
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

  /** Device's last realtime socket closed: not-yet-accepted requests end; live sessions get a reconnection grace period. */
  async onDeviceGone(deviceId: string) {
    const r = await this.db.query(
      `SELECT m.id, m.status, d.revoked_at FROM media_sessions m JOIN devices d ON d.id = m.device_id WHERE m.device_id = $1 AND m.status = ANY($2)`, [deviceId, LIVE]);
    for (const row of r.rows) {
      if (row.revoked_at) await this.end(row.id, 'server', 'device_unlinked');
      else if (row.status === 'requested') await this.end(row.id, 'server', 'device_disconnected', 'failed');
      else await this.interrupt(row.id, 'device_link', 'device_disconnected', 'server');
    }
  }

  /** Requesting guardian has no realtime socket left (tab closed, network down). */
  async onViewerGone(userId: string) {
    const r = await this.db.query(`SELECT id FROM media_sessions WHERE requested_by = $1 AND status = ANY($2)`, [userId, CONNECTED]);
    for (const row of r.rows) await this.interrupt(row.id, 'viewer_link', 'viewer_disconnected', 'server');
  }

  async onViewerBack(userId: string) {
    const r = await this.db.query(`SELECT id FROM media_sessions WHERE requested_by = $1 AND status = 'interrupted'`, [userId]);
    for (const row of r.rows) await this.resolve(row.id, 'viewer_link', 'viewer');
  }

  /** Family revoked the admin grant: sessions opened through it stop at once. */
  async endForGrant(grantId: string) {
    const r = await this.db.query(`SELECT id FROM media_sessions WHERE via_grant = $1 AND status = ANY($2)`, [grantId, LIVE]);
    for (const row of r.rows) await this.end(row.id, 'server', 'admin_access_revoked');
  }

  async events(id: string) {
    const r = await this.db.query(`SELECT at, type, source, detail FROM media_session_events WHERE session_id = $1 ORDER BY id`, [id]);
    return r.rows;
  }
}

/** Columns shared by the family and admin session lists. */
export const SESSION_COLUMNS = `m.id, m.device_id AS "deviceId", m.kind, m.status, m.created_at AS "createdAt", m.accepted_at AS "acceptedAt", m.live_at AS "liveAt", m.ended_at AS "endedAt",
  m.end_reason AS "endReason", m.end_category AS "endCategory", m.ended_by AS "endedBy", m.battery_start AS "batteryStart", m.battery_end AS "batteryEnd", m.stats, m.error,
  m.interruptions, m.interrupted_ms::float8 AS "interruptedMs", m.interruption_cause AS "interruptionCause", m.interrupted_at AS "interruptedAt", m.live_state AS "liveState"`;

export function withLabels<T extends { endReason?: string | null; interruptionCause?: string | null }>(rows: T[]) {
  return rows.map((r) => ({ ...r, endLabel: r.endReason ? classify(r.endReason).label : null, interruptionLabel: r.interruptionCause ? INTERRUPTION_LABELS[r.interruptionCause] ?? r.interruptionCause : null }));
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
      `SELECT ${SESSION_COLUMNS}, u.display_name AS "requestedBy", m.via_grant IS NOT NULL AS "byAdmin"
         FROM media_sessions m LEFT JOIN users u ON u.id = m.requested_by WHERE m.family_id = $1 ORDER BY m.created_at DESC LIMIT 100`, [fid]);
    return { sessions: withLabels(r.rows) };
  });

  /** Live session of a device, so a reloaded panel can show its real state and the requester can reattach. */
  app.get<{ Params: { fid: string; did: string } }>('/v1/families/:fid/devices/:did/media-sessions/live', { preHandler: user }, async (req) => {
    const fid = uuid.parse(req.params.fid), did = uuid.parse(req.params.did);
    assertFamily(req.user, fid, 'read');
    const r = await db.query(
      `SELECT ${SESSION_COLUMNS}, m.options, m.requested_by = $3 AS "requestedByMe", u.display_name AS "requestedBy"
         FROM media_sessions m LEFT JOIN users u ON u.id = m.requested_by
        WHERE m.family_id = $1 AND m.device_id = $2 AND m.status IN ('requested','accepted','active','interrupted') ORDER BY m.created_at DESC LIMIT 1`, [fid, did, req.user!.userId]);
    const s = withLabels(r.rows)[0];
    if (!s) return { session: null };
    return { session: s, iceServers: s.requestedByMe ? iceServers(cfg, `user:${req.user!.userId}`) : undefined };
  });

  app.get<{ Params: { fid: string; id: string } }>('/v1/families/:fid/media-sessions/:id/events', { preHandler: user }, async (req) => {
    const fid = uuid.parse(req.params.fid), id = uuid.parse(req.params.id);
    assertFamily(req.user, fid, 'read');
    const s = await media.get(id);
    if (!s || s.family_id !== fid) throw notFound();
    return { events: await media.events(id) };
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
