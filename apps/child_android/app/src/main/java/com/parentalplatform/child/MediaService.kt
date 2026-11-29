package com.parentalplatform.child

import android.app.ActivityManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.camera2.CameraManager
import android.media.projection.MediaProjection
import android.net.ConnectivityManager
import android.net.Network
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import org.json.JSONArray
import org.json.JSONObject
import org.webrtc.AudioTrack
import org.webrtc.Camera2Enumerator
import org.webrtc.CameraVideoCapturer
import org.webrtc.DataChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpReceiver
import org.webrtc.RtpTransceiver
import org.webrtc.ScreenCapturerAndroid
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoCapturer
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule

/**
 * Live authorised session (camera / microphone / screen) over WebRTC.
 *
 * Lifetime: a foreground service of the matching type (camera / microphone / mediaProjection) with a persistent
 * notification and an "ENCERRAR" action. It is independent of any Activity, so minimising the app, switching apps
 * or swiping it from Recents does not stop it (onTaskRemoved keeps running). It is START_NOT_STICKY on purpose:
 * if the OS kills the process, the session is NOT restarted (that would need a new consent, and Android 14+ forbids
 * starting camera/microphone FGS from the background). The agent reports the cause after restart (post-mortem).
 *
 * Stability: capture (the consent-protected part) runs once; only the PeerConnection is rebuilt when the viewer sends
 * an offer with a new generation (`gen`). [SessionSupervisor] decides what to report and when to give up.
 * The browser is the offerer (recv-only); this device answers and attaches its tracks (send-only).
 */
