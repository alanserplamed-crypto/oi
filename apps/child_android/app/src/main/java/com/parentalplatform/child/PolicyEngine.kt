package com.parentalplatform.child

import java.time.DayOfWeek
import java.time.ZonedDateTime

sealed class Decision {
    object Allowed : Decision()
    data class Blocked(val reason: Reason, val detail: String? = null) : Decision()
}
enum class Reason { LOCKED, APP_BLOCKED, SCHEDULE, APP_LIMIT, DAILY_LIMIT }

/**
 * Pure decision function: given the rules, local time and today's usage, may [pkg] be in the foreground?
 * Runs entirely on-device, so rules keep working offline.
 */
class PolicyEngine(private val exemptPackages: Set<String>) {

    fun decide(rules: Rules, pkg: String, now: ZonedDateTime, usageSeconds: Map<String, Long>, localLock: Boolean = false): Decision {
        if (pkg in exemptPackages || pkg in rules.alwaysAllowedApps) return Decision.Allowed
        if (rules.locked || localLock) return Decision.Blocked(Reason.LOCKED)
        if (pkg in rules.blockedApps) return Decision.Blocked(Reason.APP_BLOCKED)

        activeSchedule(rules, now)?.let { s -> if (pkg !in s.allowedApps) return Decision.Blocked(Reason.SCHEDULE, s.name) }

        val today = now.toLocalDate().toString()
        rules.appLimits[pkg]?.let { limitMin ->
            val bonus = rules.grants.filter { it.date == today && it.appId == pkg }.sumOf { it.minutes }
            if ((usageSeconds[pkg] ?: 0L) >= (limitMin + bonus) * 60L) return Decision.Blocked(Reason.APP_LIMIT)
        }
        rules.dailyLimitMinutes?.let { limitMin ->
            if (usedSeconds(rules, usageSeconds) >= (limitMin + generalBonus(rules, today)) * 60L) return Decision.Blocked(Reason.DAILY_LIMIT)
        }
        return Decision.Allowed
    }

    /** Remaining minutes of the daily budget, or null when unlimited. */
    fun remainingMinutes(rules: Rules, now: ZonedDateTime, usageSeconds: Map<String, Long>): Long? {
        val limit = rules.dailyLimitMinutes ?: return null
        val total = (limit + generalBonus(rules, now.toLocalDate().toString())) * 60L
        return ((total - usedSeconds(rules, usageSeconds)).coerceAtLeast(0)) / 60
    }

    fun activeSchedule(rules: Rules, now: ZonedDateTime): Schedule? {
        val minute = now.hour * 60 + now.minute
        val dow = dayIndex(now.dayOfWeek)
        val yesterday = (dow + 6) % 7
        return rules.schedules.firstOrNull { s ->
            if (!s.enabled) return@firstOrNull false
            if (s.startMin < s.endMin) dow in s.days && minute >= s.startMin && minute < s.endMin
            else // crosses midnight: e.g. 21:00-07:00. Evening part belongs to the start day.
                (dow in s.days && minute >= s.startMin) || (yesterday in s.days && minute < s.endMin)
        }
    }

    private fun usedSeconds(rules: Rules, usage: Map<String, Long>) =
        usage.filterKeys { it !in exemptPackages && it !in rules.alwaysAllowedApps }.values.sum()

    private fun generalBonus(rules: Rules, today: String) = rules.grants.filter { it.date == today && it.appId == null }.sumOf { it.minutes }

    companion object {
        /** Backend convention: 0 = Sunday ... 6 = Saturday. */
        fun dayIndex(d: DayOfWeek) = d.value % 7
    }
}
