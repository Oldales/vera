package com.notdxbi.dxbi.tv.playback

import android.content.Context

/**
 * Vera: what the phone player remembers, per profile. For each series or film: subtitles on or off
 * (and their language), the audio language (and whether it comes from another copy) and the speed.
 * Everywhere: the audio language picked last, the subtitle size, Auto-sync, the sound mode and the picture's fit and zoom. Subtitle
 * timing and the stream aren't kept: they belong to one file (a borrowed sound's is, with the file it's for). The series page's episode filter and
 * order are kept here too, per series. Kept on this phone.
 */
class VeraPlayerPrefs(context: Context, viewer: String, title: String) {
    private val prefs = context.getSharedPreferences("vera-player", Context.MODE_PRIVATE)
    private val everywhere = "v:${viewer.ifEmpty { "-" }}|"
    private val forTitle = everywhere + "t:${title.ifEmpty { "-" }}|"

    private fun get(key: String): String? = prefs.getString(key, null)
    private fun put(key: String, value: String?) = prefs.edit().apply { if (value == null) remove(key) else putString(key, value) }.apply()

    /** "off", or "on" with a language ("on:eng"; "on:" when the language isn't known) */
    var subtitles: String?
        get() = get(forTitle + "subs")
        set(v) = put(forTitle + "subs", v)
    var audioLanguage: String?
        get() = get(forTitle + "audio")
        set(v) = put(forTitle + "audio", v)
    /** The one they picked last, whatever they watched: only for what's got ready early ([BorrowMixRules.which]). It never chooses what plays. */
    var lastAudio: String?
        get() = get(everywhere + "lastAudio")
        set(v) = put(everywhere + "lastAudio", v)
    /** The language whose sound comes from another copy (BorrowedAudio.kt): its name, code and region */
    var borrowed: String?
        get() = get(forTitle + "borrowed")
        set(v) = put(forTitle + "borrowed", v)
    /** Since when it has been playing (the clock, in milliseconds). Still there the next time: this player never closed the usual way. */
    var borrowedSince: Long?
        get() = get(forTitle + "borrowedSince")?.toLongOrNull()
        set(v) = put(forTitle + "borrowedSince", v?.toString())
    /** How much later or earlier a borrowed language is in this film or episode, and for which files (BorrowTiming.kt) */
    fun borrowLater(video: String, language: String): String? = get("${everywhere}e:$video|later:$language")
    fun borrowLater(video: String, language: String, value: String?) = put("${everywhere}e:$video|later:$language", value)
    /** Whether a copy's sound goes with this film or episode, and how (BorrowFit.kt), for those two files */
    fun borrowFit(video: String, files: String): String? = get("${everywhere}e:$video|fit:$files")
    fun borrowFit(video: String, files: String, value: String?) = put("${everywhere}e:$video|fit:$files", value)
    var speed: Float?
        get() = get(forTitle + "speed")?.toFloatOrNull()
        set(v) = put(forTitle + "speed", v?.takeIf { it != 1f }?.toString())

    /** The series page's episode filter ("Not watched", "Started", "Downloaded"; null for all) and order */
    var episodeFilter: String?
        get() = get(forTitle + "epFilter")
        set(v) = put(forTitle + "epFilter", v)
    var episodeReverse: Boolean
        get() = get(forTitle + "epReverse") == "1"
        set(v) = put(forTitle + "epReverse", if (v) "1" else null)

    var subtitleSize: Float?
        get() = get(everywhere + "subSize")?.toFloatOrNull()
        set(v) = put(everywhere + "subSize", v?.toString())
    /** Subtitles sync themselves (SubtitleSync.kt), unless turned off */
    var autoSync: Boolean
        get() = get(everywhere + "autoSync") != "0"
        set(v) = put(everywhere + "autoSync", if (v) null else "0")
    var sound: String?
        get() = get(everywhere + "sound")
        set(v) = put(everywhere + "sound", v)
    var fit: Int?
        get() = get(everywhere + "fit")?.toIntOrNull()
        set(v) = put(everywhere + "fit", v?.toString())
    var zoom: String?
        get() = get(everywhere + "zoom")
        set(v) = put(everywhere + "zoom", v)

    companion object {
        /** Clears only per-viewer ("v:") player preferences on sign-out or account switch, preserving device-local VeraGestures settings (REV 88). */
        fun clearAll(context: Context) {
            val p = context.applicationContext.getSharedPreferences("vera-player", Context.MODE_PRIVATE)
            val ed = p.edit()
            for (k in p.all.keys) {
                if (k.startsWith("v:")) ed.remove(k)
            }
            ed.apply()
        }
    }
}
