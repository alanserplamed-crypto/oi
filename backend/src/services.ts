import type { Db, Queryable } from './db.js';
import type { Hub } from './hub.js';
import { COMMAND_DEFAULT_TTL_SECONDS } from './config.js';
import { defaultRules, pruneGrants, rulesSchema, type Rules } from './policy.js';

export interface Ctx { db: Db; hub: Hub }

export async function getPolicy(db: Queryable, childId: string): Promise<{ version: number; rules: Rules }> {
  const r = await db.query('SELECT version, rules FROM policies WHERE child_id = $1', [childId]);
  const row = r.rows[0];
  if (!row) return { version: 0, rules: defaultRules() };
  return { version: row.version, rules: rulesSchema.parse(row.rules) };
}

/** Saves a new policy version and pushes it to every live device of the child. */
export async function savePolicy(ctx: Ctx, familyId: string, childId: string, rules: Rules, userId: string | null) {
  const clean = pruneGrants(rulesSchema.parse(rules));
  const r = await ctx.db.query(
    `INSERT INTO policies (child_id, family_id, version, rules, updated_by)
     VALUES ($1, $2, 1, $3, $4)
     ON CONFLICT (child_id) DO UPDATE SET version = policies.version + 1, rules = EXCLUDED.rules,
       updated_by = EXCLUDED.updated_by, updated_at = now()
     RETURNING version`,
    [childId, familyId, JSON.stringify(clean), userId],
  );
  const policy = { version: r.rows[0].version as number, rules: clean };
  const devs = await ctx.db.query('SELECT id FROM devices WHERE child_id = $1 AND revoked_at IS NULL', [childId]);
  for (const d of devs.rows) ctx.hub.sendToDevice(d.id, { type: 'policy', policy });
  ctx.hub.sendToFamily(familyId, { type: 'event', event: { kind: 'policy_updated', childId, version: policy.version } });
  return policy;
}

export const COMMAND_TYPES = ['ping', 'locate', 'sync_policy', 'ring', 'message', 'lock_now', 'unlock', 'self_test', 'upload_logs', 'file_request'] as const;
export type CommandType = (typeof COMMAND_TYPES)[number];

export async function createCommand(ctx: Ctx, familyId: string, deviceId: string, type: CommandType, payload: Record<string, unknown>, userId: string | null) {
  const r = await ctx.db.query(
    `INSERT INTO commands (family_id, device_id, type, payload, created_by, expires_at)
     VALUES ($1,$2,$3,$4,$5, now() + make_interval(secs => $6)) RETURNING id, type, payload, status, created_at`,
    [familyId, deviceId, type, JSON.stringify(payload), userId, COMMAND_DEFAULT_TTL_SECONDS],
  );
  const cmd = r.rows[0];
  await deliverCommand(ctx, deviceId, cmd);
  return cmd;
}

async function deliverCommand(ctx: Ctx, deviceId: string, cmd: { id: string; type: string; payload: unknown }) {
  if (ctx.hub.sendToDevice(deviceId, { type: 'command', command: { id: cmd.id, type: cmd.type, payload: cmd.payload } })) {
    await ctx.db.query(`UPDATE commands SET status = 'delivered', delivered_at = now() WHERE id = $1 AND status = 'pending'`, [cmd.id]);
  }
}

/** Store-and-forward: called when a device (re)connects. */
export async function flushPendingCommands(ctx: Ctx, deviceId: string) {
  await ctx.db.query(`UPDATE commands SET status = 'expired' WHERE device_id = $1 AND status IN ('pending','delivered') AND expires_at < now()`, [deviceId]);
  const r = await ctx.db.query(
    `SELECT id, type, payload FROM commands WHERE device_id = $1 AND status IN ('pending','delivered') ORDER BY created_at`, [deviceId]);
  for (const c of r.rows) await deliverCommand(ctx, deviceId, c);
}

export async function createAlert(ctx: Ctx, a: { familyId: string; deviceId?: string | null; childId?: string | null; type: string; payload?: Record<string, unknown> }) {
  const r = await ctx.db.query(
    `INSERT INTO alerts (family_id, device_id, child_id, type, payload) VALUES ($1,$2,$3,$4,$5)
     RETURNING id, device_id AS "deviceId", child_id AS "childId", type, payload, created_at AS "createdAt"`,
    [a.familyId, a.deviceId ?? null, a.childId ?? null, a.type, JSON.stringify(a.payload ?? {})],
  );
  const alert = r.rows[0];
  ctx.hub.sendToFamily(a.familyId, { type: 'event', event: { kind: 'alert', alert } });
  // TODO(push): deliver via FCM/APNs when guardians have no live socket (needs Firebase credentials).
  return alert;
}

const EARTH_R = 6371000;
export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1), dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.sqrt(a));
}

/** Evaluates geofence transitions for a new fix and raises enter/exit alerts. */
export async function evaluateGeofences(ctx: Ctx, dev: { deviceId: string; familyId: string; childId: string }, lat: number, lng: number, accuracy: number | null) {
  const fences = await ctx.db.query('SELECT id, name, lat, lng, radius_m FROM geofences WHERE child_id = $1', [dev.childId]);
  for (const f of fences.rows) {
    const d = distanceMeters(lat, lng, f.lat, f.lng);
    // Hysteresis: ignore fixes whose accuracy circle straddles the boundary.
    const acc = Math.min(accuracy ?? 0, 500);
    let inside: boolean | null = null;
    if (d + acc <= f.radius_m) inside = true;
    else if (d - acc > f.radius_m) inside = false;
    if (inside === null) continue;
    const prev = await ctx.db.query('SELECT inside FROM geofence_state WHERE device_id = $1 AND geofence_id = $2', [dev.deviceId, f.id]);
    const was = prev.rows[0]?.inside as boolean | undefined;
    if (was === inside) continue;
    await ctx.db.query(
      `INSERT INTO geofence_state (device_id, geofence_id, inside) VALUES ($1,$2,$3)
       ON CONFLICT (device_id, geofence_id) DO UPDATE SET inside = EXCLUDED.inside, changed_at = now()`,
      [dev.deviceId, f.id, inside]);
    if (was === undefined) continue; // first observation establishes the baseline, no alert
    await createAlert(ctx, { familyId: dev.familyId, deviceId: dev.deviceId, childId: dev.childId,
      type: inside ? 'geofence_enter' : 'geofence_exit', payload: { geofenceId: f.id, name: f.name } });
  }
}
