package com.parentalplatform.child

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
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
 * Runs as a foreground service of the matching type with a persistent notification and an "Encerrar" action.
 * The browser sends the offer (recv-only); this device answers and attaches its tracks (send-only).
 */
class MediaService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private lateinit var session: JSONObject
    private lateinit var sessionId: String
    private var egl: EglBase? = null
    private var factory: PeerConnectionFactory? = null
    private var pc: PeerConnection? = null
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

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { end("ended_on_device_notification"); return START_NOT_STICKY }
        if (instance != null) { AppLog.w("media", "session already running; ignoring new start"); return START_NOT_STICKY }
        session = JSONObject(intent?.getStringExtra("session") ?: return START_NOT_STICKY.also { stopSelf() })
        sessionId = session.getString("id")
        instance = this
        val kind = session.getString("kind")
        val withAudio = kind == "microphone" || session.optJSONObject("options")?.optBoolean("withAudio") == true
        // Foreground FIRST (Android 14 requires it before using MediaProjection / camera / mic in the background).
        startForegroundFor(kind, withAudio)
        try {
            setupPeer(kind, withAudio, intent.getParcelableExtraCompat("projection"))
            updateNotification()
            startedAt = System.currentTimeMillis()
            AgentService.instance?.sendWs(JSONObject().put("type", "media_accept").put("sessionId", sessionId).put("battery", Diagnostics.batteryLevel(this)))
            AppLog.i("media", "session ${sessionId.take(8)} accepted: $kind audio=$withAudio")
            main.postDelayed(statsTick, 2000)
        } catch (t: Throwable) {
            AppLog.e("media", "failed to start $kind capture", t)
            end("start_failed", t.message ?: t.javaClass.simpleName)
        }
        return START_NOT_STICKY
    }

    private fun startForegroundFor(kind: String, withAudio: Boolean) {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH, "Transmissão ao vivo", NotificationManager.IMPORTANCE_HIGH))
        val n = buildNotification(kind)
        if (Build.VERSION.SDK_INT >= 30) {
            var type = when (kind) { "camera" -> ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA; "screen" -> ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION; else -> 0 }
            if (withAudio) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            startForeground(NOTIF, n, type)
        } else startForeground(NOTIF, n)
    }

    private fun buildNotification(kind: String): Notification {
        val stop = PendingIntent.getService(this, 1, Intent(this, MediaService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        val what = when (kind) {
            "camera" -> when (facing) { "front" -> "a câmera FRONTAL"; "back" -> "a câmera TRASEIRA"; else -> "a câmera" }
            "microphone" -> "o microfone"; else -> "a tela"
        }
        return Notification.Builder(this, CH).setSmallIcon(android.R.drawable.presence_video_online)
            .setContentTitle("🔴 Transmitindo $what").setContentText("Para: ${session.optString("requestedBy")} — toque em ENCERRAR para parar")
            .setOngoing(true).setCategory(Notification.CATEGORY_CALL).setOnlyAlertOnce(true)
            .addAction(Notification.Action.Builder(null, "ENCERRAR", stop).build()).build()
    }

    private fun updateNotification() {
        if (ended) return
        getSystemService(NotificationManager::class.java).notify(NOTIF, buildNotification(session.getString("kind")))
    }

    private fun setupPeer(kind: String, withAudio: Boolean, projection: Intent?) {
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(applicationContext).createInitializationOptions())
        val egl = EglBase.create().also { egl = it }
        val f = PeerConnectionFactory.builder()
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl.eglBaseContext, true, true))
            .setVideoDecoderFactory(DefaultVideoDecoderFactory(egl.eglBaseContext))
            .setAudioDeviceModule(JavaAudioDeviceModule.builder(applicationContext).createAudioDeviceModule())
            .createPeerConnectionFactory().also { factory = it }
        val ice = mutableListOf<PeerConnection.IceServer>()
        val servers = session.optJSONArray("iceServers") ?: JSONArray()
        for (i in 0 until servers.length()) {
            val s = servers.getJSONObject(i)
            val urls = s.getJSONArray("urls").let { a -> (0 until a.length()).map { a.getString(it) } }
            val b = PeerConnection.IceServer.builder(urls)
            if (s.has("username")) b.setUsername(s.getString("username")).setPassword(s.getString("credential"))
            ice += b.createIceServer()
        }
        val cfg = PeerConnection.RTCConfiguration(ice).apply { sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN; continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY }
        pc = f.createPeerConnection(cfg, observer) ?: error("createPeerConnection failed")

        val opts = session.optJSONObject("options") ?: JSONObject()
        val maxW = opts.optInt("maxWidth", 640).coerceIn(160, 1920)
        val fps = opts.optInt("fps", 24).coerceIn(1, 30)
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
                en.createCapturer(name, null) ?: error("camera capturer unavailable")
            } else {
                ScreenCapturerAndroid(projection ?: error("missing MediaProjection consent"), object : MediaProjection.Callback() {
                    override fun onStop() { main.post { end("screen_projection_stopped_by_system") } }
                })
            }
            capturer = cap
            val helper = SurfaceTextureHelper.create("pp-capture", egl.eglBaseContext).also { textureHelper = it }
            val source = f.createVideoSource(cap.isScreencast)
            cap.initialize(helper, applicationContext, source.capturerObserver)
            val (w, h) = if (kind == "screen") resources.displayMetrics.let { dm -> val scale = maxW.toFloat() / dm.widthPixels.coerceAtLeast(1); if (scale < 1) (maxW to (dm.heightPixels * scale).toInt()) else (dm.widthPixels to dm.heightPixels) } else (maxW to maxW * 3 / 4)
            cap.startCapture(w, h, fps)
            videoTrack = f.createVideoTrack("pp-video", source)
        }
        if (withAudio) audioTrack = f.createAudioTrack("pp-audio", f.createAudioSource(MediaConstraints()))
    }

    // ------------- signaling (via AgentService WebSocket) -------------
    fun onSignal(data: JSONObject) = main.post {
        data.optJSONObject("control")?.let { handleControl(it); return@post }
        val p = pc ?: return@post
        data.optJSONObject("sdp")?.let { sdp ->
            p.setRemoteDescription(Sdp("setRemote") {
                main.post {
                    attachTracks(p)
                    pendingIce.forEach { p.addIceCandidate(it) }; pendingIce.clear()
                    p.createAnswer(Sdp("createAnswer") { desc ->
                        p.setLocalDescription(Sdp("setLocal") {
                            send(JSONObject().put("sdp", JSONObject().put("type", "answer").put("sdp", desc!!.description)))
                            if (facing != null) sendControlResult("camera_state", true)
                        }, desc)
                    }, MediaConstraints())
                }
            }, SessionDescription(SessionDescription.Type.fromCanonicalForm(sdp.getString("type")), sdp.getString("sdp")))
        }
        data.optJSONObject("candidate")?.let { c ->
            val ic = IceCandidate(c.optString("sdpMid"), c.optInt("sdpMLineIndex"), c.getString("candidate"))
            if (p.remoteDescription == null) pendingIce += ic else p.addIceCandidate(ic)
        }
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
            .put("facing", facing ?: JSONObject.NULL).put("available", org.json.JSONArray(cameraNames.keys.toList()))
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

    private val observer = object : PeerConnection.Observer {
        override fun onIceCandidate(c: IceCandidate) { send(JSONObject().put("candidate", JSONObject().put("candidate", c.sdp).put("sdpMid", c.sdpMid).put("sdpMLineIndex", c.sdpMLineIndex))) }
        override fun onConnectionChange(s: PeerConnection.PeerConnectionState) {
            AppLog.i("webrtc", "connection: $s")
            if (s == PeerConnection.PeerConnectionState.FAILED) main.post { end("webrtc_connection_failed", "ICE/DTLS failed (TURN may be required)") }
        }
        override fun onSignalingChange(s: PeerConnection.SignalingState) {}
        override fun onIceConnectionChange(s: PeerConnection.IceConnectionState) { AppLog.i("webrtc", "ice: $s") }
        override fun onIceConnectionReceivingChange(b: Boolean) {}
        override fun onIceGatheringChange(s: PeerConnection.IceGatheringState) {}
        override fun onIceCandidatesRemoved(c: Array<out IceCandidate>) {}
        override fun onAddStream(s: MediaStream) {}
        override fun onRemoveStream(s: MediaStream) {}
        override fun onDataChannel(d: DataChannel) {}
        override fun onRenegotiationNeeded() {}
        override fun onAddTrack(r: RtpReceiver, s: Array<out MediaStream>) {}
    }

    private inner class Sdp(val op: String, val ok: (SessionDescription?) -> Unit) : SdpObserver {
        override fun onCreateSuccess(d: SessionDescription) = ok(d)
        override fun onSetSuccess() = ok(null)
        override fun onCreateFailure(e: String) { AppLog.e("webrtc", "$op failed: $e"); main.post { end("sdp_error", "$op: $e") } }
        override fun onSetFailure(e: String) { AppLog.e("webrtc", "$op failed: $e"); main.post { end("sdp_error", "$op: $e") } }
    }

    // ------------- device-side diagnostics -------------
    private var lastBytes = 0L
    private var lastT = 0L
    private val statsTick = object : Runnable {
        override fun run() {
            val p = pc ?: return
            p.getStats { report ->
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
                val now = System.currentTimeMillis()
                if (lastT > 0) o.put("sendKbps", ((bytes - lastBytes) * 8 / ((now - lastT).coerceAtLeast(1)))) // bits/ms == kbps
                lastBytes = bytes; lastT = now
                o.put("sentMB", String.format("%.2f", bytes / 1048576.0)).put("battery", Diagnostics.batteryLevel(this@MediaService) ?: JSONObject.NULL)
                    .put("elapsedS", (now - startedAt) / 1000).put("camera", facing ?: JSONObject.NULL)
                Thread { runCatching { Api(Store(this@MediaService).server!!, Store(this@MediaService).token).post("/v1/device/media-sessions/$sessionId/stats", o) } }.start()
            }
            main.postDelayed(this, 3000)
        }
    }

    // ------------- teardown -------------
    fun endFromServer(reason: String) = main.post { end(reason, notifyServer = false) }

    fun end(reason: String, error: String? = null, notifyServer: Boolean = true) {
        if (ended) return
        ended = true
        main.removeCallbacks(statsTick)
        if (notifyServer) AgentService.instance?.sendWs(JSONObject().put("type", "media_end").put("sessionId", sessionId).put("reason", reason)
            .put("battery", Diagnostics.batteryLevel(this)).apply { error?.let { put("error", it.take(500)) } })
        AppLog.i("media", "session ${if (::sessionId.isInitialized) sessionId.take(8) else "?"} ended: $reason ${error ?: ""}")
        runCatching { capturer?.stopCapture() }
        runCatching { capturer?.dispose() }
        runCatching { pc?.close() }
        runCatching { videoTrack?.dispose(); audioTrack?.dispose() }
        runCatching { textureHelper?.dispose() }
        runCatching { factory?.dispose() }
        runCatching { egl?.release() }
        pc = null; capturer = null; factory = null
        instance = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() { if (!ended) end("service_destroyed"); super.onDestroy() }

    companion object {
        private const val CH = "media_live"
        private const val NOTIF = 77
        private const val ACTION_STOP = "stop"
        @Volatile var instance: MediaService? = null

        fun start(ctx: Context, session: JSONObject, projection: Intent?) {
            ctx.startForegroundService(Intent(ctx, MediaService::class.java).putExtra("session", session.toString()).apply { projection?.let { putExtra("projection", it) } })
        }
    }
}

@Suppress("DEPRECATION")
private fun Intent.getParcelableExtraCompat(name: String): Intent? =
    if (Build.VERSION.SDK_INT >= 33) getParcelableExtra(name, Intent::class.java) else getParcelableExtra(name)
