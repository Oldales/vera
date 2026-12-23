package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.MimeTypes

/**
 * What a cast device makes of a stream's sound. The kinds are the picker's (`veraSoundOf`, `PickerSpec.lean`'s Sound):
 * [DTS] (TrueHD too) isn't in Google's list for cast devices, [DOLBY] plays only where the TV or its receiver decodes
 * it, [PLAIN] plays everywhere, and "" is a stream that doesn't say. The picture plays either way, so nothing fails: the
 * phone changes the first two to AAC on the way (CastRelay.kt), or says when it can't.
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

    /** Sound a TV may stay silent for */
    fun risky(kind: String?): Boolean = kind == DTS || kind == DOLBY

    /** What the phone says as a cast starts: [kind] is a sound the TV is left to play by itself */
    fun starting(kind: String): String = if (risky(kind)) "Starting on the TV. Its sound may not play there." else "Starting on the TV…"

    /** What the stream list says under a stream while a TV is connected */
    fun note(kind: String): String? = if (risky(kind)) "Your phone changes this sound to one the TV can play" else null
}
