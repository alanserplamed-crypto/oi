package com.parentalplatform.child

import org.json.JSONArray
import org.json.JSONObject

/** Mirror of backend/src/policy.ts (cross-platform policy contract). */
data class Schedule(
    val id: String, val name: String, val kind: String,
    val days: Set<Int>, val startMin: Int, val endMin: Int,
    val allowedApps: Set<String>, val enabled: Boolean,
)
data class Grant(val date: String, val minutes: Int, val appId: String?)
data class Rules(
    val timezone: String = "America/Sao_Paulo",
    val dailyLimitMinutes: Int? = null,
    val blockedApps: Set<String> = emptySet(),
    val alwaysAllowedApps: Set<String> = emptySet(),
    val appLimits: Map<String, Int> = emptyMap(),
    val schedules: List<Schedule> = emptyList(),
    val grants: List<Grant> = emptyList(),
    val blockedDomains: Set<String> = emptySet(),
    val safeSearch: Boolean = true,
    val locationEnabled: Boolean = false,
    val locationIntervalMinutes: Int = 15,
    val locked: Boolean = false,
) {
    companion object {
        fun parse(o: JSONObject): Rules {
            fun strSet(a: JSONArray?) = (0 until (a?.length() ?: 0)).map { a!!.getString(it) }.toSet()
            fun hhmm(s: String) = s.substring(0, 2).toInt() * 60 + s.substring(3, 5).toInt()
            val web = o.optJSONObject("web")
            val loc = o.optJSONObject("location")
            val limits = o.optJSONArray("appLimits")
            val sch = o.optJSONArray("schedules")
            val gr = o.optJSONArray("grants")
            return Rules(
                timezone = o.optString("timezone", "America/Sao_Paulo"),
                dailyLimitMinutes = if (o.isNull("dailyLimitMinutes") || !o.has("dailyLimitMinutes")) null else o.getInt("dailyLimitMinutes"),
                blockedApps = strSet(o.optJSONArray("blockedApps")),
                alwaysAllowedApps = strSet(o.optJSONArray("alwaysAllowedApps")),
                appLimits = (0 until (limits?.length() ?: 0)).associate { val l = limits!!.getJSONObject(it); l.getString("appId") to l.getInt("minutesPerDay") },
                schedules = (0 until (sch?.length() ?: 0)).map {
                    val s = sch!!.getJSONObject(it)
                    val days = s.getJSONArray("days")
                    Schedule(s.getString("id"), s.getString("name"), s.getString("kind"),
                        (0 until days.length()).map { i -> days.getInt(i) }.toSet(),
                        hhmm(s.getString("start")), hhmm(s.getString("end")),
                        strSet(s.optJSONArray("allowedApps")), s.optBoolean("enabled", true))
                },
                grants = (0 until (gr?.length() ?: 0)).map {
                    val g = gr!!.getJSONObject(it)
                    Grant(g.getString("date"), g.getInt("minutes"), if (g.has("appId")) g.getString("appId") else null)
                },
                blockedDomains = strSet(web?.optJSONArray("blockedDomains")),
                safeSearch = web?.optBoolean("safeSearch", true) ?: true,
                locationEnabled = loc?.optBoolean("enabled", false) ?: false,
                locationIntervalMinutes = loc?.optInt("intervalMinutes", 15) ?: 15,
                locked = o.optBoolean("locked", false),
            )
        }
    }
}
