package com.parentalplatform.child

import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.ArrayDeque

/**
 * Technical log buffer uploaded to the backend (lab diagnostics). Only technical events —
 * never content from other apps, messages, files or what the user types.
 */
object AppLog {
    private const val MAX = 500
    private val buf = ArrayDeque<JSONObject>()
    private var pendingErrors = 0

    @Synchronized private fun add(level: String, tag: String, msg: String) {
        if (buf.size >= MAX) buf.removeFirst()
        buf.addLast(JSONObject().put("level", level).put("tag", tag.take(40)).put("message", msg.take(1000)).put("time", Instant.now().toString()))
        if (level == "error" || level == "warn") pendingErrors++
    }

    fun i(tag: String, msg: String) { Log.i("PP-$tag", msg); add("info", tag, msg) }
    fun w(tag: String, msg: String, t: Throwable? = null) { Log.w("PP-$tag", msg, t); add("warn", tag, msg + (t?.let { ": ${it.javaClass.simpleName}: ${it.message}" } ?: "")) }
    fun e(tag: String, msg: String, t: Throwable? = null) { Log.e("PP-$tag", msg, t); add("error", tag, msg + (t?.let { ": ${it.javaClass.simpleName}: ${it.message}" } ?: "")) }

    val hasUrgent: Boolean @Synchronized get() = pendingErrors > 0

    /** Removes up to 200 entries for upload; call [restore] if the upload fails. */
    @Synchronized fun drain(): JSONArray {
        val out = JSONArray()
        while (buf.isNotEmpty() && out.length() < 200) out.put(buf.removeFirst())
        pendingErrors = 0
        return out
    }
    @Synchronized fun restore(entries: JSONArray) {
        for (i in entries.length() - 1 downTo 0) if (buf.size < MAX) buf.addFirst(entries.getJSONObject(i))
    }
}
