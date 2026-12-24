package com.notdxbi.dxbi.tv.playback

/**
 * A connection to the TV that dropped (`CastSessionSpec.lean`, "A connection that doesn't come back"). A video asked for then
 * waits for it, but only while there's hope: Google can say that getting it back failed, or say nothing more at all. Main
 * thread only.
 */
class CastLost(
    /** Nobody waits for it any more */
    private val gaveUp: () -> Unit = {},
    /** Does something in so many ms; the answer calls it off */
    private val later: (Long, () -> Unit) -> () -> Unit,
) {
    private enum class Is { NO, WAITING, GIVEN_UP }
    private var now = Is.NO
    private var limit: (() -> Unit)? = null

    /** There is a connection, and it can't be used */
    val down get() = now != Is.NO
    /** It dropped a moment ago, and mostly comes back */
    val waiting get() = now == Is.WAITING
    /** It won't come back by itself: the viewer chooses a TV again */
    val givenUp get() = now == Is.GIVEN_UP

    fun dropped() {
        if (now != Is.NO) return
        now = Is.WAITING
        limit = later(CastRun.RECONNECT_MS) { giveUp() }
    }

    /** Getting it back failed, Google says */
    fun giveUp() {
        set(Is.GIVEN_UP)
        gaveUp()
    }

    /** There's a connection again, or a new one on its way, or Google says that it's over */
    fun settled() = set(Is.NO)

    private fun set(to: Is) {
        limit?.invoke()
        limit = null
        now = to
    }
}
