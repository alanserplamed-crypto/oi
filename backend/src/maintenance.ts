import type { Config } from './config.js';
import { OFFLINE_ALERT_AFTER_MINUTES } from './config.js';
import type { Db } from './db.js';
import type { Hub } from './hub.js';
import { createAlert } from './services.js';

/** Data retention (LGPD minimisation) — deletes telemetry older than configured windows. */
export async function runRetention(db: Db, cfg: Config) {
  const q = (sql: string, days: number) => db.query(sql, [days]).then((r) => r.rowCount ?? 0);
  return {
    locations: await q(`DELETE FROM locations WHERE recorded_at < now() - make_interval(days => $1)`, cfg.RETENTION_LOCATION_DAYS),
    usage: await q(`DELETE FROM app_usage_daily WHERE day < (now() - make_interval(days => $1))::date`, cfg.RETENTION_USAGE_DAYS),
    alerts: await q(`DELETE FROM alerts WHERE created_at < now() - make_interval(days => $1)`, cfg.RETENTION_ALERT_DAYS),
    audit: await q(`DELETE FROM audit_log WHERE created_at < now() - make_interval(days => $1)`, cfg.RETENTION_AUDIT_DAYS),
    pairing: await q(`DELETE FROM pairing_codes WHERE expires_at < now() - make_interval(days => $1)`, 7),
    commands: await q(`DELETE FROM commands WHERE created_at < now() - make_interval(days => $1)`, 30),
    deviceLogs: await q(`DELETE FROM device_logs WHERE created_at < now() - make_interval(days => $1)`, cfg.RETENTION_DEVICE_LOG_DAYS),
    mediaSessions: await q(`DELETE FROM media_sessions WHERE created_at < now() - make_interval(days => $1)`, 90),
    grants: await q(`DELETE FROM admin_access_grants WHERE expires_at < now() - make_interval(days => $1)`, cfg.RETENTION_AUDIT_DAYS),
    refresh: await q(`DELETE FROM refresh_tokens WHERE expires_at < now() - make_interval(days => $1)`, 7),
  };
}

/** Raises one "device_offline" alert per offline period. */
export async function checkOfflineDevices(db: Db, hub: Hub) {
  const r = await db.query(
    `SELECT id, family_id, child_id, name, last_seen_at FROM devices
      WHERE revoked_at IS NULL AND offline_alerted_at IS NULL
        AND last_seen_at < now() - make_interval(mins => $1)`, [OFFLINE_ALERT_AFTER_MINUTES]);
  for (const d of r.rows) {
    if (hub.isDeviceOnline(d.id)) continue;
    await db.query('UPDATE devices SET offline_alerted_at = now() WHERE id = $1', [d.id]);
    await createAlert({ db, hub }, { familyId: d.family_id, deviceId: d.id, childId: d.child_id, type: 'device_offline', payload: { name: d.name, lastSeenAt: d.last_seen_at } });
  }
}
