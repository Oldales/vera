package com.notdxbi.dxbi.tv.diagnostics

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import okio.ByteString.Companion.decodeBase64
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Encrypts sensitive dx.bi/Vera plugin API keys (`tmdbKey`, `mdblistKey`, `tvdbKey`,
 * `veraOpenRouterKey`, `veraBorrowedKey`) at rest using an Android Keystore AES-256-GCM key,
 * keeping plaintext keys out of `plugin-settings` SharedPreferences.
 *
 * If Android Keystore is unavailable, secret writes fail closed (never silently falling back to
 * plaintext SharedPreferences). Existing plaintext keys from older builds are migrated on first
 * read/write once encrypted storage succeeds.
 */
object VeraPluginSecrets {
    private const val TAG = "VeraPluginSecrets"
    private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
    private const val KEY_ALIAS = "vera_plugin_secrets_v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_TAG_BITS = 128
    private const val BLOB_PREFIX = "v1:"
    private const val VAULT_PREFS = "plugin-settings-vault"
    private const val VAULT_KEY = "dxbi_secrets"
    private const val PLUGIN_PREFS = "plugin-settings"
    private const val DXBI_KEY = "dxbi"
    internal const val SECRETS_REV_KEY = "dxbi_secrets_rev"

    val SECRET_KEYS: Set<String> = setOf(
        "tmdbKey",
        "mdblistKey",
        "tvdbKey",
        "veraOpenRouterKey",
        "veraBorrowedKey",
    )

    private val lock = Any()

    internal fun isSecretKey(plugin: String, key: String): Boolean =
        plugin == DXBI_KEY && key in SECRET_KEYS

