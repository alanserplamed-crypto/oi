package com.parentalplatform.child

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File

/** Parses the JSON produced by the backend's zod schema (docs/contract/policy-examples.json). */
class ContractTest {
    private val examples = JSONObject(File("../../../docs/contract/policy-examples.json").readText())

    @Test fun defaultPolicy() {
        val r = Rules.parse(examples.getJSONObject("default"))
        assertEquals(Rules(), r)
    }

    @Test fun fullPolicy() {
        val r = Rules.parse(examples.getJSONObject("full"))
        assertEquals(90, r.dailyLimitMinutes)
        assertEquals(setOf("com.roblox.client", "roblox.exe"), r.blockedApps)
        assertEquals(45, r.appLimits["com.google.android.youtube"])
        assertEquals(21 * 60 + 30, r.schedules.single().startMin)
        assertEquals(7 * 60, r.schedules.single().endMin)
        assertEquals(setOf("example.com"), r.blockedDomains) // backend lowercases
        assertEquals(listOf(Grant("2026-11-28", 30, null), Grant("2026-11-28", 10, "com.google.android.youtube")), r.grants)
        assertEquals(10, r.locationIntervalMinutes)
    }
}
