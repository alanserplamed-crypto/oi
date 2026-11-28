package com.parentalplatform.child

import android.Manifest
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import org.json.JSONObject

object Permissions {
    fun accessibilityEnabled(ctx: Context): Boolean {
        val enabled = Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: return false
        val me = ComponentName(ctx, BlockerService::class.java).flattenToString()
        return enabled.split(':').any { it.equals(me, ignoreCase = true) }
    }
    fun notifications(ctx: Context) = Build.VERSION.SDK_INT < 33 || ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED &&
        ctx.getSystemService(NotificationManager::class.java).areNotificationsEnabled()
    fun batteryUnrestricted(ctx: Context) = ctx.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(ctx.packageName)

    /** Reported to the guardian; losing a previously granted one raises a tamper alert server-side. */
    fun snapshot(ctx: Context): JSONObject = JSONObject()
        .put("usageStats", Usage.hasPermission(ctx))
        .put("accessibility", accessibilityEnabled(ctx))
        .put("location", Locator.hasPermission(ctx))
        .put("backgroundLocation", Locator.hasBackground(ctx))
        .put("notifications", notifications(ctx))
        .put("batteryUnrestricted", batteryUnrestricted(ctx))
        .put("camera", Diagnostics.has(ctx, Manifest.permission.CAMERA))
        .put("microphone", Diagnostics.has(ctx, Manifest.permission.RECORD_AUDIO))
        // Files module: system picker + share sheet need no storage permission (no broad media access requested).
        .put("filesSystemPicker", true).put("filesShareSheet", true).put("broadStorageAccess", false)
}
