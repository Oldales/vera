package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastLost
import com.notdxbi.dxbi.tv.playback.CastRun
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** `CastSessionSpec.lean`, "A connection that doesn't come back" */
class CastLostTest {
    private var limit: (() -> Unit)? = null
    private var gaveUp = 0
    private val lost = CastLost({ gaveUp++ }) { ms, what ->
        assertEquals(CastRun.RECONNECT_MS, ms)
        assertNull("one wait at a time", limit)
        limit = what
        val calledOff = { limit = null }
        calledOff
    }
    private fun says() = if (lost.waiting) "wait" else if (lost.givenUp) "choose anew" else "choose"
    private fun waitsOut() { val what = limit!!; what() }

    /** givenUpNeverWaits: nothing more is heard from Google at all */
    @Test
    fun aVideoWaitsForItOnlySoLong() {
        assertEquals("choose", says())
        lost.dropped()
        assertEquals("wait", says())
        lost.dropped()
        waitsOut()
        assertEquals("choose anew", says())
        lost.dropped()
        assertEquals("the same connection, still gone", "choose anew", says())
    }

    /** givenUpNeverWaits: getting it back failed, and it's never said to have ended */
    @Test
    fun aFailedResumeIsntWaitedFor() {
        lost.dropped()
        lost.giveUp()
        assertEquals("choose anew", says())
        assertNull(limit)
        lost.settled()
        lost.giveUp()
        assertEquals("one from before Vera was closed", "choose anew", says())
    }

    /** waitsOnlyAfterADrop */
    @Test
    fun aConnectionThatIsThereClearsItAll() {
        lost.dropped()
        lost.settled()
        assertEquals("choose", says())
        assertNull("nothing ends it later", limit)
        lost.dropped()
        assertEquals("and the next time it drops it's waited for again", "wait", says())
        waitsOut()
        lost.settled()
        assertEquals("choose", says())
    }

    /** A look that failed offers to ask again only while there's a connection to wait for: it's told when there isn't */
    @Test
    fun givingUpIsToldOnce() {
        lost.dropped()
        assertEquals(true, lost.down)
        assertEquals(0, gaveUp)
        waitsOut()
        assertEquals(1, gaveUp)
        assertEquals("the connection is still gone", true, lost.down)
        lost.settled()
        assertEquals(false, lost.down)
        assertEquals(1, gaveUp)
    }
}
