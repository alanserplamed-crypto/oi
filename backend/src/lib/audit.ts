import type { Queryable } from '../db.js';

export interface AuditEntry {
  familyId?: string | null;
  actorType: 'user' | 'admin' | 'device' | 'system';
  viaGrant?: string | null;
  actorId?: string | null;
  action: string;
  target?: string | null;
  ip?: string | null;
  meta?: Record<string, unknown>;
}

export async function audit(db: Queryable, e: AuditEntry): Promise<void> {
  await db.query(
    'INSERT INTO audit_log(family_id, actor_type, actor_id, action, target, ip, meta, via_grant) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [e.familyId ?? null, e.viaGrant ? 'admin' : e.actorType, e.actorId ?? null, e.action, e.target ?? null, e.ip ?? null, JSON.stringify(e.meta ?? {}), e.viaGrant ?? null],
  );
}
