package com.parentalplatform.child

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.LinearLayout
import android.widget.Toast
import org.json.JSONObject
import java.time.ZonedDateTime

/** Transparency screen: what is supervised, which permissions are active, SOS and requests. */
class MainActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (!Store(this).isPaired) { startActivity(Intent(this, PairActivity::class.java)); finish() }
    }

    override fun onResume() {
        super.onResume()
        val store = Store(this)
        if (!store.isPaired) { startActivity(Intent(this, PairActivity::class.java)); finish(); return }
        AgentService.start(this, AgentService.ACTION_REPORT_NOW)
        render(store)
    }

    private fun render(store: Store) {
        val rules = store.rules
        val zone = AgentService.instance?.zone() ?: java.time.ZoneId.systemDefault()
        val engine = PolicyEngine(setOf(packageName))
        val usage = Usage.today(this, zone)
        setContentView(column {
            text("Dispositivo supervisionado", 24f, bold = true)
            text("Perfil: ${store.childName ?: "-"}\nFamília: ${store.familyName ?: "-"}\nConexão: ${if (AgentService.instance?.connected == true) "online" else "offline (regras continuam valendo)"}")

            button("🆘  SOS — pedir ajuda agora") { sos() }
            MediaService.instance?.let { m -> button("🔴 Transmissão ao vivo em andamento — ENCERRAR") { m.end("ended_on_device_app"); render(store) } }
            button("📁 Compartilhar arquivos com os responsáveis") { startActivity(Intent(this@MainActivity, ShareActivity::class.java)) }

            text("Hoje", 18f, bold = true)
            val used = usage.filterKeys { it != packageName }.values.sum() / 60
            val rem = engine.remainingMinutes(rules, ZonedDateTime.now(zone), usage)
            text("Tempo de tela: $used min" + (rem?.let { " — restam $it min" } ?: " (sem limite diário)"))
            engine.activeSchedule(rules, ZonedDateTime.now(zone))?.let { text("Horário ativo: ${it.name}") }
            button("Pedir mais 30 minutos") { requestTime() }

            text("Regras ativas (definidas pelos responsáveis)", 18f, bold = true)
            text(buildString {
                append("• Limite diário: ${rules.dailyLimitMinutes?.let { "$it min" } ?: "nenhum"}\n")
                append("• Apps bloqueados: ${rules.blockedApps.size}\n")
                append("• Limites por app: ${rules.appLimits.size}\n")
                append("• Horários: ${rules.schedules.filter { it.enabled }.joinToString { it.name }.ifEmpty { "nenhum" }}\n")
                append("• Localização compartilhada: ${if (rules.locationEnabled) "sim, a cada ${rules.locationIntervalMinutes} min" else "não"}")
                if (rules.locked || store.localLock) append("\n• Dispositivo PAUSADO pelos responsáveis")
            }, 14f)

            text("Permissões necessárias", 18f, bold = true)
            perm("Acesso ao uso (relatórios e limites)", Usage.hasPermission(context)) { startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)) }
            perm("Acessibilidade (aplicar bloqueios e horários)", Permissions.accessibilityEnabled(context)) { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
            perm("Notificações", Permissions.notifications(context)) {
                if (Build.VERSION.SDK_INT >= 33) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
                else startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
            }
            perm("Câmera (somente em transmissões que você aceitar)", Diagnostics.has(context, Manifest.permission.CAMERA)) { requestPermissions(arrayOf(Manifest.permission.CAMERA), 4) }
            perm("Microfone (somente em transmissões que você aceitar)", Diagnostics.has(context, Manifest.permission.RECORD_AUDIO)) { requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 5) }
            perm("Localização", Locator.hasPermission(context)) { requestPermissions(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION), 2) }
            if (Locator.hasPermission(context)) perm("Localização em segundo plano (\"Permitir o tempo todo\")", Locator.hasBackground(context)) {
                requestPermissions(arrayOf(Manifest.permission.ACCESS_BACKGROUND_LOCATION), 3)
            }
            perm("Executar sem restrição de bateria (evita desconexões)", Permissions.batteryUnrestricted(context)) {
                startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
            }
            text("No Android 13+, se a Acessibilidade aparecer bloqueada: Configurações > Apps > ${getString(R.string.app_name)} > ⋮ > \"Permitir configurações restritas\".", 12f)
        })
    }

    private fun LinearLayout.perm(label: String, granted: Boolean, fix: () -> Unit) {
        if (granted) text("✅ $label", 14f) else button("⚠️ Ativar: $label") { fix() }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        AgentService.start(this, AgentService.ACTION_REPORT_NOW)
        render(Store(this))
    }

    private fun sos() {
        val agent = AgentService.instance ?: return toast("Serviço não iniciado")
        toast("Enviando SOS…")
        Locator.current(this) { loc ->
            val p = JSONObject()
            loc?.let { p.put("lat", it.latitude).put("lng", it.longitude).put("accuracy", it.accuracy.toDouble()) }
            agent.sendAlert("sos", p) { ok -> runOnUiThread { toast(if (ok) "SOS enviado aos responsáveis" else "Falha ao enviar SOS — sem internet? Ligue 190/192 em emergência.") } }
        }
    }

    private fun requestTime() {
        val agent = AgentService.instance ?: return toast("Serviço não iniciado")
        agent.sendAlert("time_request", JSONObject().put("minutes", 30).put("date", ZonedDateTime.now(agent.zone()).toLocalDate().toString())) { ok ->
            runOnUiThread { toast(if (ok) "Pedido enviado" else "Falha ao enviar") }
        }
    }

    private fun toast(s: String) = Toast.makeText(this, s, Toast.LENGTH_LONG).show()
}
