import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { tx, type Db } from '../db.js';
import { normalizePairingCode, randomToken, sha256 } from '../lib/crypto.js';
import { audit } from '../lib/audit.js';
import { requireDevice } from '../lib/auth.js';
import { badRequest, notFound, unauthorized } from '../lib/errors.js';
import { createAlert, evaluateGeofences, getPolicy, type Ctx } from '../services.js';
import type { Hub } from '../hub.js';

const claimBody = z.object({
  code: z.string().min(6).max(20),
  platform: z.enum(['android', 'ios', 'windows']),
  name: z.string().min(1).max(80),
  model: z.string().max(120).optional(),
  osVersion: z.string().max(60).optional(),
  appVersion: z.string().max(40).optional(),
});

const statusBody = z.object({
  batteryLevel: z.number().int().min(0).max(100).nullable().optional(),
  charging: z.boolean().nullable().optional(),
  network: z.string().max(20).nullable().optional(),
  /** Which OS permissions the agent currently holds — shown to guardians, raises tamper alerts on loss. */
  permissions: z.record(z.string().max(60), z.boolean()).optional(),
  policyVersion: z.number().int().min(0).optional(),
  appVersion: z.string().max(40).optional(),
  osVersion: z.string().max(60).optional(),
});

const usageBody = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  apps: z.array(z.object({ appId: z.string().min(1).max(200), label: z.string().max(120).optional(), seconds: z.number().int().min(0).max(86400) })).max(500),
});

const locationsBody = z.object({
  fixes: z.array(z.object({
    lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180),
    accuracy: z.number().min(0).max(100000).nullable().optional(),
    recordedAt: z.string().datetime(),
  })).min(1).max(500),
});

export const DEVICE_ALERT_TYPES = ['sos', 'time_request', 'tamper', 'permission_lost', 'blocked_attempt', 'low_battery'] as const;
const alertBody = z.object({ type: z.enum(DEVICE_ALERT_TYPES), payload: z.record(z.string(), z.unknown()).default({}) });

