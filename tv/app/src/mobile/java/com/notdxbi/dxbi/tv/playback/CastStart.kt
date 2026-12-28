package com.notdxbi.dxbi.tv.playback

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Where starting Google Cast is (`CastStartSpec.lean`). A page asks for it once drawn and shows the cast button when it
 * is [ready], the only state Compose follows here: a page isn't drawn again for a start on its way. One start at a time,
 * and a failed one is asked again by the next page.
 */
class CastStart {
    private enum class State { IDLE, STARTING, READY, MISSING }
    private var state = State.IDLE

    var ready by mutableStateOf(false)
        private set

    /** A page could cast: true when a start is to be sent now */
    fun wanted(): Boolean {
        if (state == State.STARTING || state == State.READY) return false
        state = State.STARTING
        return true
    }

    /** Cast is there: the start's answer, or Play or the player got it first */
    fun found() {
        state = State.READY
        ready = true
        while (waiting.isNotEmpty()) waiting.removeAt(0)()
    }

    private val waiting = ArrayList<() -> Unit>()

    /** Runs [what] once Cast is there: now, or when it's [found]. This doesn't start it. The answer calls it off. */
    fun whenReady(what: () -> Unit): () -> Unit {
        if (state == State.READY) what() else waiting += what
        return { waiting -= what }
    }

    fun failed() { if (state != State.READY) state = State.MISSING }
}

/**
 * Sends Cast's start with a player's first picture, as part of it is on the main thread and would hold that up, or after
 * [LATE_MS] without one (only sound, a slow link). Once, and not any more after [close]. [later] and [forget]: a Handler's.
 */
internal class CastWithPicture(later: (Runnable, Long) -> Unit, private val forget: (Runnable) -> Unit, private val start: () -> Unit) {
    private var holds = true
    private val late = Runnable(::picture)

    init {
        later(late, LATE_MS)
    }

    fun picture() {
        if (!holds) return
        close()
        start()
    }

    fun close() {
        holds = false
        forget(late)
    }

    companion object {
        const val LATE_MS = 2_000L
    }
}
