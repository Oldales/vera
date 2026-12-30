package com.notdxbi.dxbi.tv.playback

/**
 * Vera: subtitles for a moment after a jump back ("What did they say?", `ReplaySubtitlesSpec.lean`). When they go again is a
 * place in the video, not a time: a pause keeps them.
 */
internal class ReplaySubtitles {
    private data class Window(val returnAtMs: Long, val ticket: Long)

    @Volatile private var window: Window? = null
    private var serial = 0L
    val active: Boolean get() = window != null

    /** Returns a ticket only when starting a new replay. Further jumps extend the current one. */
    fun onJumpBack(
        fromMs: Long,
        toMs: Long,
        enabled: Boolean,
        casting: Boolean,
        subtitlesOn: Boolean,
        hasTrack: Boolean,
    ): Long? {
        if (!enabled || casting || toMs >= fromMs) return null
        val current = window
        if (current != null) {
            window = current.copy(returnAtMs = maxOf(current.returnAtMs, fromMs))
            return null
        }
        if (subtitlesOn || !hasTrack) return null
        val ticket = ++serial
        window = Window(fromMs, ticket)
        return ticket
    }

    fun onPosition(positionMs: Long): Boolean {
        val current = window ?: return false
        if (positionMs >= current.returnAtMs) return clear()
        // (far back, with the seek bar or a held remote, is another scene and not a line that was missed)
        if (current.returnAtMs - positionMs > MOST_MS) window = current.copy(returnAtMs = positionMs + MOST_MS)
        return false
    }

    fun accepts(ticket: Long, positionMs: Long): Boolean {
        val current = window ?: return false
        return current.ticket == ticket && positionMs < current.returnAtMs
    }

    fun clear(): Boolean {
        if (window == null) return false
        window = null
        return true
    }

    companion object {
        /** They never stay on for more of the video than this, however far back the viewer went */
        const val MOST_MS = 120_000L
    }
}
