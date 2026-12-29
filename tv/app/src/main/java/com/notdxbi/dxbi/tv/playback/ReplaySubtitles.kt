package com.notdxbi.dxbi.tv.playback

/** A replay belongs to this player. Its deadline is a position in the video. */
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
        return positionMs >= current.returnAtMs && clear()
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
}
