package com.parentalplatform.child

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import java.time.ZoneId
import java.time.ZonedDateTime

class PolicyEngineTest {
    private val engine = PolicyEngine(setOf("com.parentalplatform.child", "com.android.dialer"))
    private val tz = ZoneId.of("America/Sao_Paulo")
    // 2026-11-25 is a Wednesday (index 3)
    private fun at(h: Int, m: Int, day: Int = 25) = ZonedDateTime.of(2026, 11, day, h, m, 0, 0, tz)

    @Test fun parsesBackendJson() {
        val r = Rules.parse(JSONObject("""{"timezone":"America/Sao_Paulo","dailyLimitMinutes":60,"blockedApps":["a"],"alwaysAllowedApps":[],
            "appLimits":[{"appId":"yt","minutesPerDay":30}],"schedules":[{"id":"s","name":"Dormir","kind":"sleep","days":[0,1,2,3,4,5,6],"start":"21:30","end":"07:00","allowedApps":["clock"],"enabled":true}],
            "grants":[{"date":"2026-11-25","minutes":15}],"web":{"blockedDomains":["x.com"],"blockedCategories":[],"safeSearch":true},
            "location":{"enabled":true,"intervalMinutes":10},"locked":false}"""))
        assertEquals(60, r.dailyLimitMinutes)
        assertEquals(1290, r.schedules[0].startMin)
        assertEquals(30, r.appLimits["yt"])
        assertEquals(null, r.grants[0].appId)
        assertEquals(true, r.locationEnabled)
        assertEquals(null, Rules.parse(JSONObject("""{"dailyLimitMinutes":null}""")).dailyLimitMinutes)
    }

    @Test fun exemptAndBlocked() {
        val r = Rules(blockedApps = setOf("game"), locked = false)
        assertEquals(Decision.Allowed, engine.decide(r, "com.android.dialer", at(12, 0), emptyMap()))
        assertEquals(Decision.Blocked(Reason.APP_BLOCKED), engine.decide(r, "game", at(12, 0), emptyMap()))
        assertEquals(Decision.Allowed, engine.decide(r, "other", at(12, 0), emptyMap()))
        assertEquals(Decision.Blocked(Reason.LOCKED), engine.decide(r.copy(locked = true), "other", at(12, 0), emptyMap()))
        assertEquals(Decision.Allowed, engine.decide(r.copy(locked = true), "com.android.dialer", at(12, 0), emptyMap()))
    }

    @Test fun overnightSchedule() {
        val sleep = Schedule("s", "Dormir", "sleep", setOf(3), 21 * 60 + 30, 7 * 60, setOf("clock"), true) // Wednesday night only
        val r = Rules(schedules = listOf(sleep))
        assertEquals(Decision.Blocked(Reason.SCHEDULE, "Dormir"), engine.decide(r, "yt", at(22, 0), emptyMap()))
        assertEquals(Decision.Blocked(Reason.SCHEDULE, "Dormir"), engine.decide(r, "yt", at(6, 59, day = 26), emptyMap())) // Thursday early morning
        assertEquals(Decision.Allowed, engine.decide(r, "yt", at(7, 0, day = 26), emptyMap()))
        assertEquals(Decision.Allowed, engine.decide(r, "yt", at(6, 0, day = 25), emptyMap())) // Tue night not scheduled
        assertEquals(Decision.Allowed, engine.decide(r, "clock", at(23, 0), emptyMap()))
        assertEquals(Decision.Allowed, engine.decide(r.copy(schedules = listOf(sleep.copy(enabled = false))), "yt", at(22, 0), emptyMap()))
    }

    @Test fun limitsAndGrants() {
        val r = Rules(dailyLimitMinutes = 60, appLimits = mapOf("yt" to 30))
        val usage = mapOf("yt" to 30 * 60L, "chat" to 20 * 60L, "com.android.dialer" to 3600L)
        assertEquals(Decision.Blocked(Reason.APP_LIMIT), engine.decide(r, "yt", at(12, 0), usage))
        assertEquals(Decision.Allowed, engine.decide(r, "chat", at(12, 0), usage)) // 50 min used, exempt dialer not counted
        assertEquals(10L, engine.remainingMinutes(r, at(12, 0), usage))
        val over = usage + ("chat" to 31 * 60L)
        assertEquals(Decision.Blocked(Reason.DAILY_LIMIT), engine.decide(r, "chat", at(12, 0), over))
        val granted = r.copy(grants = listOf(Grant("2026-11-25", 15, null), Grant("2026-11-24", 500, null), Grant("2026-11-25", 10, "yt")))
        assertEquals(Decision.Allowed, engine.decide(granted, "chat", at(12, 0), over))
        assertEquals(Decision.Allowed, engine.decide(granted, "yt", at(12, 0), usage))
        assertEquals(Decision.Blocked(Reason.APP_LIMIT), engine.decide(granted, "yt", at(12, 0), usage + ("yt" to 40 * 60L)))
    }
}
