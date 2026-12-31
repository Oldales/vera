package com.notdxbi.dxbi.tv.playback

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * How much later the viewer wants a borrowed sound (below 0: earlier), as subtitles' − and + do. It's kept for this viewer,
 * video and language together with the two files it was set for: another copy is off by another amount, so there it begins at 0
 * again (`BorrowSyncSpec.lean`, sections 1 and 3). Main thread.
 */
class BorrowTiming(private val prefs: VeraPlayerPrefs, private val video: String, private val allowed: () -> Boolean) {
    /** What the menu shows */
    var laterMs by mutableStateOf(0L)
        private set
    private var track: BorrowTrack? = null
    private var language: BorrowLanguage? = null

    /** What a sound from [files] begins with */
    fun begin(language: BorrowLanguage, files: String): Long = start(prefs.borrowLater(video, key(language)), files)

    /** [new] plays now. One that takes over from the same file goes on as it was. */
    fun plays(new: BorrowTrack, language: BorrowLanguage) {
        track?.takeIf { it !== new && it.files.isNotEmpty() && it.files == new.files && this.language == language }?.let { new.move(it.viewerUs) }
        track = new
        this.language = language
        laterMs = new.viewerUs / 1000
    }

    /** Mixed in it can be moved as far as a copy is looked for. The player's own line of sound only has what's loaded. */
    var far: () -> Boolean = { false }

    fun shift(byMs: Long) = set(press(allowed(), laterMs, byMs, if (far()) MOST_MS else NEAR_MS))

    fun reset() = shift(-laterMs)

    private fun set(toMs: Long) {
        val track = track ?: return
        val language = language ?: return
        if (toMs == laterMs) return
        laterMs = toMs
        track.move(toMs * 1000)
        prefs.borrowLater(video, key(language), if (toMs == 0L || track.files.isEmpty()) null else "$toMs|${track.files}")
    }

    fun over() {
        track = null
        language = null
        laterMs = 0
    }

    companion object {
        /** Lips show it from about 45 ms on; subtitles' quarter of a second is too coarse */
        const val STEP_MS = 50L
        const val MOST_MS = 30_000L
        const val NEAR_MS = 5_000L

        fun press(allowed: Boolean, nowMs: Long, byMs: Long, mostMs: Long = MOST_MS): Long =
            if (allowed) (nowMs + byMs).coerceIn(-maxOf(mostMs, kotlin.math.abs(nowMs)), maxOf(mostMs, kotlin.math.abs(nowMs))) else nowMs

        /** [saved]: "later|files" */
        fun start(saved: String?, files: String): Long {
            val (later, of) = saved?.split('|', limit = 2)?.takeIf { it.size == 2 } ?: return 0
            return if (files.isNotEmpty() && of == files) (later.toLongOrNull() ?: 0).coerceIn(-MOST_MS, MOST_MS) else 0
        }

        /** Which two files: the copy by its length in bytes and which of its tracks, the video by how long it is */
        fun files(size: Long, sound: Int, videoMs: Long): String = if (size > 0 && videoMs > 0) "$size.$sound.$videoMs" else ""

        private fun key(language: BorrowLanguage) = language.code + language.region.let { if (it.isEmpty()) "" else "-$it" }

        /** For TalkBack */
        fun said(laterMs: Long): String = if (laterMs == 0L) "As the file has it" else
            "%.2f seconds %s".format(kotlin.math.abs(laterMs) / 1000f, if (laterMs > 0) "later" else "earlier")
    }
}