class MediaService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private lateinit var session: JSONObject
    private lateinit var sessionId: String
    private lateinit var kind: String
    private lateinit var sup: SessionSupervisor
    private var iceServers: JSONArray = JSONArray()
    private var egl: EglBase? = null
    private var factory: PeerConnectionFactory? = null
    private var pc: PeerConnection? = null
    /** Generation of the current PeerConnection, chosen by the viewer. Messages of other generations are ignored. */
    private var gen = Long.MIN_VALUE
    private var peerRebuilds = 0
    private var capturer: VideoCapturer? = null
    /** "front" | "back" for camera sessions; shown in the notification so the user always knows which camera is live. */
    @Volatile private var facing: String? = null
    private var cameraNames: Map<String, String> = emptyMap() // facing -> Camera2 device name
    private var switching = false
    private var textureHelper: SurfaceTextureHelper? = null
    private var videoTrack: VideoTrack? = null
    private var audioTrack: AudioTrack? = null
    private val pendingIce = mutableListOf<IceCandidate>()
    private var ended = false
    private var startedAt = 0L
    private var capW = 640; private var capH = 480; private var capFps = 24
    private var captureCause: String? = null
    private var capturedContentVisible = true
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var netCallback: ConnectivityManager.NetworkCallback? = null
    private var cameraAvailability: CameraManager.AvailabilityCallback? = null
    private var stateLine = "conectando…"

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> { stopBy("ended_on_device_notification"); return START_NOT_STICKY }
            // Android 14+ lets the user swipe away FGS notifications; the transmission indicator is mandatory, so re-post it.
            ACTION_REPOST -> { if (!ended && instance === this) { AppLog.i("media", "notification dismissed; re-posting"); updateNotification() }; return START_NOT_STICKY }
        }
        if (instance != null) { AppLog.w("media", "session already running; ignoring new start"); return START_NOT_STICKY }
        session = JSONObject(intent?.getStringExtra("session") ?: return START_NOT_STICKY.also { stopSelf() })
        sessionId = session.getString("id")
        kind = session.getString("kind")
        iceServers = session.optJSONArray("iceServers") ?: JSONArray()
        instance = this
        val withAudio = kind == "microphone" || session.optJSONObject("options")?.optBoolean("withAudio") == true
        // Foreground FIRST (Android 14 requires it before using MediaProjection / camera / mic in the background).
        startForegroundFor(withAudio)
        startedAt = System.currentTimeMillis()
        val graceMs = session.optInt("reconnectGraceSeconds", 60).coerceIn(5, 600) * 1000L
        sup = SessionSupervisor(startedAt, reconnectGraceMs = graceMs + 5_000, signalingGraceMs = graceMs + 15_000, captureGraceMs = graceMs)
        Store(this).saveActiveMedia(sessionId, startedAt)
        if (!indicatorVisible()) { end("indicator_hidden", "notifications are disabled for this app/channel"); return START_NOT_STICKY }
        try {
            setupCapture(withAudio, intent.getParcelableExtraCompat("projection"))
            acquireLocks()
            watchNetwork()
            updateNotification()
            AgentService.instance?.sendWs(JSONObject().put("type", "media_accept").put("sessionId", sessionId).put("battery", Diagnostics.batteryLevel(this)))
            AppLog.i("media", "session ${sessionId.take(8)} accepted: $kind audio=$withAudio sdk=${Build.VERSION.SDK_INT}")
            apply(sup.onPeer(SessionSupervisor.Peer.NEW, now()))
            main.postDelayed(statsTick, 2000)
            main.postDelayed(superviseTick, 1000)
        } catch (t: Throwable) {
            AppLog.e("media", "failed to start $kind capture", t)
            end("start_failed", t.message ?: t.javaClass.simpleName)
        }
        return START_NOT_STICKY
    }

    private fun now() = System.currentTimeMillis()

    // ------------- notification (mandatory indicator) -------------
    private fun startForegroundFor(withAudio: Boolean) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH, "Transmissão ao vivo", NotificationManager.IMPORTANCE_HIGH))
        val n = buildNotification()
        if (Build.VERSION.SDK_INT >= 30) {
            var type = when (kind) { "camera" -> ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA; "screen" -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION; else -> 0 }
            if (withAudio) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            startForeground(NOTIF, n, type)
        } else startForeground(NOTIF, n)
    }

    private fun buildNotification(): Notification {
        val stop = PendingIntent.getService(this, 1, Intent(this, MediaService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        val repost = PendingIntent.getService(this, 3, Intent(this, MediaService::class.java).setAction(ACTION_REPOST), PendingIntent.FLAG_IMMUTABLE)
        val what = when (kind) {
            "camera" -> when (facing) { "front" -> "a câmera FRONTAL"; "back" -> "a câmera TRASEIRA"; else -> "a câmera" }
            "microphone" -> "o microfone"; else -> "a tela"
        }
        return Notification.Builder(this, CH).setSmallIcon(android.R.drawable.presence_video_online)
            .setContentTitle("🔴 Transmitindo $what")
            .setContentText("Para: ${session.optString("requestedBy")} · $stateLine · toque em ENCERRAR para parar")
            .setOngoing(true).setCategory(Notification.CATEGORY_CALL).setOnlyAlertOnce(true).setDeleteIntent(repost)
            .apply { if (Build.VERSION.SDK_INT >= 31) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE) }
            .addAction(Notification.Action.Builder(null, "ENCERRAR", stop).build()).build()
    }

    private fun updateNotification() {
        if (ended) return
        getSystemService(NotificationManager::class.java).notify(NOTIF, buildNotification())
    }

    /** The user must be able to see that a transmission is running. If they hide our notifications, we stop. */
    private fun indicatorVisible(): Boolean {
        val nm = getSystemService(NotificationManager::class.java)
        if (!nm.areNotificationsEnabled()) return false
        return (nm.getNotificationChannel(CH)?.importance ?: NotificationManager.IMPORTANCE_HIGH) != NotificationManager.IMPORTANCE_NONE
    }

    // Android 12+ quick-settings camera/microphone privacy toggles: the public SDK (up to API 36) only exposes
    // supportsSensorToggle(), not whether a toggle is ON. A blocked camera shows up as a camera error/disconnect
    // (handled below, ends as camera_unavailable after the grace period); a blocked microphone just delivers silence.

    // ------------- capture (runs once per session) -------------
    private fun setupCapture(withAudio: Boolean, projection: Intent?) {
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(applicationContext).createInitializationOptions())
        val egl = EglBase.create().also { egl = it }
        val f = PeerConnectionFactory.builder()
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
            .setAudioDeviceModule(JavaAudioDeviceModule.builder(applicationContext).createAudioDeviceModule())
            .createPeerConnectionFactory().also { factory = it }

        val opts = session.optJSONObject("options") ?: JSONObject()
        val maxW = opts.optInt("maxWidth", 640).coerceIn(160, 1920)
        capFps = opts.optInt("fps", 24).coerceIn(1, 30)
        if (kind == "camera" || kind == "screen") {
            val cap: VideoCapturer = if (kind == "camera") {
                val en = Camera2Enumerator(this)
                cameraNames = buildMap {
                    en.deviceNames.firstOrNull { en.isFrontFacing(it) }?.let { put("front", it) }
                    en.deviceNames.firstOrNull { en.isBackFacing(it) }?.let { put("back", it) }
                }
                val wanted = if (opts.optString("facing") == "front") "front" else "back"
                val chosen = if (cameraNames.containsKey(wanted)) wanted else cameraNames.keys.firstOrNull()
                val name = chosen?.let { cameraNames[it] } ?: en.deviceNames.firstOrNull() ?: error("no camera")
                facing = chosen
                AppLog.i("media", "cameras available: ${cameraNames.keys} starting=$chosen")
                en.createCapturer(name, cameraEvents) ?: error("camera capturer unavailable")
            } else {
                ScreenCapturerAndroid(projection ?: error("missing MediaProjection consent"), projectionCallback)
            }
            capturer = cap
            val helper = SurfaceTextureHelper.create("pp-capture", egl.eglBaseContext).also { textureHelper = it }
            val source = f.createVideoSource(cap.isScreencast)
            cap.initialize(helper, applicationContext, source.capturerObserver)
            val (w, h) = if (kind == "screen") resources.displayMetrics.let { dm -> val scale = maxW.toFloat() / dm.widthPixels.coerceAtLeast(1); if (scale < 1) (maxW to (dm.heightPixels * scale).toInt()) else (dm.widthPixels to dm.heightPixels) } else (maxW to maxW * 3 / 4)
            capW = w; capH = h
            cap.startCapture(w, h, capFps)
            videoTrack = f.createVideoTrack("pp-video", source)
        }
        if (withAudio) audioTrack = f.createAudioTrack("pp-audio", f.createAudioSource(MediaConstraints()))
    }

    private val projectionCallback = object : MediaProjection.Callback() {
        // The user tapped "Stop sharing" in the system UI, or the OS revoked the projection (e.g. another app started one,
        // or the device locked on versions/OEMs that stop projection on lock). A projection token can't be reused, so the
        // session ends; a new one needs Android's consent dialog again.
        override fun onStop() { main.post { end("screen_projection_stopped_by_system") } }
        // Android 14+: with "share one app", the captured app may go to the background (black frames).
        override fun onCapturedContentVisibilityChanged(isVisible: Boolean) {
            main.post { capturedContentVisible = isVisible; AppLog.i("media", "captured content visible=$isVisible"); reportNow() }
        }
    }

    private val cameraEvents = object : CameraVideoCapturer.CameraEventsHandler {
        override fun onCameraError(error: String?) { main.post { captureProblem("camera_error", error) } }
        override fun onCameraDisconnected() { main.post { captureProblem("camera_disconnected", null) } }
        override fun onCameraFreezed(error: String?) { AppLog.w("media", "camera frozen: $error") }
        override fun onCameraOpening(name: String?) { AppLog.i("media", "camera opening $name") }
        override fun onFirstFrameAvailable() { main.post { if (captureCause != null) AppLog.i("media", "camera back"); captureCause = null; apply(sup.onCapture(null, now())) } }
        override fun onCameraClosed() { AppLog.i("media", "camera closed") }
    }

    /**
     * Camera taken by a higher-priority app, or an error. Consent is still valid, so we wait (up to the grace period)
     * for the camera to come back and restart capture.
     */
    private fun captureProblem(cause: String, detail: String?) {
        if (ended) return
        AppLog.w("media", "capture problem: $cause ${detail ?: ""}")
        captureCause = cause
        apply(sup.onCapture(cause, now()))
        val cm = getSystemService(CameraManager::class.java)
        if (cameraAvailability == null) {
            cameraAvailability = object : CameraManager.AvailabilityCallback() {
                override fun onCameraAvailable(cameraId: String) {
                    if (cameraId == cameraNames[facing] && captureCause != null) main.postDelayed({ retryCapture("camera available again") }, 500)
                }
            }.also { cm.registerAvailabilityCallback(it, main) }
        }
        main.postDelayed(retryCaptureTick, 5_000) // fallback: some errors never produce an availability callback
    }

    private val retryCaptureTick = Runnable { if (captureCause != null) retryCapture("periodic retry") }

    private fun retryCapture(why: String) {
        if (ended || captureCause == null) return
        val cap = capturer ?: return
        AppLog.i("media", "restarting capture: $why")
        runCatching { cap.stopCapture() }
        runCatching { cap.startCapture(capW, capH, capFps) }.onFailure { AppLog.w("media", "capture restart failed", it) }
        main.removeCallbacks(retryCaptureTick)
        main.postDelayed(retryCaptureTick, 5_000)
    }

    // ------------- keeping the session alive -------------
    private fun acquireLocks() {
        val maxMs = session.optInt("maxMinutes", 30).coerceIn(1, 240) * 60_000L + 60_000
        // CPU keeps encoding with the screen off (camera / mic sessions).
        wakeLock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "pp:media").apply { setReferenceCounted(false); acquire(maxMs) }
        // Wi-Fi power save adds latency and drops; keep the radio in low-latency mode for the session.
        @Suppress("DEPRECATION")
        val mode = if (Build.VERSION.SDK_INT >= 29) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else WifiManager.WIFI_MODE_FULL_HIGH_PERF
        wifiLock = runCatching { applicationContext.getSystemService(WifiManager::class.java).createWifiLock(mode, "pp:media").apply { setReferenceCounted(false); acquire() } }.getOrNull()
    }

    /** Wi-Fi <-> mobile handover: ask the viewer for an ICE restart right away instead of waiting for ICE to fail. */
    private fun watchNetwork() {
        val cm = getSystemService(ConnectivityManager::class.java)
        var current: Network? = cm.activeNetwork
        netCallback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                main.post {
                    if (ended || network == current) return@post
                    AppLog.i("media", "default network changed; requesting ICE restart")
                    current = network
                    send(JSONObject().put("requestIceRestart", true).put("gen", gen))
                }
            }
            override fun onLost(network: Network) { AppLog.w("media", "network lost") }
        }.also { cm.registerDefaultNetworkCallback(it, main) }
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        // App swiped from Recents: the foreground service (and the session) keeps running. Some OEM ROMs kill the
        // process anyway; that is detected after restart via ApplicationExitInfo and reported as a post-mortem.
        AppLog.i("media", "task removed; session continues in the foreground service")
        super.onTaskRemoved(rootIntent)
    }

    // ------------- peer connection (rebuilt per generation) -------------
    private fun newPeer(g: Long) {
        val f = factory ?: return
        pc?.let { old -> runCatching { old.dispose() }; peerRebuilds++ } // senders don't own our tracks (setTrack(..., false))
        pendingIce.clear()
        gen = g
        val cfg = PeerConnection.RTCConfiguration(parseIce(iceServers)).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY
        }
        pc = f.createPeerConnection(cfg, PeerObserver(g)) ?: error("createPeerConnection failed")
        AppLog.i("webrtc", "peer connection gen=$g (rebuilds=$peerRebuilds)")
        apply(sup.onPeer(SessionSupervisor.Peer.NEW, now()))
    }

    private fun parseIce(servers: JSONArray): List<PeerConnection.IceServer> = (0 until servers.length()).map { i ->
        val s = servers.getJSONObject(i)
        val urls = s.getJSONArray("urls").let { a -> (0 until a.length()).map { a.getString(it) } }
        val b = PeerConnection.IceServer.builder(urls)
        if (s.has("username")) b.setUsername(s.getString("username")).setPassword(s.getString("credential"))
        b.createIceServer()
    }

    // ------------- signaling (via AgentService WebSocket) -------------
    fun onSignal(data: JSONObject) = main.post {
        if (ended) return@post
        data.optJSONObject("control")?.let { handleControl(it); return@post }
        data.optJSONObject("sdp")?.let { sdp ->
            val g = sdp.optLong("gen", 0L)
            try { if (pc == null || g != gen) newPeer(g) } catch (t: Throwable) { end("start_failed", "peer: ${t.message}"); return@post }
            val p = pc ?: return@post
            p.setRemoteDescription(Sdp("setRemote", g) {
                main.post {
                    if (g != gen) return@post
                    attachTracks(p)
                    pendingIce.forEach { p.addIceCandidate(it) }; pendingIce.clear()
                    p.createAnswer(Sdp("createAnswer", g) { desc ->
                        p.setLocalDescription(Sdp("setLocal", g) {
                            send(JSONObject().put("sdp", JSONObject().put("type", "answer").put("sdp", desc!!.description).put("gen", g)))
                            if (facing != null) sendControlResult("camera_state", true)
                        }, desc)
                    }, MediaConstraints())
                }
            }, SessionDescription(SessionDescription.Type.fromCanonicalForm(sdp.getString("type")), sdp.getString("sdp")))
        }
        data.optJSONObject("candidate")?.let { c ->
            if (data.has("gen") && data.optLong("gen") != gen) return@post // late candidate of an old peer connection
            val p = pc ?: return@post
            val ic = IceCandidate(c.optString("sdpMid"), c.optInt("sdpMLineIndex"), c.getString("candidate"))
            if (p.remoteDescription == null) pendingIce += ic else p.addIceCandidate(ic)
        }
    }

    /** Realtime channel state, from AgentService. While it is down nothing can be reported or controlled remotely. */
    fun onSignalingDown() = main.post { if (!ended) { AppLog.w("media", "signaling down"); apply(sup.onSignaling(false, now())) } }

    /** Server accepted our media_resume: fresh TURN credentials for the next peer connection; re-send our state. */
    fun onResumed(servers: JSONArray?) = main.post {
        if (ended) return@post
        servers?.let { iceServers = it }
        AppLog.i("media", "session resumed on server")
        apply(sup.onSignaling(true, now()))
    }

    /**
     * Viewer controls relayed through the authorised signaling channel.
     * switch_camera: {action, facing?: "front"|"back"} — without facing, toggles. Capture keeps running (no renegotiation).
     */
    private fun handleControl(c: JSONObject) {
        val action = c.optString("action")
        if (action != "switch_camera") { sendControlResult(action, false, "unsupported_action"); return }
        val cam = capturer as? CameraVideoCapturer ?: run { sendControlResult(action, false, "not_a_camera_session"); return }
        if (switching) { sendControlResult(action, false, "switch_in_progress"); return }
        val target = c.optString("facing").takeIf { it == "front" || it == "back" } ?: if (facing == "front") "back" else "front"
        if (target == facing) { sendControlResult(action, true); return }
        val name = cameraNames[target] ?: run { sendControlResult(action, false, "no_${target}_camera_on_device"); return }
        switching = true
        cam.switchCamera(object : CameraVideoCapturer.CameraSwitchHandler {
            override fun onCameraSwitchDone(isFrontCamera: Boolean) {
                main.post {
                    switching = false
                    facing = if (isFrontCamera) "front" else "back"
                    AppLog.i("media", "camera switched to $facing")
                    updateNotification()
                    sendControlResult(action, true)
                }
            }
            override fun onCameraSwitchError(error: String?) {
                main.post { switching = false; AppLog.e("media", "camera switch failed: $error"); sendControlResult(action, false, error ?: "switch_failed") }
            }
        }, name)
    }

    private fun sendControlResult(action: String, ok: Boolean, error: String? = null) {
        send(JSONObject().put("controlResult", JSONObject().put("action", action).put("ok", ok)
            .put("facing", facing ?: JSONObject.NULL).put("available", JSONArray(cameraNames.keys.toList()))
            .apply { error?.let { put("error", it) } }))
    }

    /** Puts our tracks on the transceivers created by the viewer's recv-only offer. */
    private fun attachTracks(p: PeerConnection) {
        for (t in p.transceivers) {
            val track: MediaStreamTrack? = when (t.mediaType) {
                MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO -> videoTrack
                MediaStreamTrack.MediaType.MEDIA_TYPE_AUDIO -> audioTrack
                else -> null
            }
            if (track != null) { t.direction = RtpTransceiver.RtpTransceiverDirection.SEND_ONLY; t.sender.setTrack(track, false) }
            else t.direction = RtpTransceiver.RtpTransceiverDirection.INACTIVE
        }
    }

    private fun send(data: JSONObject) { AgentService.instance?.sendWs(JSONObject().put("type", "signal").put("sessionId", sessionId).put("data", data)) }

    private inner class PeerObserver(private val g: Long) : PeerConnection.Observer {
        private fun current() = g == gen && !ended
        override fun onIceCandidate(c: IceCandidate) { if (current()) send(JSONObject().put("candidate", JSONObject().put("candidate", c.sdp).put("sdpMid", c.sdpMid).put("sdpMLineIndex", c.sdpMLineIndex)).put("gen", g)) }
        override fun onConnectionChange(s: PeerConnection.PeerConnectionState) {
            AppLog.i("webrtc", "connection gen=$g: $s")
            val p = when (s) {
                PeerConnection.PeerConnectionState.NEW -> SessionSupervisor.Peer.NEW
                PeerConnection.PeerConnectionState.CONNECTING -> SessionSupervisor.Peer.CONNECTING
                PeerConnection.PeerConnectionState.CONNECTED -> SessionSupervisor.Peer.CONNECTED
                PeerConnection.PeerConnectionState.DISCONNECTED -> SessionSupervisor.Peer.DISCONNECTED
                PeerConnection.PeerConnectionState.FAILED -> SessionSupervisor.Peer.FAILED
                PeerConnection.PeerConnectionState.CLOSED -> SessionSupervisor.Peer.CLOSED
            }
            // No local teardown on FAILED any more: the viewer rebuilds the peer; the supervisor gives up after the grace period.
            main.post { if (current()) apply(sup.onPeer(p, now())) }
        }
        override fun onSignalingChange(s: PeerConnection.SignalingState) {}
        override fun onIceConnectionChange(s: PeerConnection.IceConnectionState) { AppLog.i("webrtc", "ice gen=$g: $s") }
        override fun onIceConnectionReceivingChange(b: Boolean) {}
        override fun onIceGatheringChange(s: PeerConnection.IceGatheringState) {}
        override fun onIceCandidatesRemoved(c: Array<out IceCandidate>) {}
        override fun onAddStream(s: MediaStream) {}
        override fun onRemoveStream(s: MediaStream) {}
        override fun onDataChannel(d: DataChannel) {}
        override fun onRenegotiationNeeded() {}
        override fun onAddTrack(r: RtpReceiver, s: Array<out MediaStream>) {}
    }

    private inner class Sdp(val op: String, val g: Long, val ok: (SessionDescription?) -> Unit) : SdpObserver {
        override fun onCreateSuccess(d: SessionDescription) = ok(d)
        override fun onSetSuccess() = ok(null)
        // An SDP error on an old generation is harmless; on the current one the viewer will retry with a new peer.
        override fun onCreateFailure(e: String) { AppLog.e("webrtc", "$op failed (gen=$g): $e"); main.post { if (g == gen) apply(sup.onPeer(SessionSupervisor.Peer.FAILED, now())) } }
        override fun onSetFailure(e: String) { AppLog.e("webrtc", "$op failed (gen=$g): $e"); main.post { if (g == gen) apply(sup.onPeer(SessionSupervisor.Peer.FAILED, now())) } }
    }

    // ------------- supervision -------------
    private fun apply(actions: List<SessionSupervisor.Action>) {
        for (a in actions) when (a) {
            is SessionSupervisor.Action.Report -> {
                stateLine = when (a.state) { "live" -> "ao vivo"; "connecting" -> "conectando…"; "reconnecting" -> "reconectando…"; "capture_paused" -> "captura pausada"; else -> a.state }
                updateNotification()
                AppLog.i("media", "state ${a.state} ${a.cause ?: ""}")
                sendState(a.state, a.cause)
            }
            is SessionSupervisor.Action.End -> end(a.reason)
        }
    }

    private fun reportNow() = sendState(if (sup.isLive) "live" else if (captureCause != null) "capture_paused" else "reconnecting", captureCause)

    private fun sendState(state: String, cause: String?) {
        AgentService.instance?.sendWs(JSONObject().put("type", "media_state").put("sessionId", sessionId).put("state", state).apply { cause?.let { put("cause", it) } }
            .put("detail", JSONObject().put("gen", gen.toString()).put("peerRebuilds", peerRebuilds).put("camera", facing ?: JSONObject.NULL)
                .put("capturedContentVisible", capturedContentVisible).put("sdk", Build.VERSION.SDK_INT)))
    }

    private val superviseTick = object : Runnable {
        override fun run() {
            if (ended) return
            if (!indicatorVisible()) { end("indicator_hidden", "notifications disabled during the session"); return }
            apply(sup.tick(now()))
            main.postDelayed(this, 1000)
        }
    }

    // ------------- device-side diagnostics -------------
    private var lastBytes = 0L
    private var lastT = 0L
    private val statsTick = object : Runnable {
        override fun run() {
            if (ended) return
            val p = pc
            if (p == null) { main.postDelayed(this, 3000); return }
            val g = gen
            p.getStats { report ->
                if (g != gen) return@getStats
                val o = JSONObject()
                var bytes = 0L
                for (s in report.statsMap.values) {
                    if (s.type == "outbound-rtp") {
                        val m = s.members
                        bytes += (m["bytesSent"] as? Number)?.toLong() ?: 0
                        if (m["kind"] == "video") {
                            o.put("encFps", m["framesPerSecond"] ?: JSONObject.NULL).put("encWidth", m["frameWidth"] ?: JSONObject.NULL).put("encHeight", m["frameHeight"] ?: JSONObject.NULL)
                                .put("qualityLimitation", m["qualityLimitationReason"]?.toString() ?: JSONObject.NULL).put("encoder", m["encoderImplementation"]?.toString() ?: JSONObject.NULL)
                        }
                    }
                }
                val now = now()
                if (lastT > 0 && bytes >= lastBytes) o.put("sendKbps", ((bytes - lastBytes) * 8 / ((now - lastT).coerceAtLeast(1)))) // bits/ms == kbps
                lastBytes = bytes; lastT = now
                o.put("sentMB", String.format("%.2f", bytes / 1048576.0)).put("battery", Diagnostics.batteryLevel(this@MediaService) ?: JSONObject.NULL)
                    .put("elapsedS", (now - startedAt) / 1000).put("camera", facing ?: JSONObject.NULL).put("peerRebuilds", peerRebuilds)
                    .put("capture", captureCause ?: "ok").put("capturedContentVisible", capturedContentVisible)
                    .put("bgRestricted", backgroundRestricted())
                Thread { runCatching { Api(Store(this@MediaService).server!!, Store(this@MediaService).token).post("/v1/device/media-sessions/$sessionId/stats", o) } }.start()
            }
            main.postDelayed(this, 3000)
        }
    }

    private fun backgroundRestricted(): Boolean =
        if (Build.VERSION.SDK_INT >= 28) getSystemService(ActivityManager::class.java).isBackgroundRestricted else false

    // ------------- teardown -------------
    /** Ended by the person on the device (notification button, privacy toggle): final, never restarted. */
    private fun stopBy(reason: String) { if (::sup.isInitialized) sup.end(reason); end(reason) }

    /** The server ended the session (guardian, max duration, grace expired, unlink...). Never restarted. */
    fun endFromServer(reason: String) = main.post { end(reason, notifyServer = false) }

    fun end(reason: String, error: String? = null, notifyServer: Boolean = true) {
        if (ended) return
        ended = true
        if (::sup.isInitialized) sup.end(reason)
        main.removeCallbacks(statsTick); main.removeCallbacks(superviseTick); main.removeCallbacks(retryCaptureTick)
        if (notifyServer && ::sessionId.isInitialized) AgentService.instance?.sendWs(JSONObject().put("type", "media_end").put("sessionId", sessionId).put("reason", reason)
            .put("battery", Diagnostics.batteryLevel(this)).apply { error?.let { put("error", it.take(500)) } })
        AppLog.i("media", "session ${if (::sessionId.isInitialized) sessionId.take(8) else "?"} ended: $reason ${error ?: ""}")
        runCatching { capturer?.stopCapture() }
        runCatching { capturer?.dispose() }
        runCatching { pc?.dispose() }
        runCatching { videoTrack?.dispose(); audioTrack?.dispose() }
        runCatching { textureHelper?.dispose() }
        runCatching { factory?.dispose() }
        runCatching { egl?.release() }
        runCatching { wakeLock?.takeIf { it.isHeld }?.release() }
        runCatching { wifiLock?.takeIf { it.isHeld }?.release() }
        netCallback?.let { runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) } }
        cameraAvailability?.let { runCatching { getSystemService(CameraManager::class.java).unregisterAvailabilityCallback(it) } }
        pc = null; capturer = null; factory = null
        Store(this).clearActiveMedia()
        if (instance === this) instance = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        if (::kind.isInitialized) notifyEnded(reason)
        stopSelf()
    }

    /** Tells the person holding the device that the transmission is over, and why. */
    private fun notifyEnded(reason: String) {
        val why = when (reason.substringBefore(':')) {
            "ended_on_device_notification" -> "Você encerrou a transmissão."
            "ended_by_viewer" -> "O responsável encerrou a transmissão."
            "max_duration" -> "Duração máxima atingida."
            "screen_projection_stopped_by_system" -> "O Android encerrou o compartilhamento de tela."
            "indicator_hidden" -> "As notificações foram desativadas; a transmissão só funciona com o aviso visível."
                        "reconnect_timeout", "signaling_lost", "webrtc_connect_timeout" -> "A conexão caiu e não voltou a tempo."
            "camera_unavailable" -> "A câmera ficou indisponível."
            else -> "Motivo: $reason"
        }
        runCatching {
            getSystemService(NotificationManager::class.java).notify(NOTIF_ENDED, Notification.Builder(this, CH).setSmallIcon(android.R.drawable.presence_video_busy)
                .setContentTitle("Transmissão encerrada").setContentText(why).setAutoCancel(true).setTimeoutAfter(5 * 60_000).build())
        }
    }

    override fun onDestroy() { if (!ended) end("service_destroyed"); super.onDestroy() }

    companion object {
        private const val CH = "media_live"
        private const val NOTIF = 77
        private const val NOTIF_ENDED = 78
        private const val ACTION_STOP = "stop"
        private const val ACTION_REPOST = "repost"
        @Volatile var instance: MediaService? = null
        val activeSessionId: String? get() = instance?.takeIf { !it.ended && it::sessionId.isInitialized }?.sessionId

        fun start(ctx: Context, session: JSONObject, projection: Intent?) {
            ctx.startForegroundService(Intent(ctx, MediaService::class.java).putExtra("session", session.toString()).apply { projection?.let { putExtra("projection", it) } })
        }
    }
}

@Suppress("DEPRECATION")
private fun Intent.getParcelableExtraCompat(name: String): Intent? =
    if (Build.VERSION.SDK_INT >= 33) getParcelableExtra(name, Intent::class.java) else getParcelableExtra(name)
