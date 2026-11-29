package com.parentalplatform.child

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Local state. The device token is encrypted with an AES-GCM key held in the Android Keystore
 * (non-exportable), so a backup/file copy of the prefs doesn't leak the credential.
 */
class Store(ctx: Context) {
    private val prefs = ctx.getSharedPreferences("pp_state", Context.MODE_PRIVATE)

    var server: String?
        get() = prefs.getString("server", null)
        set(v) = prefs.edit().putString("server", v).apply()
    var deviceId: String?
        get() = prefs.getString("deviceId", null)
        set(v) = prefs.edit().putString("deviceId", v).apply()
    var childName: String?
        get() = prefs.getString("childName", null)
        set(v) = prefs.edit().putString("childName", v).apply()
    var familyName: String?
        get() = prefs.getString("familyName", null)
        set(v) = prefs.edit().putString("familyName", v).apply()
    var policyVersion: Int
        get() = prefs.getInt("policyVersion", 0)
        set(v) = prefs.edit().putInt("policyVersion", v).apply()
    var localLock: Boolean
        get() = prefs.getBoolean("localLock", false)
        set(v) = prefs.edit().putBoolean("localLock", v).apply()

    var token: String?
        get() = prefs.getString("tokenEnc", null)?.let { runCatching { decrypt(it) }.getOrNull() }
        set(v) { prefs.edit().apply { if (v == null) remove("tokenEnc") else putString("tokenEnc", encrypt(v)) }.apply() }

    val isPaired get() = token != null && server != null

    var rules: Rules
        get() = prefs.getString("rules", null)?.let { runCatching { Rules.parse(JSONObject(it)) }.getOrNull() } ?: Rules()
        private set(_) {}
    fun saveRulesJson(json: JSONObject, version: Int) { prefs.edit().putString("rules", json.toString()).putInt("policyVersion", version).apply() }

    /** Live session in progress (survives process death so the agent can report what happened after a restart). */
    fun saveActiveMedia(sessionId: String, startedAt: Long) { prefs.edit().putString("mediaActiveId", sessionId).putLong("mediaActiveAt", startedAt).commit() }
    fun clearActiveMedia() { prefs.edit().remove("mediaActiveId").remove("mediaActiveAt").commit() }
    val activeMedia: Pair<String, Long>? get() = prefs.getString("mediaActiveId", null)?.let { it to prefs.getLong("mediaActiveAt", 0) }

    fun clear() { prefs.edit().clear().apply() }

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        return gen.generateKey()
    }
    private fun encrypt(plain: String): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val ct = c.doFinal(plain.toByteArray())
        return Base64.encodeToString(c.iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP)
    }
    private fun decrypt(s: String): String {
        val (iv, ct) = s.split(":").map { Base64.decode(it, Base64.NO_WRAP) }
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv)) }
        return String(c.doFinal(ct))
    }
    companion object { private const val ALIAS = "pp_device_token" }
}
