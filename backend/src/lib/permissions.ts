/**
 * Role-based access control.
 * - Guardians (role 'user') have every scope on families they are members of.
 * - Admins reach a family ONLY through an active admin_access_grant (identified, temporary, audited, revocable),
 *   restricted to the grant's scopes. Platform-level admin actions require admin permissions.
 * Everything here is configurable via env so it can be tightened before commercial launch.
 */
export const FAMILY_SCOPES = ['read', 'control', 'media', 'files'] as const;
export type FamilyScope = (typeof FAMILY_SCOPES)[number];

export const ADMIN_PERMISSIONS = [
  'families.read',    // list families/devices, versions, technical logs, diagnostics
  'families.write',   // create test families and guardian accounts, disable accounts
  'family.access',    // open a family panel through a temporary grant
  'admins.manage',    // create admins and edit their permissions
] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

export interface AdminPolicy {
  defaultAdminPermissions: AdminPermission[];
  grantAllowedScopes: FamilyScope[];
  grantMaxMinutes: number;
}

export function parseAdminPolicy(env: { ADMIN_DEFAULT_PERMISSIONS: string; ADMIN_GRANT_ALLOWED_SCOPES: string; ADMIN_GRANT_MAX_MINUTES: number }): AdminPolicy {
  const list = <T extends string>(s: string, allowed: readonly T[]) => s.split(',').map((x) => x.trim()).filter((x): x is T => (allowed as readonly string[]).includes(x));
  return {
    defaultAdminPermissions: list(env.ADMIN_DEFAULT_PERMISSIONS, ADMIN_PERMISSIONS),
    grantAllowedScopes: list(env.ADMIN_GRANT_ALLOWED_SCOPES, FAMILY_SCOPES),
    grantMaxMinutes: env.ADMIN_GRANT_MAX_MINUTES,
  };
}

export function effectiveAdminPermissions(role: string, stored: string[]): AdminPermission[] {
  if (role === 'superadmin') return [...ADMIN_PERMISSIONS];
  if (role !== 'admin') return [];
  return stored.filter((p): p is AdminPermission => (ADMIN_PERMISSIONS as readonly string[]).includes(p));
}
