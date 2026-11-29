import type { FastifyInstance } from 'fastify';
import argon2 from 'argon2';
import { z } from 'zod';
import { tx, type Db } from '../db.js';
import { audit } from '../lib/audit.js';
import { assertFamily, requireAdmin, requireUser, type TokenService } from '../lib/auth.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { ADMIN_PERMISSIONS, FAMILY_SCOPES, type AdminPolicy } from '../lib/permissions.js';
import type { Hub } from '../hub.js';
import { ARGON } from './auth.js';
import { SESSION_COLUMNS, withLabels, type MediaService } from '../media.js';

const uuid = z.string().uuid();

export async function adminRoutes(app: FastifyInstance, { db, tokens, hub, policy, media }: { db: Db; tokens: TokenService; hub: Hub; policy: AdminPolicy; media: MediaService }) {
  app.addHook('preHandler', requireUser(db, tokens));

  // ---------- platform overview ----------
  app.get('/v1/admin/overview', async (req) => {
    requireAdmin(req.user, 'families.read');
    const r = await db.query(`SELECT
        (SELECT count(*) FROM families)::int AS families,
        (SELECT count(*) FROM users WHERE role = 'user' AND deleted_at IS NULL)::int AS guardians,
        (SELECT count(*) FROM devices WHERE revoked_at IS NULL)::int AS devices,
        (SELECT count(*) FROM media_sessions WHERE status IN ('requested','accepted','active','interrupted'))::int AS "liveMediaSessions",
        (SELECT count(*) FROM device_logs WHERE level = 'error' AND created_at > now() - interval '24 hours')::int AS "errors24h",
        (SELECT count(*) FROM shared_files WHERE revoked_at IS NULL)::int AS files`);
    return { ...r.rows[0], onlineDevices: hub.onlineDeviceCount(), permissions: req.user!.adminPermissions, grantPolicy: { allowedScopes: policy.grantAllowedScopes, maxMinutes: policy.grantMaxMinutes } };
  });

  app.get('/v1/admin/families', async (req) => {
    requireAdmin(req.user, 'families.read');
    const r = await db.query(`
      SELECT f.id, f.name, f.test_program AS "testProgram", f.created_at AS "createdAt",
             (SELECT json_agg(json_build_object('id', u.id, 'email', u.email, 'name', u.display_name, 'role', fm.role, 'disabled', u.disabled_at IS NOT NULL))
                FROM family_members fm JOIN users u ON u.id = fm.user_id WHERE fm.family_id = f.id) AS guardians,
             (SELECT count(*) FROM child_profiles c WHERE c.family_id = f.id AND c.deleted_at IS NULL)::int AS children,
             (SELECT count(*) FROM devices d WHERE d.family_id = f.id AND d.revoked_at IS NULL)::int AS devices
        FROM families f ORDER BY f.created_at DESC LIMIT 500`);
    const myGrants = req.user!.grants;
    return { families: r.rows.map((f) => ({ ...f, myGrant: myGrants[f.id] ?? null })) };
  });

  /** Creates a test family together with its guardian account (admin sets an initial password). */
  app.post('/v1/admin/families', async (req, rep) => {
    requireAdmin(req.user, 'families.write');
    const b = z.object({ familyName: z.string().min(1).max(80), guardianEmail: z.string().email().max(254), guardianName: z.string().min(1).max(80), guardianPassword: z.string().min(10).max(200) }).parse(req.body);
    const hash = await argon2.hash(b.guardianPassword, ARGON);
    const out = await tx(db, async (c) => {
      if ((await c.query('SELECT 1 FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL', [b.guardianEmail])).rowCount) throw conflict('email_in_use');
      const u = await c.query('INSERT INTO users (email, password_hash, display_name) VALUES ($1,$2,$3) RETURNING id', [b.guardianEmail, hash, b.guardianName]);
      const f = await c.query('INSERT INTO families (name, test_program) VALUES ($1, true) RETURNING id', [b.familyName]);
      await c.query(`INSERT INTO family_members (family_id, user_id, role) VALUES ($1,$2,'owner')`, [f.rows[0].id, u.rows[0].id]);
      await audit(c, { familyId: f.rows[0].id, actorType: 'admin', actorId: req.user!.userId, action: 'admin.family_created', target: u.rows[0].id, ip: req.ip });
      return { familyId: f.rows[0].id, guardianId: u.rows[0].id };
    });
    rep.code(201);
    return out;
  });

  /** Adds another guardian account to an existing family. */
  app.post<{ Params: { fid: string } }>('/v1/admin/families/:fid/guardians', async (req, rep) => {
    requireAdmin(req.user, 'families.write');
    const fid = uuid.parse(req.params.fid);
    const b = z.object({ email: z.string().email().max(254), name: z.string().min(1).max(80), password: z.string().min(10).max(200) }).parse(req.body);
    const hash = await argon2.hash(b.password, ARGON);
    const id = await tx(db, async (c) => {
      if (!(await c.query('SELECT 1 FROM families WHERE id = $1', [fid])).rowCount) throw notFound();
      if ((await c.query('SELECT 1 FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL', [b.email])).rowCount) throw conflict('email_in_use');
      const u = await c.query('INSERT INTO users (email, password_hash, display_name) VALUES ($1,$2,$3) RETURNING id', [b.email, hash, b.name]);
      await c.query(`INSERT INTO family_members (family_id, user_id, role) VALUES ($1,$2,'guardian')`, [fid, u.rows[0].id]);
      await audit(c, { familyId: fid, actorType: 'admin', actorId: req.user!.userId, action: 'admin.guardian_created', target: u.rows[0].id, ip: req.ip });
      return u.rows[0].id as string;
    });
    rep.code(201);
    return { guardianId: id };
  });

  /** Enable/disable an account (disabling revokes all its sessions). */
  app.post<{ Params: { uid: string } }>('/v1/admin/users/:uid/disabled', async (req, rep) => {
    requireAdmin(req.user, 'families.write');
    const uid = uuid.parse(req.params.uid);
    const b = z.object({ disabled: z.boolean() }).parse(req.body);
    const t = await db.query('SELECT role FROM users WHERE id = $1', [uid]);
    if (!t.rows[0]) throw notFound();
    if (t.rows[0].role !== 'user' && !req.user!.adminPermissions.includes('admins.manage')) throw forbidden();
    await db.query('UPDATE users SET disabled_at = CASE WHEN $2 THEN now() ELSE NULL END WHERE id = $1', [uid, b.disabled]);
    if (b.disabled) await db.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [uid]);
    await audit(db, { actorType: 'admin', actorId: req.user!.userId, action: b.disabled ? 'admin.user_disabled' : 'admin.user_enabled', target: uid, ip: req.ip });
    rep.code(204);
  });

  // ---------- devices & diagnostics (no personal data: status, versions, permissions, technical logs) ----------
  app.get('/v1/admin/devices', async (req) => {
    requireAdmin(req.user, 'families.read');
    const r = await db.query(`
      SELECT d.id, d.family_id AS "familyId", f.name AS "familyName", c.name AS "childName", d.platform, d.name, d.model,
             d.os_version AS "osVersion", d.app_version AS "appVersion", d.created_at AS "pairedAt", d.last_seen_at AS "lastSeenAt",
             s.battery_level AS "batteryLevel", s.charging, s.network, s.permissions, s.policy_version AS "policyVersion",
             (SELECT count(*) FROM device_logs l WHERE l.device_id = d.id AND l.level = 'error' AND l.created_at > now() - interval '24 hours')::int AS "errors24h"
        FROM devices d JOIN families f ON f.id = d.family_id JOIN child_profiles c ON c.id = d.child_id
        LEFT JOIN device_status s ON s.device_id = d.id
       WHERE d.revoked_at IS NULL ORDER BY d.last_seen_at DESC NULLS LAST LIMIT 1000`);
    return { devices: r.rows.map((d) => ({ ...d, online: hub.isDeviceOnline(d.id) })) };
  });

  app.get('/v1/admin/logs', async (req) => {
    requireAdmin(req.user, 'families.read');
    const q = z.object({ deviceId: uuid.optional(), level: z.enum(['debug', 'info', 'warn', 'error']).optional(), limit: z.coerce.number().int().min(1).max(1000).default(200) }).parse(req.query);
    const r = await db.query(
      `SELECT l.id, l.device_id AS "deviceId", d.name AS "deviceName", f.name AS "familyName", l.level, l.tag, l.message, l.device_time AS "deviceTime", l.created_at AS "createdAt"
         FROM device_logs l JOIN devices d ON d.id = l.device_id JOIN families f ON f.id = l.family_id
        WHERE ($1::uuid IS NULL OR l.device_id = $1) AND ($2::text IS NULL OR l.level = $2)
        ORDER BY l.id DESC LIMIT $3`, [q.deviceId ?? null, q.level ?? null, q.limit]);
    return { logs: r.rows };
  });

  app.get('/v1/admin/media-sessions', async (req) => {
    requireAdmin(req.user, 'families.read');
    const r = await db.query(
      `SELECT ${SESSION_COLUMNS}, m.family_id AS "familyId", f.name AS "familyName", d.name AS "deviceName", u.email AS "requestedBy", m.via_grant AS "viaGrant"
         FROM media_sessions m JOIN families f ON f.id = m.family_id JOIN devices d ON d.id = m.device_id LEFT JOIN users u ON u.id = m.requested_by
        ORDER BY m.created_at DESC LIMIT 300`);
    return { sessions: withLabels(r.rows) };
  });

  app.get<{ Params: { id: string } }>('/v1/admin/media-sessions/:id/events', async (req) => {
    requireAdmin(req.user, 'families.read');
    return { events: await media.events(uuid.parse(req.params.id)) };
  });

  /** Health of the files module (no file contents or names of other families' files beyond counts). */
  app.get('/v1/admin/files/health', async (req) => {
    requireAdmin(req.user, 'families.read');
    const r = await db.query(`SELECT count(*) FILTER (WHERE revoked_at IS NULL)::int AS active, count(*) FILTER (WHERE revoked_at IS NOT NULL)::int AS revoked,
        coalesce(sum(size_bytes) FILTER (WHERE revoked_at IS NULL), 0)::float8 AS "activeBytes" FROM shared_files`);
    const errs = await db.query(`SELECT l.created_at AS "createdAt", d.name AS "deviceName", l.message FROM device_logs l JOIN devices d ON d.id = l.device_id
        WHERE l.tag = 'files' AND l.level IN ('warn','error') ORDER BY l.id DESC LIMIT 50`);
    const perms = await db.query(`SELECT d.id, d.name, CASE WHEN s.permissions ? 'filesSystemPicker' THEN jsonb_build_object('systemPicker', s.permissions->'filesSystemPicker', 'shareSheet', s.permissions->'filesShareSheet', 'broadStorageAccess', s.permissions->'broadStorageAccess') END AS files FROM devices d JOIN device_status s ON s.device_id = d.id WHERE d.revoked_at IS NULL`);
    return { ...r.rows[0], recentErrors: errs.rows, devicePermissions: perms.rows };
  });

  app.get('/v1/admin/audit', async (req) => {
    requireAdmin(req.user, 'families.read');
    const r = await db.query(
      `SELECT a.id, a.family_id AS "familyId", a.actor_type AS "actorType", u.email AS "actorEmail", a.action, a.target, a.via_grant AS "viaGrant", a.ip, a.created_at AS "createdAt"
         FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 500`);
    return { entries: r.rows };
  });

  // ---------- temporary family access ----------
  app.post<{ Params: { fid: string } }>('/v1/admin/families/:fid/access', async (req, rep) => {
    requireAdmin(req.user, 'family.access');
    const fid = uuid.parse(req.params.fid);
    const b = z.object({
      reason: z.string().min(5).max(300),
      minutes: z.number().int().min(5).max(policy.grantMaxMinutes).default(60),
      scopes: z.array(z.enum(FAMILY_SCOPES)).min(1).default(['read']),
    }).parse(req.body);
    const denied = b.scopes.filter((s) => !policy.grantAllowedScopes.includes(s));
    if (denied.length) throw badRequest('scope_not_allowed', denied.join(','));
    const f = await db.query('SELECT test_program FROM families WHERE id = $1', [fid]);
    if (!f.rows[0]) throw notFound();
    if (!f.rows[0].test_program) throw forbidden('family_not_in_test_program');
    // One active grant per admin+family: replace any existing.
    const old = await db.query('UPDATE admin_access_grants SET revoked_at = now(), revoked_by = $1 WHERE admin_id = $1 AND family_id = $2 AND revoked_at IS NULL RETURNING id', [req.user!.userId, fid]);
    for (const o of old.rows) await media.endForGrant(o.id);
    const g = await db.query(
      `INSERT INTO admin_access_grants (admin_id, family_id, reason, scopes, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(mins => $5))
       RETURNING id, scopes, expires_at AS "expiresAt"`, [req.user!.userId, fid, b.reason, b.scopes, b.minutes]);
    await audit(db, { familyId: fid, actorType: 'admin', actorId: req.user!.userId, action: 'admin.access_granted', target: g.rows[0].id, ip: req.ip, meta: { reason: b.reason, scopes: b.scopes, minutes: b.minutes } });
    hub.sendToFamily(fid, { type: 'event', event: { kind: 'admin_access', grantId: g.rows[0].id, active: true, scopes: b.scopes, expiresAt: g.rows[0].expiresAt } });
    hub.kickUser(req.user!.userId); // reconnect realtime with the new family subscription
    rep.code(201);
    return g.rows[0];
  });

  app.get('/v1/admin/grants', async (req) => {
    requireAdmin(req.user, 'families.read');
    const r = await db.query(
      `SELECT g.id, g.family_id AS "familyId", f.name AS "familyName", u.email AS "adminEmail", g.reason, g.scopes, g.created_at AS "createdAt",
              g.expires_at AS "expiresAt", g.revoked_at AS "revokedAt", (g.revoked_at IS NULL AND g.expires_at > now()) AS active
         FROM admin_access_grants g JOIN families f ON f.id = g.family_id JOIN users u ON u.id = g.admin_id ORDER BY g.created_at DESC LIMIT 300`);
    return { grants: r.rows };
  });

  app.delete<{ Params: { id: string } }>('/v1/admin/grants/:id', async (req, rep) => {
    const id = uuid.parse(req.params.id);
    const g = await db.query('SELECT admin_id, family_id FROM admin_access_grants WHERE id = $1', [id]);
    if (!g.rows[0]) throw notFound();
    if (g.rows[0].admin_id !== req.user!.userId) requireAdmin(req.user, 'admins.manage');
    await revokeGrant(id, g.rows[0].family_id, req.user!.userId, req.ip);
    rep.code(204);
  });

  async function revokeGrant(id: string, familyId: string, by: string, ip: string) {
    const r = await db.query('UPDATE admin_access_grants SET revoked_at = now(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING admin_id', [id, by]);
    // Admin's realtime sockets were subscribed to this family: force reconnect with fresh grants.
    if (r.rows[0]) hub.kickUser(r.rows[0].admin_id);
    await media.endForGrant(id);
    await audit(db, { familyId, actorType: 'user', actorId: by, action: 'admin.access_revoked', target: id, ip });
    hub.sendToFamily(familyId, { type: 'event', event: { kind: 'admin_access', grantId: id, active: false } });
  }

  // ---------- family side: transparency & revocation of admin access ----------
  app.get<{ Params: { fid: string } }>('/v1/families/:fid/admin-access', async (req) => {
    const fid = uuid.parse(req.params.fid);
    assertFamily(req.user, fid, 'read');
    const r = await db.query(
      `SELECT g.id, u.email AS "adminEmail", u.display_name AS "adminName", g.reason, g.scopes, g.created_at AS "createdAt", g.expires_at AS "expiresAt",
              g.revoked_at AS "revokedAt", (g.revoked_at IS NULL AND g.expires_at > now()) AS active
         FROM admin_access_grants g JOIN users u ON u.id = g.admin_id WHERE g.family_id = $1 ORDER BY g.created_at DESC LIMIT 100`, [fid]);
    return { grants: r.rows };
  });

  app.delete<{ Params: { fid: string; id: string } }>('/v1/families/:fid/admin-access/:id', async (req, rep) => {
    const fid = uuid.parse(req.params.fid);
    const id = uuid.parse(req.params.id);
    if (!req.user!.memberFamilyIds.includes(fid)) throw forbidden(); // only real guardians revoke
    const g = await db.query('SELECT 1 FROM admin_access_grants WHERE id = $1 AND family_id = $2', [id, fid]);
    if (!g.rowCount) throw notFound();
    await revokeGrant(id, fid, req.user!.userId, req.ip);
    rep.code(204);
  });

  // ---------- admin accounts ----------
  app.get('/v1/admin/admins', async (req) => {
    requireAdmin(req.user, 'admins.manage');
    const r = await db.query(`SELECT id, email, display_name AS name, role, admin_permissions AS permissions, disabled_at IS NOT NULL AS disabled FROM users WHERE role <> 'user' ORDER BY created_at`);
    return { admins: r.rows, availablePermissions: ADMIN_PERMISSIONS };
  });

  app.post('/v1/admin/admins', async (req, rep) => {
    requireAdmin(req.user, 'admins.manage');
    const b = z.object({ email: z.string().email(), name: z.string().min(1).max(80), password: z.string().min(12).max(200),
      permissions: z.array(z.enum(ADMIN_PERMISSIONS)).default(policy.defaultAdminPermissions) }).parse(req.body);
    const hash = await argon2.hash(b.password, ARGON);
    if ((await db.query('SELECT 1 FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL', [b.email])).rowCount) throw conflict('email_in_use');
    const r = await db.query(`INSERT INTO users (email, password_hash, display_name, role, admin_permissions) VALUES ($1,$2,$3,'admin',$4) RETURNING id`, [b.email, hash, b.name, b.permissions]);
    await audit(db, { actorType: 'admin', actorId: req.user!.userId, action: 'admin.admin_created', target: r.rows[0].id, ip: req.ip, meta: { permissions: b.permissions } });
    rep.code(201);
    return { id: r.rows[0].id };
  });

  app.put<{ Params: { uid: string } }>('/v1/admin/admins/:uid/permissions', async (req) => {
    requireAdmin(req.user, 'admins.manage');
    const uid = uuid.parse(req.params.uid);
    const b = z.object({ permissions: z.array(z.enum(ADMIN_PERMISSIONS)) }).parse(req.body);
    const r = await db.query(`UPDATE users SET admin_permissions = $2 WHERE id = $1 AND role = 'admin' RETURNING id`, [uid, b.permissions]);
    if (!r.rowCount) throw notFound();
    await audit(db, { actorType: 'admin', actorId: req.user!.userId, action: 'admin.permissions_changed', target: uid, ip: req.ip, meta: { permissions: b.permissions } });
    return { permissions: b.permissions };
  });
}
