package com.parentalplatform.child

/**
 * Pure state machine (no Android types) that decides, for one live session, what to report to the server
 * and when to give up. Times are injected so it is unit-tested on the JVM.
 *
 * Inputs: peer-connection state, signaling (WebSocket) up/down, capture ok/lost.
 * Outputs: [Action.Report] when the externally visible state changes, [Action.End] when a deadline passes.
 *
 * Rules:
 *  - never restarts an ended session; once [end] or a deadline fires, every later call returns nothing;
 *  - a short "disconnected" blip (< [disconnectDebounceMs]) is not reported, to avoid flapping;
 *  - the reconnection deadline is measured from the moment the peer left CONNECTED and is NOT reset by
 *    intermediate states of a rebuilt peer connection (NEW/CONNECTING), so flapping can't keep a dead session alive.
 */
class SessionSupervisor(
    private val startedAt: Long,
    private val connectTimeoutMs: Long = 45_000,
    private val reconnectGraceMs: Long = 65_000,
    private val signalingGraceMs: Long = 75_000,
    private val captureGraceMs: Long = 60_000,
    private val disconnectDebounceMs: Long = 3_000,
) {
    enum class Peer { NEW, CONNECTING, CONNECTED, DISCONNECTED, FAILED, CLOSED }

    sealed interface Action {
        data class Report(val state: String, val cause: String?) : Action
        data class End(val reason: String) : Action
    }

    private var peer = Peer.NEW
    private var everConnected = false
    private var problemSince = 0L          // when the peer left CONNECTED (0 = no problem)
    private var signalingUp = true
    private var signalingDownSince = 0L
    private var captureCause: String? = null
    private var captureLostSince = 0L
    private var reported: Pair<String, String?>? = null
    var ended = false; private set
    var endReason: String? = null; private set

    val isLive get() = !ended && peer == Peer.CONNECTED && captureCause == null

    fun onPeer(s: Peer, now: Long): List<Action> {
        if (ended) return emptyList()
        peer = s
        if (s == Peer.CONNECTED) { everConnected = true; problemSince = 0 }
        else if (everConnected && problemSince == 0L) problemSince = now
        return evaluate(now)
    }

    fun onSignaling(up: Boolean, now: Long): List<Action> {
        if (ended || up == signalingUp) return emptyList()
        signalingUp = up
        signalingDownSince = if (up) 0 else now
        if (up) reported = null // the server may have missed reports while we were offline: send the current state again
        return evaluate(now)
    }

    /** cause = null means capture is running normally. */
    fun onCapture(cause: String?, now: Long): List<Action> {
        if (ended || cause == captureCause) return emptyList()
        captureCause = cause
        captureLostSince = if (cause == null) 0 else now
        return evaluate(now)
    }

    fun tick(now: Long): List<Action> = evaluate(now)

    /** Voluntary or external end: always wins, never followed by a restart. */
    fun end(reason: String): List<Action> {
        if (ended) return emptyList()
        ended = true; endReason = reason
        return listOf(Action.End(reason))
    }

    private fun evaluate(now: Long): List<Action> {
        if (ended) return emptyList()
        if (!signalingUp && now - signalingDownSince >= signalingGraceMs) return end("signaling_lost")
        captureCause?.let { c -> if (now - captureLostSince >= captureGraceMs) return end(captureEndReason(c)) }
        if (!everConnected && peer != Peer.CONNECTED && now - startedAt >= connectTimeoutMs) return end("webrtc_connect_timeout")
        if (problemSince > 0 && now - problemSince >= reconnectGraceMs) return end("reconnect_timeout:peer_${peer.name.lowercase()}")

        val state: Pair<String, String?> = when {
            captureCause != null -> "capture_paused" to captureCause
            peer == Peer.CONNECTED -> "live" to null
            !everConnected -> "connecting" to null
            peer == Peer.DISCONNECTED && now - problemSince < disconnectDebounceMs -> return emptyList()
            peer == Peer.DISCONNECTED -> "reconnecting" to "peer_disconnected"
            else -> "reconnecting" to "peer_failed"
        }
        if (!signalingUp || state == reported) return emptyList()
        reported = state
        return listOf(Action.Report(state.first, state.second))
    }

    companion object {
        fun captureEndReason(cause: String) = if (cause.startsWith("camera_")) "camera_unavailable:$cause" else "capture_lost:$cause"
    }
}
