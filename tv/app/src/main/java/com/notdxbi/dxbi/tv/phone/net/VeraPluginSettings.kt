package com.notdxbi.dxbi.tv.phone.net

import android.content.Context
import org.json.JSONObject

/**
 * Subset of dx.bi/Vera plugin settings consumed by native mobile networking & metadata layers.
 * Defaults mirror `DEFAULTS` in `dxbi.plugin.js`.
 */
data class PluginSettings(
    val tmdbKey: String = "",
    val tvdbKey: String = "",
    val mdblistKey: String = "",
    val reviews: Boolean = true,
    val skipButtons: Boolean = true,
    val autoSkip: String = "off",
    val veraOpenRouterKey: String = "",
    val veraAiRerank: Boolean = true,
    val veraAiPosterCheck: Boolean = true,
    val veraVectorMoreLike: Boolean = true,
    /** Seconds between the phone billboard's titles (Settings → Home → Billboard rotation); 0: "Don't rotate" */
    val billboardSeconds: Int = 9,
    val sharedBy: Map<String, String> = emptyMap(),
)

object VeraPluginSettings {

    fun fromJson(raw: String?, account: String = ""): PluginSettings {
        val text = raw?.trim().orEmpty()
        if (text.isEmpty() || !text.startsWith("{")) return PluginSettings()
        val obj = runCatching { JSONObject(text) }.getOrNull() ?: return PluginSettings()
        val borrowed = runCatching { JSONObject(optTrimmedString(obj, "veraBorrowedKey", "{}")) }.getOrNull()
            ?.takeIf { account.isNotEmpty() && it.optString("account") == account }
        val sharedBy = mutableMapOf<String, String>()
        fun effectiveKey(key: String): String {
            val own = optTrimmedString(obj, key, "")
            if (own.isNotEmpty()) return own
            val entry = borrowed?.optJSONObject(key) ?: return ""
            val value = optTrimmedString(entry, "v", "")
            if (value.isNotEmpty()) sharedBy[key] = optTrimmedString(entry, "from", "").ifEmpty { "Someone" }
            return value
        }
        return PluginSettings(
            tmdbKey = effectiveKey("tmdbKey"),
            tvdbKey = effectiveKey("tvdbKey"),
            mdblistKey = effectiveKey("mdblistKey"),
            reviews = optStrictBoolean(obj, "reviews", true),
            skipButtons = optStrictBoolean(obj, "skipButtons", true),
            autoSkip = optTrimmedString(obj, "autoSkip", "off").ifEmpty { "off" },
            veraOpenRouterKey = optTrimmedString(obj, "veraOpenRouterKey", ""),
            veraAiRerank = optStrictBoolean(obj, "veraAiRerank", true),
            veraAiPosterCheck = optStrictBoolean(obj, "veraAiPosterCheck", true),
            veraVectorMoreLike = optStrictBoolean(obj, "veraVectorMoreLike", true),
            billboardSeconds = obj.opt("billboardInterval")?.toString()?.trim()?.toIntOrNull()?.takeIf { it >= 0 } ?: 9,
            sharedBy = sharedBy.toMap(),
        )
    }

    /**
     * JS-identical 32-bit unsigned base-36 fingerprint of a trimmed secret:
     * `let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; h.toString(36)`
     */
    fun fingerprint(secret: String): String {
        val s = secret.trim()
        if (s.isEmpty()) return ""
        var h = 0u
        for (ch in s) {
            h = h * 31u + ch.code.toUInt()
        }
        return h.toString(36)
    }

    private data class ReadCache(val raw: String?, val vaultToken: String, val cachedCtx: String?, val settings: PluginSettings)
    @Volatile private var readCache: ReadCache? = null

    fun read(context: Context): PluginSettings {
        val app = context.applicationContext ?: context
        val raw = runCatching { app.getSharedPreferences("plugin-settings", Context.MODE_PRIVATE).getString("dxbi", null) }.getOrNull()
        val vaultToken = com.notdxbi.dxbi.tv.diagnostics.VeraPluginSecrets.vaultToken(app)
        val cachedCtx = runCatching { app.getSharedPreferences("phone-cache", Context.MODE_PRIVATE).getString("ctx", null) }.getOrNull()
        val hit = readCache
        if (hit != null && hit.raw == raw && hit.vaultToken == vaultToken && hit.cachedCtx == cachedCtx) return hit.settings
        val mergedRaw = com.notdxbi.dxbi.tv.diagnostics.VeraPluginSecrets.mergeForReader(app, "dxbi", raw ?: "{}")
        val account = runCatching {
            JSONObject(cachedCtx ?: "{}").optString("veraShareAccount")
        }.getOrDefault("")
        val parsed = fromJson(mergedRaw, account)
        val freshRaw = runCatching { app.getSharedPreferences("plugin-settings", Context.MODE_PRIVATE).getString("dxbi", null) }.getOrNull()
        val freshToken = com.notdxbi.dxbi.tv.diagnostics.VeraPluginSecrets.vaultToken(app)
        readCache = ReadCache(freshRaw, freshToken, cachedCtx, parsed)
        return parsed
    }

    private fun optTrimmedString(obj: JSONObject, key: String, default: String): String {
        if (!obj.has(key) || obj.isNull(key)) return default
        return (obj.opt(key) as? String)?.trim() ?: default
    }

    private fun optStrictBoolean(obj: JSONObject, key: String, default: Boolean): Boolean {
        if (!obj.has(key) || obj.isNull(key)) return default
        return obj.opt(key) as? Boolean ?: default
    }
}
