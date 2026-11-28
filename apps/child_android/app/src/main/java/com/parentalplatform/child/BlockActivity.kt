package com.parentalplatform.child

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.window.OnBackInvokedDispatcher
import android.widget.Toast
import org.json.JSONObject
import java.time.ZonedDateTime

class BlockActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= 33) onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) { goHome() }
        render()
    }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); setIntent(intent); render() }

    private fun render() {
        val pkg = intent.getStringExtra("pkg") ?: ""
        val label = Usage.label(this, pkg) ?: pkg
        val reason = runCatching { Reason.valueOf(intent.getStringExtra("reason") ?: "") }.getOrNull()
        val msg = when (reason) {
            Reason.LOCKED -> "O dispositivo foi pausado pelos responsáveis."
            Reason.APP_BLOCKED -> "\"$label\" foi bloqueado pelos responsáveis."
            Reason.SCHEDULE -> "Agora é horário de ${intent.getStringExtra("detail") ?: "pausa"}. \"$label\" não está liberado neste horário."
            Reason.APP_LIMIT -> "O limite diário de \"$label\" terminou."
            Reason.DAILY_LIMIT -> "Seu tempo de tela de hoje terminou."
            null -> "Este aplicativo não está disponível agora."
        }
        setContentView(column(64) {
            center()
            text("⏸", 64f)
            text("Pausa", 26f, bold = true)
            text(msg, 18f)
            if (reason == Reason.APP_LIMIT || reason == Reason.DAILY_LIMIT) {
                for (min in listOf(15, 30)) button("Pedir mais $min minutos") { requestTime(min, if (reason == Reason.APP_LIMIT) pkg else null) }
            }
            button("Voltar para a tela inicial") { goHome() }
        })
    }

    private fun requestTime(minutes: Int, appId: String?) {
        val agent = AgentService.instance ?: return Toast.makeText(this, "Sem conexão com o serviço", Toast.LENGTH_SHORT).show()
        val p = JSONObject().put("minutes", minutes).put("date", ZonedDateTime.now(agent.zone()).toLocalDate().toString())
        appId?.let { p.put("appId", it) }
        agent.sendAlert("time_request", p) { ok -> runOnUiThread { Toast.makeText(this, if (ok) "Pedido enviado aos responsáveis" else "Falha ao enviar — sem internet?", Toast.LENGTH_LONG).show() } }
    }

    private fun goHome() { startActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); finish() }
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() = goHome() // API < 33
}
