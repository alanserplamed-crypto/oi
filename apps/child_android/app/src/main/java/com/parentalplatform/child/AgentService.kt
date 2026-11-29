package com.parentalplatform.child

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.RingtoneManager
import android.net.ConnectivityManager
import android.net.Network
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

/**
 * Always-visible foreground service: keeps the realtime channel, reports status/usage/location,
 * executes guardian commands and periodically re-checks the foreground app against the policy.
 */
class AgentService : Service() {
    private lateinit var store: Store
    private lateinit var worker: Handler
    private var ws: WebSocket? = null
    private var backoffMs = 2_000L
    private var lastUsageReport = 0L
    private var lastLocationReport = 0L
    private var lastLogUpload = 0L
    @Volatile var connected = false; private set

    override fun onCreate() {
        super.onCreate()
        store = Store(this)
        instance = this
        worker = Handler(HandlerThread("pp-agent").apply { start() }.looper)
        startForegroundCompat()
        (getSystemService(CONNECTIVITY_SERVICE) as ConnectivityManager).registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            private var last: Network? = null
            override fun onAvailable(network: Network) {
                worker.post {
                    val changed = last != null && last != network
                    last = network
                    if (!connected) { backoffMs = 2_000; connect() }
                    // Default network switched (Wi-Fi <-> mobile) during a live session: the old socket is probably dead
                    // but would take up to a ping interval to notice. Reconnect now so the server's grace period isn't wasted.
                    else if (changed && MediaService.activeSessionId != null) { AppLog.i("ws", "network changed during live session; reconnecting"); ws?.cancel() }
                }
            }
        })
        worker.post { connect() }
        worker.postDelayed(tick, 5_000)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!store.isPaired) { stopSelf(); return START_NOT_STICKY }
        startForegroundCompat()
        if (intent?.action == ACTION_REPORT_NOW) worker.post { reportStatus(); reportUsage(force = true) }
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        instance = null
        ws?.close(1000, "service stopped")
        worker.looper.quitSafely()
        super.onDestroy()
    }

    // ---------------- realtime channel ----------------
    private fun connect() {
        val server = store.server ?: return
        val token = store.token ?: return
        ws?.cancel()
        val url = server.trimEnd('/').replaceFirst("http", "ws") + "/v1/ws"
        val req = Request.Builder().url(url).header("Authorization", "Bearer $token").build()
        ws = Api.wsClient.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                connected = true; backoffMs = 2_000
                AppLog.i("ws", "connected")
                updateNotification()
                worker.post { resumeOrReportMedia(webSocket); reportStatus(); reportUsage(force = true) }
            }
            override fun onMessage(webSocket: WebSocket, text: String) { worker.post { handle(JSONObject(text)) } }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = onDown(code)
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = onDown(response?.code ?: 0, t)
        })
    }

    private fun onDown(code: Int, t: Throwable? = null) {
        connected = false
        updateNotification()
        if (code == 4001 || code == 401) { onRevoked(); return }
        AppLog.w("ws", "down code=$code ${t?.message ?: ""}")
        MediaService.instance?.onSignalingDown()
        // During a live session retry fast (the server keeps it only for its grace period); otherwise back off to save battery.
        val delay = if (MediaService.activeSessionId != null) backoffMs.coerceAtMost(2_000) else backoffMs
        worker.postDelayed({ connect() }, delay)
        backoffMs = (backoffMs * 2).coerceAtMost(5 * 60_000L)
    }

    /**
     * After (re)connecting: a running session asks the server to resume it; a session recorded as active whose
     * service is gone (process killed by the OS, force-stop, permission revoked) is reported with the real cause.
     */
    private fun resumeOrReportMedia(socket: WebSocket) {
        val live = MediaService.activeSessionId
        if (live != null) { socket.send(JSONObject().put("type", "media_resume").put("sessionId", live).toString()); return }
        val (id, startedAt) = store.activeMedia ?: return
        val (reason, detail) = lastExit(startedAt)
        AppLog.w("media", "session ${id.take(8)} was lost: $reason $detail")
        socket.send(JSONObject().put("type", "media_end").put("sessionId", id).put("reason", reason).put("postMortem", true).put("error", detail.take(500)).toString())
        store.clearActiveMedia()
    }

    private fun lastExit(since: Long): Pair<String, String> {
        if (Build.VERSION.SDK_INT < 30) return "process_killed:unknown" to "Android ${Build.VERSION.RELEASE}: ApplicationExitInfo needs Android 11+"
        val am = getSystemService(android.app.ActivityManager::class.java)
        val e = runCatching { am.getHistoricalProcessExitReasons(packageName, 0, 5) }.getOrNull()?.firstOrNull { it.timestamp >= since }
            ?: return "process_killed:unknown" to "no exit record after session start"
        return ExitReasons.code(e.reason) to "ApplicationExitInfo reason=${e.reason} status=${e.status} importance=${e.importance} desc=${e.description ?: "-"}"
    }

    private fun handle(m: JSONObject) {
        when (m.optString("type")) {
            "hello", "policy" -> m.optJSONObject("policy")?.let { applyPolicy(it) }
            "command" -> runCommand(m.getJSONObject("command"))
            "time_request_decision" -> notifyChild(
                if (m.optBoolean("approved")) "Pedido aprovado: +${m.optInt("minutes")} min" else "Pedido de mais tempo recusado", null)
            "revoked" -> onRevoked()
            "media_request" -> onMediaRequest(m.getJSONObject("session"))
            "signal" -> MediaService.instance?.onSignal(m.getJSONObject("data"))
            "media_end" -> {
                val id = m.optString("sessionId")
                MediaConsentActivity.closeIfFor(id)
                if (MediaService.activeSessionId == id) MediaService.instance?.endFromServer(m.optString("reason"))
                else if (store.activeMedia?.first == id) store.clearActiveMedia()
            }
            "media_resumed" -> if (MediaService.activeSessionId == m.optString("sessionId")) MediaService.instance?.onResumed(m.optJSONArray("iceServers"))
        }
    }

    private fun applyPolicy(p: JSONObject) {
        val version = p.optInt("version")
        store.saveRulesJson(p.getJSONObject("rules"), version)
        BlockerService.instance?.recheck()
        worker.post { reportStatus() }
    }

    private fun runCommand(c: JSONObject) {
        val id = c.getString("id")
        ws?.send(JSONObject().put("type", "ack").put("commandId", id).toString())
        val result = JSONObject()
        var ok = true
        when (c.getString("type")) {
            "ping" -> result.put("pong", true).put("battery", battery().first)
            "sync_policy" -> runCatching { applyPolicy(api().get("/v1/device/policy")) }.onFailure { ok = false; result.put("error", it.message) }
            "locate" -> {
                Locator.current(this) { loc ->
                    worker.post {
                        if (loc == null) finish(id, false, JSONObject().put("error", "location_unavailable"))
                        else {
                            val posted = runCatching { postLocation(loc.latitude, loc.longitude, loc.accuracy.toDouble(), loc.time) }.isSuccess
                            finish(id, true, JSONObject().put("lat", loc.latitude).put("lng", loc.longitude).put("accuracy", loc.accuracy).put("stored", posted))
                        }
                    }
                }
                return
            }
            "ring" -> ring()
            "message" -> notifyChild("Mensagem dos responsáveis", c.optJSONObject("payload")?.optString("text")?.take(500))
            "lock_now" -> { store.localLock = true; BlockerService.instance?.recheck() }
            "unlock" -> { store.localLock = false }
            "self_test" -> result.put("report", Diagnostics.run(this))
            "upload_logs" -> { AppLog.i("agent", "log upload requested"); result.put("uploaded", uploadLogs()) }
            "file_request" -> {
                val p = c.optJSONObject("payload") ?: JSONObject()
                notifyChild("Pedido de arquivo dos responsáveis", p.optString("message").take(300) + "\nToque para escolher (ou ignore).",
                    Intent(this, ShareActivity::class.java).putExtra("requestMessage", p.optString("message")).putExtra("category", p.optString("category")))
                result.put("notified", true)
            }
            else -> { ok = false; result.put("error", "unsupported") }
        }
        finish(id, ok, result)
    }

    private fun finish(id: String, ok: Boolean, result: JSONObject) {
        runCatching { api().post("/v1/device/commands/$id/result", JSONObject().put("status", if (ok) "done" else "failed").put("result", result)) }
            .onFailure { AppLog.w("command", "result upload failed", it) }
    }

    // ---------------- periodic work ----------------
    private val tick = object : Runnable {
        override fun run() {
            runCatching {
                BlockerService.instance?.recheck()
                reportUsage(force = false)
                val rules = store.rules
                if (rules.locationEnabled && System.currentTimeMillis() - lastLocationReport > rules.locationIntervalMinutes * 60_000L) {
                    lastLocationReport = System.currentTimeMillis()
                    Locator.current(this@AgentService) { l -> l?.let { worker.post { runCatching { postLocation(it.latitude, it.longitude, it.accuracy.toDouble(), it.time) } } } }
                }
                if (connected) ws?.send("""{"type":"ping"}""")
                if (AppLog.hasUrgent || System.currentTimeMillis() - lastLogUpload > 5 * 60_000) uploadLogs()
            }.onFailure { AppLog.w("agent", "tick failed", it) }
            worker.postDelayed(this, 30_000)
        }
    }

    fun reportStatus() {
        runCatching {
            val (level, charging) = battery()
            api().post("/v1/device/status", JSONObject()
                .put("batteryLevel", level).put("charging", charging).put("network", networkType())
                .put("permissions", Permissions.snapshot(this)).put("policyVersion", store.policyVersion)
                .put("appVersion", BuildConfig.VERSION_NAME).put("osVersion", "Android ${Build.VERSION.RELEASE}"))
        }.onFailure { if (it is ApiException && it.status == 401) onRevoked() else AppLog.w("status", "report failed", it) }
    }

    private fun reportUsage(force: Boolean) {
        if (!force && System.currentTimeMillis() - lastUsageReport < 10 * 60_000) return
        val zone = zone()
        val usage = Usage.today(this, zone)
        if (usage.isEmpty()) return
        lastUsageReport = System.currentTimeMillis()
        val apps = JSONArray()
        usage.entries.sortedByDescending { it.value }.take(300).forEach { (pkg, s) ->
            apps.put(JSONObject().put("appId", pkg).put("seconds", s.coerceAtMost(86400)).apply { Usage.label(this@AgentService, pkg)?.let { put("label", it.take(120)) } })
        }
        runCatching { api().post("/v1/device/usage", JSONObject().put("day", ZonedDateTime.now(zone).toLocalDate().toString()).put("apps", apps)) }
            .onFailure { AppLog.w("usage", "report failed", it) }
    }

    private fun postLocation(lat: Double, lng: Double, acc: Double, time: Long) {
        api().post("/v1/device/locations", JSONObject().put("fixes", JSONArray().put(
            JSONObject().put("lat", lat).put("lng", lng).put("accuracy", acc).put("recordedAt", Instant.ofEpochMilli(time).toString()))))
    }

    /** Child-initiated alerts (SOS, more-time request). Runs on the worker thread; callback on worker. */
    fun sendAlert(type: String, payload: JSONObject, cb: (Boolean) -> Unit) {
        worker.post {
            val ok = runCatching { api().post("/v1/device/alerts", JSONObject().put("type", type).put("payload", payload)) }.isSuccess
            cb(ok)
        }
    }

    /** Sends a raw message over the realtime channel (used by the media session for signaling). */
    fun sendWs(m: JSONObject): Boolean = ws?.send(m.toString()) ?: false

    private fun uploadLogs(): Int {
        lastLogUpload = System.currentTimeMillis()
        val entries = AppLog.drain()
        if (entries.length() == 0) return 0
        return runCatching { api().post("/v1/device/logs", JSONObject().put("entries", entries)); entries.length() }
            .getOrElse { AppLog.restore(entries); 0 }
    }

    /** Live session request: show the consent screen (never starts capture by itself). */
    private fun onMediaRequest(session: JSONObject) {
        AppLog.i("media", "request ${session.optString("kind")} from ${session.optString("requestedBy")}")
        val i = Intent(this, MediaConsentActivity::class.java).putExtra("session", session.toString()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        // Direct start works when our accessibility service is bound (Android background-activity-start exemption);
        // the high-priority notification is the fallback the user can tap.
        runCatching { startActivity(i) }.onFailure { AppLog.w("media", "direct consent screen start blocked", it) }
        val n = Notification.Builder(this, CH_MSG).setSmallIcon(android.R.drawable.presence_video_online)
            .setContentTitle("Pedido de transmissão: ${session.optString("kind")}").setContentText("De ${session.optString("requestedBy")} — toque para aceitar ou recusar")
            .setContentIntent(PendingIntent.getActivity(this, 2, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            .setAutoCancel(true).setTimeoutAfter(60_000).build()
        getSystemService(NotificationManager::class.java).notify(MEDIA_REQ_NOTIF, n)
    }

    fun zone(): ZoneId = runCatching { ZoneId.of(store.rules.timezone) }.getOrDefault(ZoneId.systemDefault())

    private fun api() = Api(store.server!!, store.token)

    private fun onRevoked() {
        AppLog.i("agent", "device revoked by guardian")
        MediaService.instance?.end("device_unlinked", notifyServer = false)
        store.clear()
        notifyChild("Supervisão encerrada", "Este dispositivo foi desvinculado pelos responsáveis.")
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun battery(): Pair<Int?, Boolean?> {
        val i = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return null to null
        val level = i.getIntExtra(BatteryManager.EXTRA_LEVEL, -1); val scale = i.getIntExtra(BatteryManager.EXTRA_SCALE, 100)
        val status = i.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        return (if (level >= 0) level * 100 / scale else null) to (status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL)
    }

    private fun networkType(): String {
        val cm = getSystemService(CONNECTIVITY_SERVICE) as ConnectivityManager
        val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return "none"
        return when {
            caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
            caps.hasTransport(android.net.NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular"
            else -> "other"
        }
    }

    private fun ring() {
        val am = getSystemService(AUDIO_SERVICE) as AudioManager
        am.setStreamVolume(AudioManager.STREAM_ALARM, am.getStreamMaxVolume(AudioManager.STREAM_ALARM), 0)
        val r = RingtoneManager.getRingtone(this, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)) ?: return
        r.audioAttributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).build()
        r.play()
        notifyChild("Seu responsável está tocando este celular", "Para localizá-lo.")
        worker.postDelayed({ r.stop() }, 15_000)
    }

    // ---------------- notifications ----------------
    private fun startForegroundCompat() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH_STATUS, "Supervisão ativa", NotificationManager.IMPORTANCE_LOW))
        nm.createNotificationChannel(NotificationChannel(CH_MSG, "Mensagens dos responsáveis", NotificationManager.IMPORTANCE_HIGH))
        val n = buildStatusNotification()
        if (Build.VERSION.SDK_INT >= 34) {
            var type = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            if (Locator.hasPermission(this)) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
            startForeground(NOTIF_ID, n, type)
        } else startForeground(NOTIF_ID, n)
    }

    private fun buildStatusNotification(): Notification {
        val pi = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CH_STATUS)
            .setSmallIcon(android.R.drawable.ic_lock_lock)
            .setContentTitle("Dispositivo supervisionado")
            .setContentText(if (connected) "Conectado aos responsáveis (${store.familyName ?: "família"})" else "Sem conexão — regras continuam valendo")
            .setOngoing(true).setContentIntent(pi).build()
    }

    private fun updateNotification() = getSystemService(NotificationManager::class.java).notify(NOTIF_ID, buildStatusNotification())

    private fun notifyChild(title: String, text: String?, open: Intent? = null) {
        val b = Notification.Builder(this, CH_MSG).setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle(title).setContentText(text).setStyle(Notification.BigTextStyle().bigText(text)).setAutoCancel(true)
        open?.let { b.setContentIntent(PendingIntent.getActivity(this, (System.currentTimeMillis() % 10000).toInt(), it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)) }
        val n = b.build()
        getSystemService(NotificationManager::class.java).notify((System.currentTimeMillis() % 100000).toInt(), n)
    }

    companion object {
        private const val CH_STATUS = "status"
        private const val CH_MSG = "messages"
        private const val NOTIF_ID = 1
        private const val MEDIA_REQ_NOTIF = 2
        const val ACTION_REPORT_NOW = "report_now"
        @Volatile var instance: AgentService? = null

        fun start(ctx: Context, action: String? = null) {
            if (!Store(ctx).isPaired) return
            ctx.startForegroundService(Intent(ctx, AgentService::class.java).setAction(action))
        }
    }
}
