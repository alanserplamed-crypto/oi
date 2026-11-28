import { SignJWT, jwtVerify } from 'jose';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db.js';
import { ACCESS_TOKEN_TTL_SECONDS } from '../config.js';
import { sha256 } from './crypto.js';
import { forbidden, unauthorized } from './errors.js';
import { effectiveAdminPermissions, type AdminPermission, type FamilyScope } from './permissions.js';

export interface GrantInfo { grantId: string; scopes: FamilyScope[]; expiresAt: string }
export interface UserPrincipal {
  kind: 'user'; userId: string; sessionChain: string; role: 'user' | 'admin' | 'superadmin';
  /** Families the user belongs to as guardian. */
  memberFamilyIds: string[];
  /** Families reachable through active admin grants. */
  grants: Record<string, GrantInfo>;
  /** memberFamilyIds + granted families (used for realtime subscriptions). */
  familyIds: string[];
  adminPermissions: AdminPermission[];
}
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
  return principalFor(db, claims.userId, claims.chainId);
}

/** Loads a guardian/admin principal; checks the session chain is not revoked (immediate logout). */
export async function principalFor(db: Db, userId: string, chainId: string): Promise<UserPrincipal | null> {
  const r = await db.query(
    `SELECT u.id, u.role, u.admin_permissions,
            coalesce((SELECT array_agg(fm.family_id) FROM family_members fm WHERE fm.user_id = u.id), '{}') AS families,
            coalesce((SELECT json_agg(json_build_object('grantId', g.id, 'familyId', g.family_id, 'scopes', g.scopes, 'expiresAt', g.expires_at))
                        FROM admin_access_grants g WHERE g.admin_id = u.id AND g.revoked_at IS NULL AND g.expires_at > now()), '[]') AS grants
       FROM users u
      WHERE u.id = $1 AND u.deleted_at IS NULL AND u.disabled_at IS NULL
        AND EXISTS (SELECT 1 FROM refresh_tokens rt WHERE rt.chain_id = $2 AND rt.user_id = u.id AND rt.revoked_at IS NULL)`,
    [userId, chainId],
  );
  const row = r.rows[0];
  if (!row) return null;
  const isAdmin = row.role === 'admin' || row.role === 'superadmin';
  const grants: Record<string, GrantInfo> = {};
  if (isAdmin) for (const g of row.grants) grants[g.familyId] = { grantId: g.grantId, scopes: g.scopes, expiresAt: g.expiresAt };
  const member = row.families as string[];
  return {
    kind: 'user', userId: row.id, sessionChain: chainId, role: row.role, memberFamilyIds: member, grants,
    familyIds: [...new Set([...member, ...Object.keys(grants)])],
    adminPermissions: effectiveAdminPermissions(row.role, row.admin_permissions),
  };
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

export interface FamilyAccess { familyId: string; viaGrant: string | null }

/**
 * Authorization for family-scoped data. Guardians: membership. Admins: an active grant that includes `scope`.
 * Returns the access descriptor used for audit (via_grant).
 */
export function assertFamily(user: UserPrincipal | undefined, familyId: string, scope: FamilyScope = 'read'): FamilyAccess {
  if (!user) throw forbidden();
  if (user.memberFamilyIds.includes(familyId)) return { familyId, viaGrant: null };
  const g = user.grants[familyId];
  if (g && g.scopes.includes(scope) && new Date(g.expiresAt) > new Date()) return { familyId, viaGrant: g.grantId };
  throw forbidden(g ? 'grant_scope_missing' : 'forbidden');
}

export function requireAdmin(user: UserPrincipal | undefined, perm: AdminPermission): void {
  if (!user || !user.adminPermissions.includes(perm)) throw forbidden('admin_permission_required');
}
