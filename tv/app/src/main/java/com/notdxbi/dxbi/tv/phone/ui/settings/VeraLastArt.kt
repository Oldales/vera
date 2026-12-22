package com.notdxbi.dxbi.tv.phone.ui.settings

import org.json.JSONObject

/**
 * What each profile last watched on this phone (the title's backdrop, else its poster), kept on this phone only:
 * the player notes it as it starts (PhonePlayer.started, patched by vera/mobile.mjs), for the profile in use.
 * Viewing on another device, or by another profile, never changes a profile's own.
 */
object VeraLastArt {
    private fun prefs(context: android.content.Context) =
        context.applicationContext.getSharedPreferences("vera-last-art", android.content.Context.MODE_PRIVATE)

    fun of(context: android.content.Context, viewer: String?): String? =
        viewer?.let { prefs(context).getString(it, null) }?.takeIf { it.startsWith("http") }

    /** The player started [stream] for the profile in use */
    fun played(context: android.content.Context, stream: JSONObject) {
        val viewer = stream.optString("viewer").takeIf { it.isNotEmpty() } ?: VeraMe.me.value?.id ?: return
        val art = listOf("background", "poster").map { stream.optString(it) }.firstOrNull { it.startsWith("http") } ?: return
        prefs(context).edit().putString(viewer, art).apply()
    }

    /** Clears per-viewer last-watched artwork on sign-out or account switch (REV 88). */
    fun clearAll(context: android.content.Context) {
        prefs(context).edit().clear().apply()
    }
}
