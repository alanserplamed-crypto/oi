import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db.js';
import { PAIRING_CODE_TTL_SECONDS } from '../config.js';
import { pairingCode, sha256 } from '../lib/crypto.js';
import { audit } from '../lib/audit.js';
import { assertFamily, requireUser, type TokenService } from '../lib/auth.js';
import { badRequest, notFound } from '../lib/errors.js';
import { rulesSchema } from '../policy.js';
import { COMMAND_TYPES, createCommand, getPolicy, savePolicy, type Ctx } from '../services.js';
import type { Hub } from '../hub.js';

const uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

type P = { fid: string; cid?: string; did?: string; id?: string };

export async function guardianRoutes(app: FastifyInstance, { db, tokens, hub }: { db: Db; tokens: TokenService; hub: Hub }) {
  const ctx: Ctx = { db, hub };
  app.addHook('preHandler', requireUser(db, tokens));

  /** Validates path params and family membership. */
  function scope(req: FastifyRequest) {
    const p = req.params as P;
    const fid = uuid.parse(p.fid);
    // Reads need 'read'; any mutation needs 'control' (admins: grant scopes; guardians: membership).
    const { viaGrant } = assertFamily(req.user, fid, req.method === 'GET' ? 'read' : 'control');
    return { fid, viaGrant, cid: p.cid ? uuid.parse(p.cid) : undefined, did: p.did ? uuid.parse(p.did) : undefined, id: p.id ? uuid.parse(p.id) : undefined, uid: req.user!.userId };
  }
  async function child(fid: string, cid: string) {
    const r = await db.query('SELECT id, name, birth_year AS "birthYear" FROM child_profiles WHERE id = $1 AND family_id = $2 AND deleted_at IS NULL', [cid, fid]);
    if (!r.rows[0]) throw notFound('child_not_found');
    return r.rows[0];
  }
  async function device(fid: string, did: string) {
    const r = await db.query('SELECT id, child_id, platform FROM devices WHERE id = $1 AND family_id = $2 AND revoked_at IS NULL', [did, fid]);
    if (!r.rows[0]) throw notFound('device_not_found');
    return r.rows[0];
  }

  // ---- children ----
  app.get('/v1/families/:fid/children', async (req) => {
    const { fid } = scope(req);
    const r = await db.query('SELECT id, name, birth_year AS "birthYear", created_at AS "createdAt" FROM child_profiles WHERE family_id = $1 AND deleted_at IS NULL ORDER BY created_at', [fid]);
    return { children: r.rows };
  });

  app.post('/v1/families/:fid/children', async (req, rep) => {
    const { fid, uid, viaGrant } = scope(req);
    const b = z.object({ name: z.string().min(1).max(60), birthYear: z.number().int().min(1990).max(2100).optional() }).parse(req.body);
    const r = await db.query('INSERT INTO child_profiles (family_id, name, birth_year) VALUES ($1,$2,$3) RETURNING id, name, birth_year AS "birthYear"', [fid, b.name, b.birthYear ?? null]);
    await audit(db, { familyId: fid, actorType: 'user', actorId: uid, viaGrant, action: 'child.create', target: r.rows[0].id, ip: req.ip });
    rep.code(201);
    return r.rows[0];
  });

  app.delete('/v1/families/:fid/children/:cid', async (req, rep) => {
    const { fid, cid, uid, viaGrant } = scope(req);
    await child(fid, cid!);
    // Hard delete: cascades devices, usage, locations, policies (LGPD erasure).
    const devs = await db.query('SELECT id FROM devices WHERE child_id = $1', [cid]);
    await db.query('DELETE FROM child_profiles WHERE id = $1 AND family_id = $2', [cid, fid]);
    for (const d of devs.rows) hub.kickDevice(d.id);
    await audit(db, { familyId: fid, actorType: 'user', actorId: uid, viaGrant, action: 'child.delete', target: cid, ip: req.ip });
    rep.code(204);
  });

  // ---- pairing ----
  app.post('/v1/families/:fid/children/:cid/pairing-codes', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, rep) => {
    const { fid, cid, uid, viaGrant } = scope(req);
    await child(fid, cid!);
    // Invalidate previous unused codes for this child.
    await db.query('UPDATE pairing_codes SET expires_at = now() WHERE child_id = $1 AND used_at IS NULL AND expires_at > now()', [cid]);
    const code = pairingCode();
    const r = await db.query(
      `INSERT INTO pairing_codes (family_id, child_id, created_by, code_hash, expires_at)
       VALUES ($1,$2,$3,$4, now() + make_interval(secs => $5)) RETURNING id, expires_at AS "expiresAt"`,
      [fid, cid, uid, sha256(code), PAIRING_CODE_TTL_SECONDS]);
    await audit(db, { familyId: fid, actorType: 'user', actorId: uid, viaGrant, action: 'pairing.code_created', target: cid, ip: req.ip });
    rep.code(201);
    // QR payload is a URI the child app understands; it contains only the one-time code.
    return { code, expiresAt: r.rows[0].expiresAt, qr: `parentalplatform://pair?code=${code}` };
  });

  // ---- devices ----
  app.get('/v1/families/:fid/devices', async (req) => {
    const { fid } = scope(req);
    const r = await db.query(
      `SELECT d.id, d.child_id AS "childId", d.platform, d.name, d.model, d.os_version AS "osVersion", d.app_version AS "appVersion",
              d.created_at AS "pairedAt", d.last_seen_at AS "lastSeenAt",
              s.battery_level AS "batteryLevel", s.charging, s.network, s.permissions, s.policy_version AS "policyVersion", s.updated_at AS "statusAt"
         FROM devices d LEFT JOIN device_status s ON s.device_id = d.id
        WHERE d.family_id = $1 AND d.revoked_at IS NULL ORDER BY d.created_at`, [fid]);
    return { devices: r.rows.map((d) => ({ ...d, online: hub.isDeviceOnline(d.id) })) };
  });

  app.delete('/v1/families/:fid/devices/:did', async (req, rep) => {
    const { fid, did, uid, viaGrant } = scope(req);
    await device(fid, did!);
    await db.query('UPDATE devices SET revoked_at = now(), push_token = NULL WHERE id = $1', [did]);
    hub.sendToDevice(did!, { type: 'revoked' });
    hub.kickDevice(did!);
    await audit(db, { familyId: fid, actorType: 'user', actorId: uid, viaGrant, action: 'device.revoke', target: did, ip: req.ip });
    hub.sendToFamily(fid, { type: 'event', event: { kind: 'device_revoked', deviceId: did } });
    rep.code(204);
  });

  // ---- policy ----
  app.get('/v1/families/:fid/children/:cid/policy', async (req) => {
    const { fid, cid } = scope(req);
    await child(fid, cid!);
    return getPolicy(db, cid!);
  });

  app.put('/v1/families/:fid/children/:cid/policy', async (req) => {
    const { fid, cid, uid, viaGrant } = scope(req);
    await child(fid, cid!);
    const b = z.object({ rules: rulesSchema, baseVersion: z.number().int().min(0).optional() }).parse(req.body);
    if (b.baseVersion !== undefined) {
      const cur = await getPolicy(db, cid!);
      if (cur.version !== b.baseVersion) throw badRequest('stale_policy', `current version is ${cur.version}`);
    }
    const p = await savePolicy(ctx, fid, cid!, b.rules, uid);
    await audit(db, { familyId: fid, actorType: 'user', actorId: uid, viaGrant, action: 'policy.update', target: cid, ip: req.ip, meta: { version: p.version } });
    return p;
  });

  // ---- commands ----
  app.post('/v1/families/:fid/devices/:did/commands', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, rep) => {
    const { fid, did, uid, viaGrant } = scope(req);
    await device(fid, did!);
    const b = z.object({ type: z.enum(COMMAND_TYPES), payload: z.record(z.string(), z.unknown()).default({}) }).parse(req.body);
    if (JSON.stringify(b.payload).length > 4096) throw badRequest('payload_too_large');
    const cmd = await createCommand(ctx, fid, did!, b.type, b.payload, uid);
    await audit(db, { familyId: fid, actorType: 'user', actorId: uid, viaGrant, action: `command.${b.type}`, target: did, ip: req.ip });
    rep.code(201);
    return { ...cmd, deviceOnline: hub.isDeviceOnline(did!) };
  });

  app.get('/v1/families/:fid/devices/:did/commands/:id', async (req) => {
    const { fid, did, id } = scope(req);
    const r = await db.query(
      `SELECT id, type, payload, status, result, created_at AS "createdAt", delivered_at AS "deliveredAt", completed_at AS "completedAt"
         FROM commands WHERE id = $1 AND device_id = $2 AND family_id = $3`, [id, did, fid]);
    if (!r.rows[0]) throw notFound();
    return r.rows[0];
  });

  // ---- reports ----
  app.get('/v1/families/:fid/devices/:did/usage', async (req) => {
    const { fid, did } = scope(req);
    const q = z.object({ day }).parse(req.query);
    const r = await db.query(
      `SELECT app_id AS "appId", app_label AS "appLabel", foreground_seconds AS "seconds"
         FROM app_usage_daily WHERE device_id = $1 AND family_id = $2 AND day = $3 ORDER BY foreground_seconds DESC LIMIT 200`, [did, fid, q.day]);
    const total = r.rows.reduce((s, x) => s + x.seconds, 0);
    return { day: q.day, totalSeconds: total, apps: r.rows };
  });

  app.get('/v1/families/:fid/devices/:did/locations', async (req) => {
    const { fid, did } = scope(req);
    const q = z.object({ since: z.string().datetime().optional(), limit: z.coerce.number().int().min(1).max(1000).default(200) }).parse(req.query);
    const r = await db.query(
      `SELECT lat, lng, accuracy_m AS "accuracy", recorded_at AS "recordedAt" FROM locations
        WHERE device_id = $1 AND family_id = $2 AND ($3::timestamptz IS NULL OR recorded_at >= $3)
        ORDER BY recorded_at DESC LIMIT $4`, [did, fid, q.since ?? null, q.limit]);
    return { locations: r.rows };
  });

  // ---- geofences ----
  app.get('/v1/families/:fid/children/:cid/geofences', async (req) => {
    const { fid, cid } = scope(req);
    const r = await db.query('SELECT id, name, lat, lng, radius_m AS "radiusM" FROM geofences WHERE child_id = $1 AND family_id = $2 ORDER BY created_at', [cid, fid]);
    return { geofences: r.rows };
  });
  app.post('/v1/families/:fid/children/:cid/geofences', async (req, rep) => {
    const { fid, cid, uid, viaGrant } = scope(req);
    await child(fid, cid!);
    const b = z.object({ name: z.string().min(1).max(60), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), radiusM: z.number().int().min(50).max(50000) }).parse(req.body);
    const r = await db.query('INSERT INTO geofences (family_id, child_id, name, lat, lng, radius_m) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, name, lat, lng, radius_m AS "radiusM"', [fid, cid, b.name, b.lat, b.lng, b.radiusM]);
    await audit(db, { familyId: fid, actorType: 'user', actorId: uid, viaGrant, action: 'geofence.create', target: r.rows[0].id, ip: req.ip });
    rep.code(201);
    return r.rows[0];
  });
  app.delete('/v1/families/:fid/children/:cid/geofences/:id', async (req, rep) => {
    const { fid, cid, id } = scope(req);
    await db.query('DELETE FROM geofences WHERE id = $1 AND child_id = $2 AND family_id = $3', [id, cid, fid]);
    rep.code(204);
  });

  // ---- alerts ----
  app.get('/v1/families/:fid/alerts', async (req) => {
    const { fid } = scope(req);
    const q = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), unreadOnly: z.coerce.boolean().default(false) }).parse(req.query);
    const r = await db.query(
      `SELECT id, device_id AS "deviceId", child_id AS "childId", type, payload, created_at AS "createdAt", read_at AS "readAt"
         FROM alerts WHERE family_id = $1 AND ($2 = false OR read_at IS NULL) ORDER BY created_at DESC LIMIT $3`, [fid, q.unreadOnly, q.limit]);
    return { alerts: r.rows };
  });
  app.post('/v1/families/:fid/alerts/:id/read', async (req, rep) => {
    const { fid, id } = scope(req);
    await db.query('UPDATE alerts SET read_at = now() WHERE id = $1 AND family_id = $2 AND read_at IS NULL', [id, fid]);
    rep.code(204);
  });

  /** Approve/deny a "more time" request: approval appends a grant to the child's policy. */
  app.post('/v1/families/:fid/alerts/:id/decision', async (req) => {
    const { fid, id, uid, viaGrant } = scope(req);
    const b = z.object({ approve: z.boolean(), minutes: z.number().int().min(1).max(720).optional() }).parse(req.body);
    const r = await db.query(`SELECT id, child_id, device_id, payload FROM alerts WHERE id = $1 AND family_id = $2 AND type = 'time_request'`, [id, fid]);
    const a = r.rows[0];
    if (!a) throw notFound();
    if (a.payload.decision) throw badRequest('already_decided');
    let policyVersion: number | undefined;
    if (b.approve) {
      const minutes = b.minutes ?? a.payload.minutes;
      const cur = await getPolicy(db, a.child_id);
      const date = a.payload.date ?? new Date().toISOString().slice(0, 10);
      const rules = { ...cur.rules, grants: [...cur.rules.grants, { date, minutes, ...(a.payload.appId ? { appId: a.payload.appId } : {}) }] };
      policyVersion = (await savePolicy(ctx, fid, a.child_id, rules, uid)).version;
    }
    const decision = { approved: b.approve, minutes: b.approve ? (b.minutes ?? a.payload.minutes) : 0, by: uid, at: new Date().toISOString() };
    await db.query(`UPDATE alerts SET payload = payload || jsonb_build_object('decision', $2::jsonb), read_at = coalesce(read_at, now()) WHERE id = $1`, [id, JSON.stringify(decision)]);
    if (a.device_id) hub.sendToDevice(a.device_id, { type: 'time_request_decision', requestId: id, ...decision });
    await audit(db, { familyId: fid, actorType: 'user', actorId: uid, viaGrant, action: 'time_request.decision', target: id, ip: req.ip, meta: decision });
    return { decision, policyVersion };
  });

  // ---- transparency: audit log ----
  app.get('/v1/families/:fid/audit', async (req) => {
    const { fid } = scope(req);
    const r = await db.query(`SELECT a.actor_type AS "actorType", a.actor_id AS "actorId", u.email AS "actorEmail", a.action, a.target, a.via_grant AS "viaGrant", a.created_at AS "createdAt"
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE a.family_id = $1 ORDER BY a.id DESC LIMIT 300`, [fid]);
    return { entries: r.rows };
  });
}
