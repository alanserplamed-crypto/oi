package com.parentalplatform.child

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

class ApiException(val status: Int, val error: String) : IOException("HTTP $status: $error")

/** Blocking REST client — call from background threads only. */
class Api(private val server: String, private val token: String?) {
    fun get(path: String): JSONObject = exec(Request.Builder().url(url(path)).get())
    fun post(path: String, body: JSONObject): JSONObject = exec(Request.Builder().url(url(path)).post(body.toString().toRequestBody(JSON)))
    fun put(path: String, body: JSONObject): JSONObject = exec(Request.Builder().url(url(path)).put(body.toString().toRequestBody(JSON)))

    private fun url(path: String) = server.trimEnd('/') + path
    private fun exec(b: Request.Builder): JSONObject {
        token?.let { b.header("Authorization", "Bearer $it") }
        b.header("User-Agent", "parental-platform-child-android/${BuildConfig.VERSION_NAME}")
        client.newCall(b.build()).execute().use { r ->
            val text = r.body?.string().orEmpty()
            if (!r.isSuccessful) throw ApiException(r.code, runCatching { JSONObject(text).optString("error") }.getOrDefault(text.take(100)))
            return if (text.isBlank()) JSONObject() else JSONObject(text)
        }
    }

    companion object {
        private val JSON = "application/json".toMediaType()
        val client: OkHttpClient = OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS).readTimeout(30, TimeUnit.SECONDS)
            .pingInterval(25, TimeUnit.SECONDS) // WebSocket keepalive (server also pings every 30s)
            .build()
        /** Realtime channel: shorter keepalive so a dead socket is noticed well inside the server's reconnection grace (60 s). */
        val wsClient: OkHttpClient = client.newBuilder().pingInterval(15, TimeUnit.SECONDS).build()
    }
}
