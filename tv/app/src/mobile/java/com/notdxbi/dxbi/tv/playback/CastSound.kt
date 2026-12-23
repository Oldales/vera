package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.MimeTypes

/**
 * What a cast device makes of a stream's sound. The kinds are the picker's (`veraSoundOf`, `PickerSpec.lean`'s Sound):
 * [DTS] (TrueHD too) isn't in Google's list for cast devices, [DOLBY] plays only where the TV or its receiver decodes
 * it, [PLAIN] plays everywhere, and "" is a stream that doesn't say. The picture plays either way, so nothing fails:
 * the viewer has to be told.
 */
object CastSound {
    const val DTS = "dts"
    const val DOLBY = "dolby"
    const val PLAIN = "plain"

    /** The sound the phone's player is playing, by its MIME type */
    fun ofMime(mime: String?): String = when {
        mime.isNullOrEmpty() -> ""
        mime.startsWith("audio/vnd.dts") || mime == MimeTypes.AUDIO_TRUEHD -> DTS
        mime.startsWith("audio/eac3") || mime == MimeTypes.AUDIO_AC3 || mime == MimeTypes.AUDIO_AC4 -> DOLBY
        else -> PLAIN
    }

    /** What the phone says as a cast starts */
    fun starting(kind: String): String =
        if (kind == DTS || kind == DOLBY) "Starting on the TV. No sound? Pick a source with AAC." else "Starting on the TV…"

    /** What the stream list says under a stream while a TV is connected */
    fun note(kind: String): String? = when (kind) {
        DTS -> "DTS or TrueHD sound: probably silent on the TV"
        DOLBY -> "Dolby sound: silent on some TVs"
        else -> null
    }
}
