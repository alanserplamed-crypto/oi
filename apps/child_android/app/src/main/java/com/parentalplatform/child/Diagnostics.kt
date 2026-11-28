package com.parentalplatform.child

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.location.LocationManager
import android.media.projection.MediaProjectionManager
import android.net.ConnectivityManager
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import org.json.JSONArray
import org.json.JSONObject

/** "self_test" command: what this device can actually do right now (for the lab feature matrix). */
object Diagnostics {
    fun has(ctx: Context, p: String) = ctx.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

    fun mediaPermissions(ctx: Context) = JSONObject()
        .put("camera", has(ctx, Manifest.permission.CAMERA))
        .put("microphone", has(ctx, Manifest.permission.RECORD_AUDIO))

    fun run(ctx: Context): JSONObject {
        val o = JSONObject()
        o.put("device", JSONObject().put("manufacturer", Build.MANUFACTURER).put("model", Build.MODEL).put("sdk", Build.VERSION.SDK_INT)
            .put("release", Build.VERSION.RELEASE).put("app", BuildConfig.VERSION_NAME).put("debugBuild", BuildConfig.DEBUG))
        o.put("permissions", Permissions.snapshot(ctx))
        val cams = JSONArray()
        runCatching {
            val cm = ctx.getSystemService(CameraManager::class.java)
            for (id in cm.cameraIdList) {
                val c = cm.getCameraCharacteristics(id)
                cams.put(JSONObject().put("id", id).put("facing", when (c.get(CameraCharacteristics.LENS_FACING)) { CameraCharacteristics.LENS_FACING_FRONT -> "front"; CameraCharacteristics.LENS_FACING_BACK -> "back"; else -> "external" }))
            }
        }.onFailure { o.put("cameraError", it.message) }
        o.put("cameras", cams)
        o.put("microphoneHardware", ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_MICROPHONE))
        o.put("screenCaptureApi", ctx.getSystemService(MediaProjectionManager::class.java) != null)
        val lm = ctx.getSystemService(LocationManager::class.java)
        o.put("locationProviders", JSONObject().put("gps", runCatching { lm.isProviderEnabled(LocationManager.GPS_PROVIDER) }.getOrDefault(false))
            .put("network", runCatching { lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) }.getOrDefault(false)))
        val pm = ctx.getSystemService(PowerManager::class.java)
        o.put("power", JSONObject().put("powerSaveMode", pm.isPowerSaveMode).put("ignoringBatteryOptimizations", pm.isIgnoringBatteryOptimizations(ctx.packageName))
            .put("deviceIdle", pm.isDeviceIdleMode))
        val bm = ctx.getSystemService(BatteryManager::class.java)
        o.put("battery", JSONObject().put("level", bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY)).put("charging", bm.isCharging)
            .put("currentNowMicroA", bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW)))
        val cm = ctx.getSystemService(ConnectivityManager::class.java)
        o.put("network", JSONObject().put("active", cm.activeNetwork != null).put("metered", cm.isActiveNetworkMetered)
            .put("restrictBackground", cm.restrictBackgroundStatus))
        o.put("agent", JSONObject().put("wsConnected", AgentService.instance?.connected == true).put("blockerRunning", BlockerService.instance != null)
            .put("mediaSessionActive", MediaService.instance != null))
        return o
    }

    fun batteryLevel(ctx: Context): Int? = runCatching { ctx.getSystemService(BatteryManager::class.java).getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) }.getOrNull()?.takeIf { it in 0..100 }
}
