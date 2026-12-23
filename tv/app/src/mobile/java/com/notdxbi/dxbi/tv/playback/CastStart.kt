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
    }

    fun failed() { if (state != State.READY) state = State.MISSING }
}
