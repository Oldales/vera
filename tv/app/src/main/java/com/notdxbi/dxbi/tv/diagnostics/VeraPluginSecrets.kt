package com.notdxbi.dxbi.tv.diagnostics

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Log
import okio.ByteString.Companion.decodeBase64
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.BadPaddingException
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
 *
 * A vault this phone can no longer decrypt (its Keystore key was replaced) is lost for good: the next key the viewer
 * saves starts a new one ([startsNewVault]). One that only couldn't be opened just now is never replaced.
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
    private const val BORROWED_KEY = "veraBorrowedKey"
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

    /** The vault as it was found: [Open] (empty when there's none yet), [Lost] for good, or [Unavailable] right now */
    internal sealed class Vault {
        class Open(val secrets: JSONObject) : Vault()
        data object Lost : Vault()
        data object Unavailable : Vault()
    }

    internal fun openVault(blob: String?, key: SecretKey): Vault {
        if (blob == null) return Vault.Open(JSONObject())
        val text = try {
            decryptOrThrow(blob, key)
        } catch (_: BadPaddingException) {
            null // (GCM's own check failed: written with another key, or damaged)
        } catch (_: Throwable) {
            return Vault.Unavailable
        } ?: return Vault.Lost
        return runCatching { JSONObject(text) }.getOrNull()?.let { Vault.Open(it) } ?: Vault.Lost
    }

    /**
     * Whether saving [keyName] may put a new vault in a lost one's place: a key the viewer has, or any removal.
     * Not the borrowed key, which the page saves by itself.
     */
    internal fun startsNewVault(keyName: String, removing: Boolean): Boolean = removing || keyName != BORROWED_KEY

    /** The vault's keys to write to when saving [keyName]; null when it can't be saved */
    internal fun vaultForSave(vault: Vault, keyName: String, removing: Boolean): JSONObject? = when (vault) {
        is Vault.Open -> vault.secrets
        Vault.Lost -> if (startsNewVault(keyName, removing)) JSONObject() else null
        Vault.Unavailable -> null
    }

    /** Whether the viewer hears that [keyName] wasn't saved: one they have, not a removal or the borrowed one */
    internal fun tellsUnsaved(keyName: String, removing: Boolean): Boolean = !removing && keyName != BORROWED_KEY

    internal fun isRemoval(value: Any?): Boolean =
        value == null || value === JSONObject.NULL || (value is String && value.isEmpty())

    internal fun decryptString(blob: String?, key: SecretKey): String? = try {
        decryptOrThrow(blob, key)
    } catch (_: Throwable) {
        null
    }

    /** Null when [blob] isn't one of ours */
    private fun decryptOrThrow(blob: String?, key: SecretKey): String? {
        if (blob.isNullOrEmpty() || !blob.startsWith(BLOB_PREFIX)) return null
        val rest = blob.substring(BLOB_PREFIX.length)
        val sep = rest.indexOf(':')
        if (sep <= 0 || sep >= rest.length - 1) return null
        val iv = rest.substring(0, sep).decodeBase64()?.toByteArray() ?: return null
        val ciphertext = rest.substring(sep + 1).decodeBase64()?.toByteArray() ?: return null
        if (iv.size != 12 || ciphertext.size < 16) return null
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
        return String(cipher.doFinal(ciphertext), Charsets.UTF_8)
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

    private fun readVaultUnlocked(context: Context, key: SecretKey): Vault =
        openVault(context.getSharedPreferences(VAULT_PREFS, Context.MODE_PRIVATE).getString(VAULT_KEY, null), key)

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
            val vault = (readVaultUnlocked(app, key) as? Vault.Open)?.secrets ?: return legacy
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
     * never writes plaintext to `plugin-settings`) when Android Keystore is unavailable: Bridge tells the viewer.
     */
    fun saveSecret(context: Context, keyName: String, value: Any?): Boolean {
        if (keyName !in SECRET_KEYS) return false
        val app = context.applicationContext ?: context
        synchronized(lock) {
            val key = getOrCreateKey() ?: return false
            val pluginPrefs = app.getSharedPreferences(PLUGIN_PREFS, Context.MODE_PRIVATE)
            val raw = pluginPrefs.getString(DXBI_KEY, "{}") ?: "{}"
            val (legacy, hasLegacy) = extractLegacySecrets(raw)
            val removing = isRemoval(value)
            val vault = vaultForSave(readVaultUnlocked(app, key), keyName, removing) ?: return false
            if (hasLegacy) {
                for (k in SECRET_KEYS) {
                    if (legacy.has(k) && !vault.has(k)) vault.put(k, legacy.opt(k))
                }
            }
            if (removing) {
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
