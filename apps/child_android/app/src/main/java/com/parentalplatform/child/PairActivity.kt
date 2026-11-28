package com.parentalplatform.child

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.widget.CheckBox
import android.widget.EditText
import android.widget.TextView
import org.json.JSONObject
import kotlin.concurrent.thread

/** Pairing with explicit, informed consent shown on the supervised device itself. */
class PairActivity : Activity() {
    private lateinit var server: EditText
    private lateinit var code: EditText
    private lateinit var name: EditText
    private lateinit var consent: CheckBox
    private lateinit var status: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Store(this).isPaired) { startActivity(Intent(this, MainActivity::class.java)); finish(); return }
        setContentView(column {
            text("Vincular este dispositivo", 24f, bold = true)
            text("No app dos responsáveis, toque em \"Adicionar dispositivo\" para gerar o código de vinculação (válido por 10 minutos).")
            text("Servidor", 14f, bold = true)
            server = EditText(context).apply { setText(BuildConfig.DEFAULT_SERVER); inputType = InputType.TYPE_TEXT_VARIATION_URI }.also { addView(it) }
            text("Código de vinculação", 14f, bold = true)
            code = EditText(context).apply { hint = "XXXX-XXXX"; inputType = InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS }.also { addView(it) }
            text("Nome deste dispositivo", 14f, bold = true)
            name = EditText(context).apply { setText(defaultName()) }.also { addView(it) }
            text("O que acontece ao vincular", 16f, bold = true)
            text("• Este dispositivo passa a ser supervisionado pelos responsáveis da família.\n" +
                "• Uma notificação permanente mostra que a supervisão está ativa.\n" +
                "• São enviados aos responsáveis: nível de bateria, status de conexão, tempo de uso por aplicativo e — somente se ativado por eles — a localização.\n" +
                "• Os responsáveis podem bloquear aplicativos e definir horários e limites.\n" +
                "• NÃO são coletados: mensagens, conversas, fotos, senhas, o que é digitado, áudio ou câmera.\n" +
                "• A supervisão pode ser encerrada pelos responsáveis a qualquer momento, apagando os dados do dispositivo.", 14f)
            consent = CheckBox(context).apply { text = "Entendi e concordo com a supervisão deste dispositivo" }.also { addView(it) }
            button("Vincular") { pair() }
            status = text("", 14f)
        })
        handleDeepLink(intent)
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); handleDeepLink(intent) }
    private fun handleDeepLink(i: Intent?) { i?.data?.getQueryParameter("code")?.let { code.setText(it) } }

    private fun defaultName() = Settings.Global.getString(contentResolver, "device_name") ?: "${Build.MANUFACTURER} ${Build.MODEL}"

    private fun pair() {
        val srv = server.text.toString().trim().trimEnd('/')
        if (!consent.isChecked) { status.text = "É necessário confirmar o consentimento."; return }
        if (!srv.startsWith("https://") && !(BuildConfig.DEBUG && srv.startsWith("http://"))) { status.text = "O servidor deve usar https://"; return }
        status.text = "Vinculando…"
        val body = JSONObject().put("code", code.text.toString().trim()).put("platform", "android")
            .put("name", name.text.toString().trim().ifEmpty { defaultName() }.take(80))
            .put("model", "${Build.MANUFACTURER} ${Build.MODEL}".take(120))
            .put("osVersion", "Android ${Build.VERSION.RELEASE}").put("appVersion", BuildConfig.VERSION_NAME)
        thread {
            val r = runCatching { Api(srv, null).post("/v1/pair/claim", body) }
            runOnUiThread {
                r.onSuccess { res ->
                    val s = Store(this)
                    s.server = srv
                    s.token = res.getString("deviceToken")
                    s.deviceId = res.getString("deviceId")
                    s.childName = res.getString("childName")
                    res.optJSONObject("policy")?.let { p -> s.saveRulesJson(p.getJSONObject("rules"), p.optInt("version")) }
                    runCatching { s.familyName = Api(srv, s.token).get("/v1/device/me").optString("familyName") }
                    AgentService.start(this)
                    startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK or Intent.FLAG_ACTIVITY_NEW_TASK))
                    finish()
                }.onFailure { e ->
                    status.text = when ((e as? ApiException)?.error) {
                        "invalid_or_expired_code" -> "Código inválido ou expirado. Gere um novo no app dos responsáveis."
                        null -> "Não foi possível conectar ao servidor: ${e.message}"
                        else -> "Erro: ${e.message}"
                    }
                }
            }
        }
    }
}
