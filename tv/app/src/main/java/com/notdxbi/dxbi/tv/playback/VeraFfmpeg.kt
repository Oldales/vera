package com.notdxbi.dxbi.tv.playback

import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.ffmpeg.FfmpegLibrary

/**
 * Puts Vera's own step (`src/main/cpp/veraffmpeg.c`) in the place of the one in Media3's FFmpeg decoder that closed the app when the sound
 * changed on the way. For everything that makes such a decoder: ask [ready] before the first one.
 */
@OptIn(UnstableApi::class)
internal object VeraFfmpeg {
    /** What `ffmpeg/`'s headers are of: with another FFmpeg the step would read the wrong places */
    const val VERSION = "Lavc60.3.100"

    val ready: Boolean by lazy {
        try {
            val there = if (FfmpegLibrary.isAvailable()) FfmpegLibrary.getVersion() else null
            if (there == VERSION) {
                System.loadLibrary("veraffmpeg")
                install(Class.forName("androidx.media3.decoder.ffmpeg.FfmpegAudioDecoder"))
            } else {
                false
            }.also { Log.i("VeraFfmpeg", "FFmpeg $there, Vera's step: $it") }
        } catch (e: LinkageError) {
            Log.w("VeraFfmpeg", "Vera's step couldn't be put in", e)
            false
        }
    }

    private external fun install(decoder: Class<*>): Boolean
}
