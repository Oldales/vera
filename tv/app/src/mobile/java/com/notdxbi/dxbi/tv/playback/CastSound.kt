package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.MimeTypes

/**
 * What a cast device makes of a stream's sound. The kinds are the picker's (`veraSoundOf`, `PickerSpec.lean`'s Sound):
 * [DTS] (TrueHD too) isn't in Google's list for cast devices, [DOLBY] plays only where the TV or its receiver decodes
 * it, [PLAIN] plays everywhere, and "" is a stream that doesn't say. The picture plays either way, so nothing fails.
 * [SURROUND] is AAC of more than two channels, which only the file itself tells: some TVs end the video over it before its
 * first picture. The phone changes all but the plain ones to stereo AAC on the way (CastRelay.kt), or says when it can't.
 */
object CastSound {
    const val DTS = "dts"
    const val DOLBY = "dolby"
    const val SURROUND = "surround"
    const val PLAIN = "plain"

    /** The sound the phone's player is playing, or one in a file, by its MIME type and (0 or less: not known) its [channels] */
    fun ofTrack(mime: String?, channels: Int): String = when {
        mime.isNullOrEmpty() -> ""
        mime.startsWith("audio/vnd.dts") || mime == MimeTypes.AUDIO_TRUEHD -> DTS
        mime.startsWith("audio/eac3") || mime == MimeTypes.AUDIO_AC3 || mime == MimeTypes.AUDIO_AC4 -> DOLBY
        mime == MimeTypes.AUDIO_AAC && channels > 2 -> SURROUND
        else -> PLAIN
    }

    /** Sound a TV may not play */
    fun risky(kind: String?): Boolean = kind == DTS || kind == DOLBY || kind == SURROUND

    /** What the phone says as a cast starts: [kind] is a sound the TV is left to play by itself */
    fun starting(kind: String): String = if (risky(kind)) "Starting on the TV. Its sound may not play there." else "Starting on the TV…"

    /** How a stream plays on the TV */
    const val THROUGH_PHONE = "Sound plays in stereo through your phone"
    const val DIRECT = "Plays directly on TV"

    /** What the stream list says under a stream while a TV is connected */
    fun note(kind: String): String? = if (risky(kind)) "Sound plays in stereo through your phone" else null
}
