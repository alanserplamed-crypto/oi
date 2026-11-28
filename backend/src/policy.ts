import { z } from 'zod';

/**
 * Policy = the rules a supervised device enforces locally (works offline).
 * This is the cross-platform contract shared by Android, iOS and Windows agents.
 * See docs/protocol.md. App identifiers:
 *   android: package name (com.example.game)
 *   windows: lowercase executable name (game.exe)
 *   ios: opaque ApplicationToken handled on-device (FamilyControls); not stored here.
 */
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM');
const appId = z.string().min(1).max(200);
const domain = z.string().min(1).max(253).regex(/^[a-z0-9.-]+$/i).transform((d) => d.toLowerCase());

export const scheduleSchema = z.object({
  id: z.string().min(1).max(40),
  name: z.string().min(1).max(60),
  kind: z.enum(['sleep', 'study', 'custom']),
  /** 0 = Sunday ... 6 = Saturday */
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  start: hhmm,
  end: hhmm, // if end <= start, the window crosses midnight
  /** Apps still allowed during the window (e.g. phone, school apps). */
  allowedApps: z.array(appId).max(200).default([]),
  enabled: z.boolean().default(true),
});

export const rulesSchema = z.object({
  timezone: z.string().min(1).max(64).default('America/Sao_Paulo'),
  /** Total daily screen time limit in minutes; null = unlimited. */
  dailyLimitMinutes: z.number().int().min(0).max(1440).nullable().default(null),
  /** Apps/programs that are always blocked. */
  blockedApps: z.array(appId).max(500).default([]),
  /** Apps never counted/blocked (phone, SMS, the agent itself...). */
  alwaysAllowedApps: z.array(appId).max(200).default([]),
  appLimits: z.array(z.object({ appId, minutesPerDay: z.number().int().min(0).max(1440) })).max(200).default([]),
  schedules: z.array(scheduleSchema).max(30).default([]),
  /** Extra minutes granted by a guardian for a specific day (approved time requests). */
  grants: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), minutes: z.number().int().min(1).max(720), appId: appId.optional() })).max(60).default([]),
  web: z.object({
    blockedDomains: z.array(domain).max(2000).default([]),
    blockedCategories: z.array(z.enum(['adult', 'gambling', 'malware', 'social', 'games', 'violence'])).max(10).default([]),
    safeSearch: z.boolean().default(true),
  }).default({ blockedDomains: [], blockedCategories: [], safeSearch: true }),
  location: z.object({
    enabled: z.boolean().default(false),
    intervalMinutes: z.number().int().min(1).max(240).default(15),
  }).default({ enabled: false, intervalMinutes: 15 }),
  /** Instant lock toggled by the guardian ("pause device"). */
  locked: z.boolean().default(false),
});

export type Rules = z.infer<typeof rulesSchema>;

export const defaultRules = (): Rules => rulesSchema.parse({});

/** Keep only grants from the last 2 days to bound policy size. */
export function pruneGrants(rules: Rules, now = new Date()): Rules {
  const cutoff = new Date(now.getTime() - 2 * 86400_000).toISOString().slice(0, 10);
  return { ...rules, grants: rules.grants.filter((g) => g.date >= cutoff) };
}