    internal fun encryptString(plaintext: String, key: SecretKey): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val iv = cipher.iv
        val ciphertext = cipher.doFinal(plaintext.toByteArray(Charsets.UTF_8))
        return BLOB_PREFIX + iv.toByteString().base64() + ":" + ciphertext.toByteString().base64()
    }

    internal fun decryptString(blob: String?, key: SecretKey): String? {
        if (blob.isNullOrEmpty() || !blob.startsWith(BLOB_PREFIX)) return null
        val rest = blob.substring(BLOB_PREFIX.length)
        val sep = rest.indexOf(':')
        if (sep <= 0 || sep >= rest.length - 1) return null
        val iv = rest.substring(0, sep).decodeBase64()?.toByteArray() ?: return null
        val ciphertext = rest.substring(sep + 1).decodeBase64()?.toByteArray() ?: return null
        if (iv.size != 12 || ciphertext.size < 16) return null
        return try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
            String(cipher.doFinal(ciphertext), Charsets.UTF_8)
        } catch (_: Throwable) {
            null
        }
    }

    private fun getOrCreateKey(): SecretKey? = try {
        val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        (ks.getKey(KEY_ALIAS, null) as? SecretKey) ?: run {
            val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
            gen.init(
                KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .build(),
            )
            gen.generateKey()
        }
    } catch (t: Throwable) {
        runCatching { Log.w(TAG, "Android Keystore unavailable: ${t.javaClass.simpleName}") }
        null
    }

    private fun extractLegacySecrets(rawPluginJson: String?): Pair<JSONObject, Boolean> {
        val out = JSONObject()
        val raw = rawPluginJson?.trim().orEmpty()
        if (raw.isEmpty() || !raw.startsWith("{")) return out to false
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return out to false
        var found = false
        for (k in SECRET_KEYS) {
            if (obj.has(k) && !obj.isNull(k)) {
                out.put(k, obj.opt(k))
                found = true
            }
        }
        return out to found
    }

    private fun stripSecretsFromJson(rawPluginJson: String): String {
        val obj = runCatching { JSONObject(rawPluginJson) }.getOrNull() ?: return rawPluginJson
        var removed = false
        for (k in SECRET_KEYS) {
            if (obj.has(k)) {
                obj.remove(k)
                removed = true
            }
        }
        return if (removed) obj.toString() else rawPluginJson
    }

    /** Returns empty JSONObject if no vault exists yet; returns null on decrypt/parse failure so callers never wipe existing keys. */
    private fun readVaultUnlocked(context: Context, key: SecretKey): JSONObject? {
        val vaultPrefs = context.getSharedPreferences(VAULT_PREFS, Context.MODE_PRIVATE)
        val blob = vaultPrefs.getString(VAULT_KEY, null) ?: return JSONObject()
        val decrypted = decryptString(blob, key) ?: return null
        return runCatching { JSONObject(decrypted) }.getOrNull()
    }

    private fun writeVaultUnlocked(context: Context, key: SecretKey, secrets: JSONObject): Boolean {
        val encrypted = runCatching { encryptString(secrets.toString(), key) }.getOrNull() ?: return false
        return context.getSharedPreferences(VAULT_PREFS, Context.MODE_PRIVATE)
            .edit()
            .putString(VAULT_KEY, encrypted)
            .commit()
    }

    /**
     * Reads all decrypted secrets for `"dxbi"`, migrating any legacy plaintext entries out of
     * `plugin-settings` once encrypted vault persistence succeeds.
     */
    fun readSecrets(context: Context): JSONObject {
        val app = context.applicationContext ?: context
        synchronized(lock) {
            val pluginPrefs = app.getSharedPreferences(PLUGIN_PREFS, Context.MODE_PRIVATE)
            val raw = pluginPrefs.getString(DXBI_KEY, "{}") ?: "{}"
            val (legacy, hasLegacy) = extractLegacySecrets(raw)
            val key = getOrCreateKey() ?: return legacy
            val vault = readVaultUnlocked(app, key) ?: return legacy
            if (hasLegacy) {
                for (k in SECRET_KEYS) {
                    if (legacy.has(k) && !vault.has(k)) {
                        vault.put(k, legacy.opt(k))
                    }
                }
                if (writeVaultUnlocked(app, key, vault)) {
                    val stripped = stripSecretsFromJson(raw)
                    if (stripped != raw) {
                        pluginPrefs.edit()
                            .putString(DXBI_KEY, stripped)
                            .putLong(SECRETS_REV_KEY, System.nanoTime())
                            .apply()
                    }
                }
            }
            return vault
        }
    }

    /**
     * Saves or removes a single secret key in the encrypted vault. Fails closed (returns false and
     * never writes plaintext to `plugin-settings`) when Android Keystore is unavailable.
     */
    fun saveSecret(context: Context, keyName: String, value: Any?): Boolean {
        if (keyName !in SECRET_KEYS) return false
        val app = context.applicationContext ?: context
        synchronized(lock) {
            val key = getOrCreateKey() ?: return false
            val pluginPrefs = app.getSharedPreferences(PLUGIN_PREFS, Context.MODE_PRIVATE)
            val raw = pluginPrefs.getString(DXBI_KEY, "{}") ?: "{}"
            val (legacy, hasLegacy) = extractLegacySecrets(raw)
            val vault = readVaultUnlocked(app, key) ?: return false
            if (hasLegacy) {
                for (k in SECRET_KEYS) {
                    if (legacy.has(k) && !vault.has(k)) vault.put(k, legacy.opt(k))
                }
            }
            if (value == null || value === JSONObject.NULL || (value is String && value.isEmpty())) {
                vault.remove(keyName)
            } else {
                vault.put(keyName, value)
            }
            if (!writeVaultUnlocked(app, key, vault)) return false
            val stripped = stripSecretsFromJson(raw)
            pluginPrefs.edit().apply {
                if (stripped != raw) putString(DXBI_KEY, stripped)
                putLong(SECRETS_REV_KEY, System.nanoTime())
            }.apply()
            return true
        }
    }

    /** Returns `rawJson` with decrypted `"dxbi"` secrets merged in-memory for the plugin/settings reader. */
    fun mergeForReader(context: Context, plugin: String, rawJson: String): String {
        if (plugin != DXBI_KEY) return rawJson
        val secrets = readSecrets(context)
        if (secrets.length() == 0) return rawJson
        val merged = runCatching { JSONObject(rawJson) }.getOrDefault(JSONObject())
        val keys = secrets.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            merged.put(k, secrets.opt(k))
        }
        return merged.toString()
    }

    /** Opaque revision token for cache invalidation (never contains plaintext secrets). */
    fun vaultToken(context: Context): String {
        val app = context.applicationContext ?: context
        return runCatching {
            val rev = app.getSharedPreferences(PLUGIN_PREFS, Context.MODE_PRIVATE).getLong(SECRETS_REV_KEY, 0L)
            val blob = app.getSharedPreferences(VAULT_PREFS, Context.MODE_PRIVATE).getString(VAULT_KEY, null).orEmpty()
            "$rev:${blob.length}:${blob.hashCode()}"
        }.getOrDefault("")
    }
}
