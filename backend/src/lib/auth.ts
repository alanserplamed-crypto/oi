import { SignJWT, jwtVerify } from 'jose';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db.js';
import { ACCESS_TOKEN_TTL_SECONDS } from '../config.js';
import { sha256 } from './crypto.js';
import { forbidden, unauthorized } from './errors.js';

export interface UserPrincipal { kind: 'user'; userId: string; sessionChain: string; familyIds: string[] }
export interface DevicePrincipal { kind: 'device'; deviceId: string; familyId: string; childId: string; platform: string }

declare module 'fastify' {
  interface FastifyRequest {
    user?: UserPrincipal;
    device?: DevicePrincipal;
  }
}

export class TokenService {
  private key: Uint8Array;
  constructor(secret: string) { this.key = new TextEncoder().encode(secret); }

  async signAccess(userId: string, chainId: string): Promise<string> {
    return new SignJWT({ sid: chainId, typ: 'access' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuedAt()
      .setIssuer('parental-platform')
      .setAudience('parental-platform:guardian')
      .setExpirationTime(`${ACCESS_TOKEN_TTL_SECONDS}s`)
      .sign(this.key);
  }

  async verifyAccess(token: string): Promise<{ userId: string; chainId: string }> {
    const { payload } = await jwtVerify(token, this.key, {
      algorithms: ['HS256'], issuer: 'parental-platform', audience: 'parental-platform:guardian',
    });
    if (payload.typ !== 'access' || typeof payload.sub !== 'string' || typeof payload.sid !== 'string') throw new Error('bad token');
    return { userId: payload.sub, chainId: payload.sid };
  }
}

export function bearer(req: { headers: Record<string, unknown> }): string | null {
  const h = req.headers['authorization'];
  if (typeof h !== 'string') return null;
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m?.[1]?.trim() ?? null;
}

/** Resolves a guardian access token. Checks the session chain is not revoked (immediate logout). */
export async function resolveUser(db: Db, tokens: TokenService, token: string): Promise<UserPrincipal | null> {
  let claims;
  try { claims = await tokens.verifyAccess(token); } catch { return null; }
  const r = await db.query(
    `SELECT u.id, array_remove(array_agg(fm.family_id), NULL) AS families
       FROM users u
       LEFT JOIN family_members fm ON fm.user_id = u.id
      WHERE u.id = $1 AND u.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM refresh_tokens rt WHERE rt.chain_id = $2 AND rt.user_id = u.id AND rt.revoked_at IS NULL)
      GROUP BY u.id`,
    [claims.userId, claims.chainId],
  );
  const row = r.rows[0];
  if (!row) return null;
  return { kind: 'user', userId: row.id, sessionChain: claims.chainId, familyIds: row.families };
}

export async function resolveDevice(db: Db, token: string): Promise<DevicePrincipal | null> {
  const r = await db.query(
    'SELECT id, family_id, child_id, platform FROM devices WHERE token_hash = $1 AND revoked_at IS NULL',
    [sha256(token)],
  );
  const row = r.rows[0];
  if (!row) return null;
  return { kind: 'device', deviceId: row.id, familyId: row.family_id, childId: row.child_id, platform: row.platform };
}

export function requireUser(db: Db, tokens: TokenService) {
  return async (req: FastifyRequest, _rep: FastifyReply) => {
    const t = bearer(req);
    if (!t) throw unauthorized();
    const u = await resolveUser(db, tokens, t);
    if (!u) throw unauthorized('invalid_token');
    req.user = u;
  };
}

export function requireDevice(db: Db) {
  return async (req: FastifyRequest, _rep: FastifyReply) => {
    const t = bearer(req);
    if (!t) throw unauthorized();
    const d = await resolveDevice(db, t);
    if (!d) throw unauthorized('invalid_device_token');
    req.device = d;
  };
}

/** Authorization: the guardian must be a member of the family. */
export function assertFamily(user: UserPrincipal | undefined, familyId: string): void {
  if (!user || !user.familyIds.includes(familyId)) throw forbidden();
}
