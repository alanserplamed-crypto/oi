import type { FastifyInstance } from 'fastify';
import argon2 from 'argon2';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { tx, type Db } from '../db.js';
import { REFRESH_TOKEN_TTL_DAYS, ACCESS_TOKEN_TTL_SECONDS } from '../config.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { audit } from '../lib/audit.js';
import { conflict, unauthorized } from '../lib/errors.js';
import { requireUser, type TokenService } from '../lib/auth.js';
import type { Queryable } from '../db.js';

export const ARGON = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
// Pre-computed hash used to equalise timing when the email does not exist.
let DUMMY_HASH: string | null = null;

const registerBody = z.object({
  email: z.string().email().max(254),
  password: z.string().min(10).max(200),
  displayName: z.string().min(1).max(80),
  familyName: z.string().min(1).max(80).optional(),
});
const loginBody = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(200) });
const refreshBody = z.object({ refreshToken: z.string().min(20).max(200) });

export async function issueSession(db: Queryable, tokens: TokenService, userId: string, userAgent: string | undefined, chainId = randomUUID()) {
  const refresh = randomToken(32);
  await db.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, chain_id, user_agent, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))`,
    [userId, sha256(refresh), chainId, userAgent?.slice(0, 200) ?? null, REFRESH_TOKEN_TTL_DAYS],
  );
  return { accessToken: await tokens.signAccess(userId, chainId), refreshToken: refresh, expiresIn: ACCESS_TOKEN_TTL_SECONDS };
}

export async function authRoutes(app: FastifyInstance, { db, tokens }: { db: Db; tokens: TokenService }) {
  const strict = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  app.post('/v1/auth/register', strict, async (req, rep) => {
    const b = registerBody.parse(req.body);
    const hash = await argon2.hash(b.password, ARGON);
    const out = await tx(db, async (c) => {
      const exists = await c.query('SELECT 1 FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL', [b.email]);
      if (exists.rowCount) throw conflict('email_in_use');
      const u = await c.query('INSERT INTO users (email, password_hash, display_name) VALUES ($1,$2,$3) RETURNING id', [b.email, hash, b.displayName]);
      const userId = u.rows[0].id as string;
      const f = await c.query('INSERT INTO families (name) VALUES ($1) RETURNING id', [b.familyName ?? `Família de ${b.displayName}`]);
      const familyId = f.rows[0].id as string;
      await c.query(`INSERT INTO family_members (family_id, user_id, role) VALUES ($1,$2,'owner')`, [familyId, userId]);
      await audit(c, { familyId, actorType: 'user', actorId: userId, action: 'user.register', ip: req.ip });
      const session = await issueSession(c, tokens, userId, req.headers['user-agent']);
      return { userId, familyId, ...session };
    });
    rep.code(201);
    return out;
  });

  app.post('/v1/auth/login', strict, async (req) => {
    const b = loginBody.parse(req.body);
    const r = await db.query('SELECT id, password_hash FROM users WHERE lower(email) = lower($1) AND deleted_at IS NULL AND disabled_at IS NULL', [b.email]);
    const row = r.rows[0];
    if (!row) {
      DUMMY_HASH ??= await argon2.hash('dummy-password-for-timing', ARGON);
      await argon2.verify(DUMMY_HASH, b.password).catch(() => false);
      await audit(db, { actorType: 'system', action: 'auth.login_failed', ip: req.ip, meta: { reason: 'unknown_email' } });
      throw unauthorized('invalid_credentials');
    }
    if (!(await argon2.verify(row.password_hash, b.password))) {
      await audit(db, { actorType: 'user', actorId: row.id, action: 'auth.login_failed', ip: req.ip });
      throw unauthorized('invalid_credentials');
    }
    await audit(db, { actorType: 'user', actorId: row.id, action: 'auth.login', ip: req.ip });
    return { userId: row.id, ...(await issueSession(db, tokens, row.id, req.headers['user-agent'])) };
  });

  // Refresh-token rotation with reuse detection.
  app.post('/v1/auth/refresh', strict, async (req) => {
    const b = refreshBody.parse(req.body);
    const out = await tx(db, async (c) => {
      const r = await c.query(
        'SELECT id, user_id, chain_id, expires_at, rotated_at, revoked_at FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE',
        [sha256(b.refreshToken)]);
      const t = r.rows[0];
      if (!t || t.revoked_at || new Date(t.expires_at) < new Date()) throw unauthorized('invalid_refresh_token');
      if (t.rotated_at) {
        // Reuse of an already-rotated token: likely theft. Kill the whole chain.
        await c.query('UPDATE refresh_tokens SET revoked_at = now() WHERE chain_id = $1 AND revoked_at IS NULL', [t.chain_id]);
        await audit(c, { actorType: 'user', actorId: t.user_id, action: 'auth.refresh_reuse_detected', ip: req.ip });
        return null; // must COMMIT the revocation, so don't throw inside the transaction
      }
      await c.query('UPDATE refresh_tokens SET rotated_at = now() WHERE id = $1', [t.id]);
      return { userId: t.user_id, ...(await issueSession(c, tokens, t.user_id, req.headers['user-agent'], t.chain_id)) };
    });
    if (!out) throw unauthorized('invalid_refresh_token');
    return out;
  });

  app.post('/v1/auth/logout', { preHandler: requireUser(db, tokens) }, async (req, rep) => {
    await db.query('UPDATE refresh_tokens SET revoked_at = now() WHERE chain_id = $1 AND revoked_at IS NULL', [req.user!.sessionChain]);
    await audit(db, { actorType: 'user', actorId: req.user!.userId, action: 'auth.logout', ip: req.ip });
    rep.code(204);
  });

  app.get('/v1/me', { preHandler: requireUser(db, tokens) }, async (req) => {
    const u = await db.query('SELECT id, email, display_name AS "displayName", created_at AS "createdAt" FROM users WHERE id = $1', [req.user!.userId]);
    const f = await db.query(
      `SELECT f.id, f.name, fm.role FROM families f JOIN family_members fm ON fm.family_id = f.id WHERE fm.user_id = $1 ORDER BY f.created_at`,
      [req.user!.userId]);
    return { user: { ...u.rows[0], role: req.user!.role }, families: f.rows, adminPermissions: req.user!.adminPermissions, grants: req.user!.grants };
  });

  app.get('/v1/me/sessions', { preHandler: requireUser(db, tokens) }, async (req) => {
    const r = await db.query(
      `SELECT chain_id AS id, min(created_at) AS "createdAt", max(created_at) AS "lastUsedAt", max(user_agent) AS "userAgent"
         FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()
        GROUP BY chain_id ORDER BY 3 DESC`, [req.user!.userId]);
    return { sessions: r.rows.map((s) => ({ ...s, current: s.id === req.user!.sessionChain })) };
  });

  app.delete<{ Params: { id: string } }>('/v1/me/sessions/:id', { preHandler: requireUser(db, tokens) }, async (req, rep) => {
    const id = z.string().uuid().parse(req.params.id);
    await db.query('UPDATE refresh_tokens SET revoked_at = now() WHERE chain_id = $1 AND user_id = $2 AND revoked_at IS NULL', [id, req.user!.userId]);
    await audit(db, { actorType: 'user', actorId: req.user!.userId, action: 'auth.session_revoked', target: id, ip: req.ip });
    rep.code(204);
  });

  // LGPD: account deletion. Families where the user is the only member are deleted with all their data.
  app.delete('/v1/me', { preHandler: requireUser(db, tokens) }, async (req, rep) => {
    const body = z.object({ password: z.string().min(1) }).parse(req.body);
    const userId = req.user!.userId;
    const r = await db.query('SELECT password_hash FROM users WHERE id = $1', [userId]);
    if (!(await argon2.verify(r.rows[0].password_hash, body.password))) throw unauthorized('invalid_credentials');
    await tx(db, async (c) => {
      await c.query(
        `DELETE FROM families f WHERE f.id IN (SELECT family_id FROM family_members WHERE user_id = $1)
           AND (SELECT count(*) FROM family_members m WHERE m.family_id = f.id) = 1`, [userId]);
      await c.query('DELETE FROM users WHERE id = $1', [userId]);
      await audit(c, { actorType: 'user', actorId: userId, action: 'user.deleted', ip: req.ip });
    });
    rep.code(204);
  });
}