export async function deviceRoutes(app: FastifyInstance, { db, hub }: { db: Db; hub: Hub }) {
  const ctx: Ctx = { db, hub };

  // Unauthenticated: the one-time code is the credential. Strict rate limit (code has 40 bits, 10 min TTL).
  app.post('/v1/pair/claim', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, rep) => {
    const b = claimBody.parse(req.body);
    const code = normalizePairingCode(b.code);
    const deviceToken = randomToken(32);
    const out = await tx(db, async (c) => {
      const r = await c.query(
        `SELECT pc.id, pc.family_id, pc.child_id, cp.name AS child_name FROM pairing_codes pc
           JOIN child_profiles cp ON cp.id = pc.child_id AND cp.deleted_at IS NULL
          WHERE pc.code_hash = $1 AND pc.used_at IS NULL AND pc.expires_at > now() FOR UPDATE OF pc`, [sha256(code)]);
      const pc = r.rows[0];
      if (!pc) {
        await audit(c, { actorType: 'system', action: 'pairing.claim_failed', ip: req.ip });
        throw unauthorized('invalid_or_expired_code');
      }
      const d = await c.query(
        `INSERT INTO devices (family_id, child_id, platform, name, model, os_version, app_version, token_hash, last_seen_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now()) RETURNING id`,
        [pc.family_id, pc.child_id, b.platform, b.name, b.model ?? null, b.osVersion ?? null, b.appVersion ?? null, sha256(deviceToken)]);
      const deviceId = d.rows[0].id as string;
      await c.query('UPDATE pairing_codes SET used_at = now(), used_by_device = $2 WHERE id = $1', [pc.id, deviceId]);
      await c.query('INSERT INTO device_status (device_id, family_id) VALUES ($1,$2)', [deviceId, pc.family_id]);
      await audit(c, { familyId: pc.family_id, actorType: 'device', actorId: deviceId, action: 'pairing.claimed', target: pc.child_id, ip: req.ip, meta: { platform: b.platform, name: b.name } });
      return { deviceId, familyId: pc.family_id as string, childId: pc.child_id as string, childName: pc.child_name as string };
    });
    hub.sendToFamily(out.familyId, { type: 'event', event: { kind: 'device_paired', deviceId: out.deviceId, childId: out.childId, name: b.name, platform: b.platform } });
    rep.code(201);
    return { ...out, deviceToken, policy: await getPolicy(db, out.childId) };
  });

  app.register(async (dev) => {
    dev.addHook('preHandler', requireDevice(db));

    dev.get('/v1/device/me', async (req) => {
      const r = await db.query(
        `SELECT d.id, d.name, d.platform, c.id AS "childId", c.name AS "childName", f.name AS "familyName"
           FROM devices d JOIN child_profiles c ON c.id = d.child_id JOIN families f ON f.id = d.family_id WHERE d.id = $1`, [req.device!.deviceId]);
      return r.rows[0];
    });

    dev.get('/v1/device/policy', async (req) => getPolicy(db, req.device!.childId));

    dev.post('/v1/device/status', async (req, rep) => {
      const b = statusBody.parse(req.body);
      const d = req.device!;
      const prev = await db.query('SELECT permissions FROM device_status WHERE device_id = $1', [d.deviceId]);
      await db.query(
        `INSERT INTO device_status (device_id, family_id, battery_level, charging, network, permissions, policy_version, updated_at)
         VALUES ($1,$2,$3,$4,$5,coalesce($6::jsonb,'{}'::jsonb),$7, now())
         ON CONFLICT (device_id) DO UPDATE SET battery_level = EXCLUDED.battery_level, charging = EXCLUDED.charging,
           network = EXCLUDED.network, permissions = coalesce($6::jsonb, device_status.permissions),
           policy_version = coalesce(EXCLUDED.policy_version, device_status.policy_version), updated_at = now()`,
        [d.deviceId, d.familyId, b.batteryLevel ?? null, b.charging ?? null, b.network ?? null, b.permissions ? JSON.stringify(b.permissions) : null, b.policyVersion ?? null]);
      await db.query('UPDATE devices SET last_seen_at = now(), offline_alerted_at = NULL, app_version = coalesce($2, app_version), os_version = coalesce($3, os_version) WHERE id = $1',
        [d.deviceId, b.appVersion ?? null, b.osVersion ?? null]);
      // Tamper detection: a permission that was granted is now missing.
      const before = (prev.rows[0]?.permissions ?? {}) as Record<string, boolean>;
      const lost = b.permissions ? Object.keys(before).filter((k) => before[k] && b.permissions![k] === false) : [];
      if (lost.length) await createAlert(ctx, { familyId: d.familyId, deviceId: d.deviceId, childId: d.childId, type: 'permission_lost', payload: { permissions: lost } });
      hub.sendToFamily(d.familyId, { type: 'event', event: { kind: 'device_status', deviceId: d.deviceId, ...b } });
      rep.code(204);
    });

    dev.post('/v1/device/usage', async (req, rep) => {
      const b = usageBody.parse(req.body);
      const d = req.device!;
      // Devices report cumulative per-day totals; latest report wins.
      for (const a of b.apps) {
        await db.query(
          `INSERT INTO app_usage_daily (device_id, family_id, day, app_id, app_label, foreground_seconds) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (device_id, day, app_id) DO UPDATE SET foreground_seconds = EXCLUDED.foreground_seconds,
             app_label = coalesce(EXCLUDED.app_label, app_usage_daily.app_label), updated_at = now()`,
          [d.deviceId, d.familyId, b.day, a.appId, a.label ?? null, a.seconds]);
      }
      hub.sendToFamily(d.familyId, { type: 'event', event: { kind: 'usage_updated', deviceId: d.deviceId, day: b.day } });
      rep.code(204);
    });

    dev.post('/v1/device/locations', async (req, rep) => {
      const b = locationsBody.parse(req.body);
      const d = req.device!;
      const policy = await getPolicy(db, d.childId);
      if (!policy.rules.location.enabled) throw badRequest('location_disabled'); // never store what the guardian didn't enable
      const sorted = [...b.fixes].sort((x, y) => x.recordedAt.localeCompare(y.recordedAt));
      for (const f of sorted) {
        await db.query('INSERT INTO locations (device_id, family_id, lat, lng, accuracy_m, recorded_at) VALUES ($1,$2,$3,$4,$5,$6)',
          [d.deviceId, d.familyId, f.lat, f.lng, f.accuracy ?? null, f.recordedAt]);
      }
      const last = sorted[sorted.length - 1]!;
      await evaluateGeofences(ctx, d, last.lat, last.lng, last.accuracy ?? null);
      hub.sendToFamily(d.familyId, { type: 'event', event: { kind: 'location', deviceId: d.deviceId, lat: last.lat, lng: last.lng, accuracy: last.accuracy ?? null, recordedAt: last.recordedAt } });
      rep.code(204);
    });

    dev.post('/v1/device/alerts', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, rep) => {
      const b = alertBody.parse(req.body);
      if (JSON.stringify(b.payload).length > 2048) throw badRequest('payload_too_large');
      const d = req.device!;
      if (b.type === 'time_request') {
        const p = z.object({ minutes: z.number().int().min(5).max(240), reason: z.string().max(200).optional(), appId: z.string().max(200).optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(b.payload);
        b.payload = p;
      }
      const alert = await createAlert(ctx, { familyId: d.familyId, deviceId: d.deviceId, childId: d.childId, type: b.type, payload: b.payload });
      rep.code(201);
      return { id: alert.id };
    });

    dev.post<{ Params: { id: string } }>('/v1/device/commands/:id/result', async (req, rep) => {
      const id = z.string().uuid().parse(req.params.id);
      const b = z.object({ status: z.enum(['done', 'failed']), result: z.record(z.string(), z.unknown()).default({}) }).parse(req.body);
      const r = await db.query(
        `UPDATE commands SET status = $3, result = $4, completed_at = now() WHERE id = $1 AND device_id = $2 AND status IN ('pending','delivered')
         RETURNING id, type`, [id, req.device!.deviceId, b.status, JSON.stringify(b.result)]);
      if (!r.rows[0]) throw notFound();
      hub.sendToFamily(req.device!.familyId, { type: 'event', event: { kind: 'command_result', deviceId: req.device!.deviceId, commandId: id, commandType: r.rows[0].type, status: b.status, result: b.result } });
      rep.code(204);
    });

    dev.put('/v1/device/push-token', async (req, rep) => {
      const b = z.object({ token: z.string().min(10).max(4096) }).parse(req.body);
      await db.query('UPDATE devices SET push_token = $2 WHERE id = $1', [req.device!.deviceId, b.token]);
      rep.code(204);
    });
  });
}
