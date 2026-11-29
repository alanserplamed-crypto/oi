package com.parentalplatform.child

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionManager
import android.app.NotificationManager
import android.os.Build
import android.os.Bundle
import org.json.JSONObject

/**
 * On-device consent for a live session. Nothing is captured unless the person holding the device taps "Aceitar".
 * Screen sharing additionally requires Android's own MediaProjection confirmation dialog.
 */
class MediaConsentActivity : Activity() {
    private lateinit var session: JSONObject
    private var decided = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        session = JSONObject(intent.getStringExtra("session") ?: return finish())
        instance = this
        render()
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); setIntent(intent); session = JSONObject(intent.getStringExtra("session") ?: return); decided = false; render() }

    private fun kindLabel(k: String) = when (k) { "camera" -> "a CÂMERA"; "microphone" -> "o MICROFONE"; "screen" -> "a TELA"; else -> k }

    private fun render() {
        val kind = session.getString("kind")
        val who = session.optString("requestedBy", "Responsável") + if (session.optBoolean("requestedByAdmin")) " (equipe de testes, acesso administrativo)" else ""
        val opts = session.optJSONObject("options") ?: JSONObject()
        setContentView(column(56) {
            text("Pedido de transmissão ao vivo", 24f, bold = true)
            text("$who quer ver ${kindLabel(kind)} deste dispositivo agora.", 18f)
            if (kind == "camera") text("Câmera: ${if (opts.optString("facing") == "front") "frontal" else "traseira"}${if (opts.optBoolean("withAudio")) " + áudio" else ""}", 14f)
            text("• Só começa se você aceitar.\n• Uma notificação com o botão ENCERRAR fica visível durante toda a transmissão.\n" +
                "• O Android mostra o indicador de câmera/microfone na barra de status.\n• Duração máxima: ${session.optInt("maxMinutes", 30)} min.\n" +
                "• Continua se você minimizar ou trocar de app; se a conexão cair, reconecta sozinha por até ${session.optInt("reconnectGraceSeconds", 60)} s.\n" +
                "• Se você encerrar, ela não recomeça sozinha.", 14f)
            button("✅ Aceitar") { accept() }
            button("❌ Recusar") { decline("declined_on_device") }
        })
    }

    private fun accept() {
        val kind = session.getString("kind")
        val need = buildList {
            // The "transmitting" notification is mandatory: without it (Android 13+ runtime permission) we don't start.
            if (Build.VERSION.SDK_INT >= 33) add(Manifest.permission.POST_NOTIFICATIONS)
            if (kind == "camera") add(Manifest.permission.CAMERA)
            if (kind == "microphone" || session.optJSONObject("options")?.optBoolean("withAudio") == true) add(Manifest.permission.RECORD_AUDIO)
        }.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (need.isNotEmpty()) { requestPermissions(need.toTypedArray(), REQ_PERMS); return }
        proceed()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        val denied = permissions.filterIndexed { i, _ -> grantResults.getOrNull(i) != PackageManager.PERMISSION_GRANTED }
        if (grantResults.isNotEmpty() && denied.isEmpty()) proceed()
        else decline(if (denied == listOf(Manifest.permission.POST_NOTIFICATIONS)) "notifications_permission_denied" else "os_permission_denied")
    }

    private fun proceed() {
        if (!getSystemService(NotificationManager::class.java).areNotificationsEnabled()) { decline("notifications_permission_denied"); return }
        if (session.getString("kind") == "screen") {
            val mpm = getSystemService(MediaProjectionManager::class.java)
            @Suppress("DEPRECATION") startActivityForResult(mpm.createScreenCaptureIntent(), REQ_SCREEN)
        } else start(null)
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION") super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_SCREEN) return
        if (resultCode == RESULT_OK && data != null) start(data) else decline("screen_capture_dialog_denied")
    }

    private fun start(projection: Intent?) {
        decided = true
        MediaService.start(this, session, projection)
        finish()
    }

    private fun decline(reason: String) {
        decided = true
        AgentService.instance?.sendWs(JSONObject().put("type", "media_decline").put("sessionId", session.getString("id")).put("reason", reason))
        AppLog.i("media", "session ${session.getString("id").take(8)} declined: $reason")
        finish()
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        if (!decided && isFinishing) decline("dismissed_on_device")
        super.onDestroy()
    }

    companion object {
        private const val REQ_PERMS = 10
        private const val REQ_SCREEN = 11
        @Volatile var instance: MediaConsentActivity? = null
        fun closeIfFor(sessionId: String) { instance?.let { a -> if (a.session.optString("id") == sessionId) a.runOnUiThread { a.decided = true; a.finish() } } }
    }
}
