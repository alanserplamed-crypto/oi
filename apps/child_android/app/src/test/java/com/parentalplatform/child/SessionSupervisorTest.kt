package com.parentalplatform.child

import com.parentalplatform.child.SessionSupervisor.Action.End
import com.parentalplatform.child.SessionSupervisor.Action.Report
import com.parentalplatform.child.SessionSupervisor.Peer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionSupervisorTest {
    private fun sup() = SessionSupervisor(startedAt = 0, connectTimeoutMs = 45_000, reconnectGraceMs = 65_000, signalingGraceMs = 75_000, captureGraceMs = 60_000, disconnectDebounceMs = 3_000)

    @Test fun connectingThenLive() {
        val s = sup()
        assertEquals(listOf(Report("connecting", null)), s.onPeer(Peer.CONNECTING, 100))
        assertEquals(listOf(Report("live", null)), s.onPeer(Peer.CONNECTED, 900))
        assertTrue(s.isLive)
        assertEquals(emptyList<Any>(), s.tick(5_000)) // no duplicate reports
    }

    @Test fun firstConnectionTimeout() {
        val s = sup()
        s.onPeer(Peer.CONNECTING, 0)
        assertEquals(emptyList<Any>(), s.tick(44_999))
        assertEquals(listOf(End("webrtc_connect_timeout")), s.tick(45_000))
        assertEquals(emptyList<Any>(), s.onPeer(Peer.CONNECTED, 46_000)) // never revived after ending
    }

    @Test fun shortBlipIsNotReported() {
        val s = sup()
        s.onPeer(Peer.CONNECTED, 1_000)
        assertEquals(emptyList<Any>(), s.onPeer(Peer.DISCONNECTED, 10_000))
        assertEquals(emptyList<Any>(), s.tick(12_000))
        assertEquals(emptyList<Any>(), s.onPeer(Peer.CONNECTED, 12_500)) // still "live" as far as the server knows
    }

    @Test fun longDisconnectIsReportedThenRecovers() {
        val s = sup()
        s.onPeer(Peer.CONNECTED, 1_000)
        s.onPeer(Peer.DISCONNECTED, 10_000)
        assertEquals(listOf(Report("reconnecting", "peer_disconnected")), s.tick(13_000))
        assertEquals(listOf(Report("reconnecting", "peer_failed")), s.onPeer(Peer.FAILED, 20_000))
        assertEquals(listOf(Report("live", null)), s.onPeer(Peer.CONNECTED, 25_000))
    }

    @Test fun reconnectDeadlineNotResetByRebuiltPeerFlapping() {
        val s = sup()
        s.onPeer(Peer.CONNECTED, 1_000)
        s.onPeer(Peer.FAILED, 10_000)
        s.onPeer(Peer.NEW, 20_000)          // viewer created a new peer connection
        s.onPeer(Peer.CONNECTING, 30_000)
        s.onPeer(Peer.FAILED, 60_000)
        s.onPeer(Peer.NEW, 70_000)
        assertEquals(listOf(End("reconnect_timeout:peer_new")), s.tick(75_000)) // 65 s after the first failure
    }

    @Test fun signalingLossEndsAfterGraceAndResendsStateWhenBack() {
        val s = sup()
        s.onPeer(Peer.CONNECTED, 1_000)
        assertEquals(emptyList<Any>(), s.onSignaling(false, 10_000))
        assertEquals(emptyList<Any>(), s.onPeer(Peer.DISCONNECTED, 11_000)) // can't report while offline
        assertEquals(emptyList<Any>(), s.onPeer(Peer.CONNECTED, 12_000))
        assertEquals(listOf(Report("live", null)), s.onSignaling(true, 20_000)) // server gets the current state again
        s.onSignaling(false, 30_000)
        assertEquals(emptyList<Any>(), s.tick(104_999))
        assertEquals(listOf(End("signaling_lost")), s.tick(105_000))
    }

    @Test fun captureLossPausesThenEndsAsCameraUnavailable() {
        val s = sup()
        s.onPeer(Peer.CONNECTED, 1_000)
        assertEquals(listOf(Report("capture_paused", "camera_disconnected")), s.onCapture("camera_disconnected", 5_000))
        assertEquals(listOf(Report("live", null)), s.onCapture(null, 15_000))
        s.onCapture("camera_error", 20_000)
        assertEquals(listOf(End("camera_unavailable:camera_error")), s.tick(80_000))
    }

    @Test fun voluntaryEndWinsAndIsFinal() {
        val s = sup()
        s.onPeer(Peer.CONNECTED, 1_000)
        s.onPeer(Peer.FAILED, 2_000)
        assertEquals(listOf(End("ended_on_device_notification")), s.end("ended_on_device_notification"))
        assertEquals(emptyList<Any>(), s.end("reconnect_timeout"))
        assertEquals(emptyList<Any>(), s.onPeer(Peer.CONNECTED, 3_000))
        assertEquals(emptyList<Any>(), s.tick(1_000_000))
        assertEquals("ended_on_device_notification", s.endReason)
    }

    @Test fun exitReasonsMatchServerCodes() {
        assertEquals("process_killed:low_memory", ExitReasons.code(3))
        assertEquals("permission_revoked", ExitReasons.code(8))
        assertEquals("process_force_stopped", ExitReasons.code(10))
        assertEquals("process_force_stopped:user_stopped", ExitReasons.code(11))
        assertEquals("process_killed:other_99", ExitReasons.code(99))
    }
}
