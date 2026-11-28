package com.parentalplatform.child

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Looper
import java.util.concurrent.Executors

/** Single-shot location via the platform LocationManager (works without Google Play services). */
object Locator {
    fun hasPermission(ctx: Context) = ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
        ctx.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
    fun hasBackground(ctx: Context) = ctx.checkSelfPermission(Manifest.permission.ACCESS_BACKGROUND_LOCATION) == PackageManager.PERMISSION_GRANTED

    @Suppress("MissingPermission", "DEPRECATION")
    fun current(ctx: Context, cb: (Location?) -> Unit) {
        if (!hasPermission(ctx)) return cb(null)
        val lm = ctx.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        val provider = listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER).firstOrNull { runCatching { lm.isProviderEnabled(it) }.getOrDefault(false) }
            ?: return cb(lastKnown(lm))
        if (Build.VERSION.SDK_INT >= 30) {
            lm.getCurrentLocation(provider, null, Executors.newSingleThreadExecutor()) { loc -> cb(loc ?: lastKnown(lm)) }
        } else {
            lm.requestSingleUpdate(provider, object : LocationListener {
                override fun onLocationChanged(l: Location) = cb(l)
            }, Looper.getMainLooper())
        }
    }

    @Suppress("MissingPermission")
    private fun lastKnown(lm: LocationManager): Location? = lm.getProviders(true).mapNotNull { runCatching { lm.getLastKnownLocation(it) }.getOrNull() }.maxByOrNull { it.time }
}
