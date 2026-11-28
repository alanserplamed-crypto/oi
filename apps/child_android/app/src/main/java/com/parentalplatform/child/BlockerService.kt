package com.parentalplatform.child

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.provider.Settings
import android.telecom.TelecomManager
import android.view.accessibility.AccessibilityEvent
import android.view.inputmethod.InputMethodManager
import java.time.ZonedDateTime

/**
 * Enforcement point. Only observes which package owns the foreground window (no content access,
 * canRetrieveWindowContent=false) and shows the block screen when the policy says so.
 */
class BlockerService : AccessibilityService() {
    private lateinit var store: Store
    private var engine = PolicyEngine(emptySet())
    private var current: String? = null
    private var usageCache: Map<String, Long> = emptyMap()
    private var usageAt = 0L
    private var lastBlock = 0L

    override fun onServiceConnected() {
        store = Store(this)
        instance = this
        engine = PolicyEngine(exemptPackages())
        AgentService.start(this)
    }

    override fun onAccessibilityEvent(e: AccessibilityEvent) {
        if (e.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return
        val pkg = e.packageName?.toString() ?: return
        if (pkg == current) return
        current = pkg
        recheck()
    }

    override fun onInterrupt() {}
    override fun onDestroy() { instance = null; super.onDestroy() }

    /** Re-evaluates the current foreground app (called on window change, policy change and every 30s). */
    fun recheck() {
        val pkg = current ?: return
        if (!store.isPaired) return
        val rules = store.rules
        val zone = AgentService.instance?.zone() ?: java.time.ZoneId.systemDefault()
        if (System.currentTimeMillis() - usageAt > 30_000) { usageCache = Usage.today(this, zone); usageAt = System.currentTimeMillis() }
        val d = engine.decide(rules, pkg, ZonedDateTime.now(zone), usageCache, store.localLock)
        if (d is Decision.Blocked) {
            if (System.currentTimeMillis() - lastBlock < 1500) return
            lastBlock = System.currentTimeMillis()
            performGlobalAction(GLOBAL_ACTION_HOME)
            startActivity(Intent(this, BlockActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                .putExtra("pkg", pkg).putExtra("reason", d.reason.name).putExtra("detail", d.detail))
        }
    }

    /** Never blocked: this app, system UI, launchers, phone/emergency, keyboards, settings. */
    private fun exemptPackages(): Set<String> {
        val s = mutableSetOf(packageName, "com.android.systemui", "android", "com.android.settings", "com.android.phone", "com.android.emergency", "com.google.android.dialer")
        packageManager.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0).forEach { s += it.activityInfo.packageName }
        runCatching { getSystemService(TelecomManager::class.java).defaultDialerPackage?.let { s += it } }
        runCatching { getSystemService(InputMethodManager::class.java).enabledInputMethodList.forEach { s += it.packageName } }
        Settings.Secure.getString(contentResolver, "sms_default_application")?.let { s += it }
        return s
    }

    companion object { @Volatile var instance: BlockerService? = null }
}
