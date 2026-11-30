package com.jpluker.spotifyalt

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Small encrypted store for DeepDive's sign-in and keys. AES-GCM with a key that lives in the
 * Android Keystore and can't be read out of it; the encrypted values sit in the app's private
 * SharedPreferences. Nothing here ever reaches Spotify's page (SECURITY-BASELINE 2).
 */
class SecretStore(context: Context, private val name: String) {
    private val prefs = context.applicationContext.getSharedPreferences("secret-$name", Context.MODE_PRIVATE)
    private val alias = "heartline-$name"

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(alias, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    fun put(field: String, value: String?) {
        if (value == null) {
            prefs.edit().remove(field).apply()
            return
        }
        try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, key())
            val sealed = cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8))
            prefs.edit().putString(field, Base64.encodeToString(sealed, Base64.NO_WRAP)).apply()
        } catch (e: Exception) {
            Log.e(TAG, "Couldn't save $field (${e.javaClass.simpleName})")
            prefs.edit().remove(field).apply()
        }
    }

    fun get(field: String): String? {
        val stored = prefs.getString(field, null) ?: return null
        return try {
            val sealed = Base64.decode(stored, Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 0, 12))
            String(cipher.doFinal(sealed, 12, sealed.size - 12), Charsets.UTF_8)
        } catch (e: Exception) {
            // A key reset (restore to a new phone, say) makes old values unreadable: drop them.
            Log.w(TAG, "Couldn't read $field (${e.javaClass.simpleName}); clearing it")
            prefs.edit().remove(field).apply()
            null
        }
    }

    companion object {
        private const val TAG = "SpotifyAlt"
    }
}
