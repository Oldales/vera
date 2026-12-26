package com.notdxbi.dxbi.tv.phone.net

import android.content.Context
import com.notdxbi.dxbi.tv.diagnostics.VeraPluginSecrets
import org.json.JSONObject

private data class ReadCache(val raw: String?, val vaultToken: String, val cachedCtx: String?, val settings: PluginSettings)

@Volatile private var readCache: ReadCache? = null

/** The plugin's settings as saved on this phone, with the API keys from the vault */
fun veraPluginSettings(context: Context): PluginSettings {
    val app = context.applicationContext ?: context
    val raw = runCatching { app.getSharedPreferences("plugin-settings", Context.MODE_PRIVATE).getString("dxbi", null) }.getOrNull()
    val vaultToken = VeraPluginSecrets.vaultToken(app)
    val cachedCtx = runCatching { app.getSharedPreferences("phone-cache", Context.MODE_PRIVATE).getString("ctx", null) }.getOrNull()
    val hit = readCache
    if (hit != null && hit.raw == raw && hit.vaultToken == vaultToken && hit.cachedCtx == cachedCtx) return hit.settings
    val mergedRaw = VeraPluginSecrets.mergeForReader(app, "dxbi", raw ?: "{}")
    val account = runCatching {
        JSONObject(cachedCtx ?: "{}").optString("veraShareAccount")
    }.getOrDefault("")
    val parsed = VeraPluginSettings.fromJson(mergedRaw, account)
    val freshRaw = runCatching { app.getSharedPreferences("plugin-settings", Context.MODE_PRIVATE).getString("dxbi", null) }.getOrNull()
    val freshToken = VeraPluginSecrets.vaultToken(app)
    readCache = ReadCache(freshRaw, freshToken, cachedCtx, parsed)
    return parsed
}
