package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.ReplaySubtitles
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReplaySubtitlesTest {
    @Test
    fun onlyARealEnabledLocalJumpWithAnOffTrackCanStart() {
        val replay = ReplaySubtitles()
        assertNull(replay.onJumpBack(0, 0, true, false, false, true))
        assertNull(replay.onJumpBack(4, 2, false, false, false, true))
        assertNull(replay.onJumpBack(4, 2, true, true, false, true))
        assertNull(replay.onJumpBack(4, 2, true, false, true, true))
        assertNull(replay.onJumpBack(4, 2, true, false, false, false))
        assertFalse(replay.active)
    }

    @Test
    fun repeatedJumpAndPauseKeepTheFurthestReturnUntilAForwardSeek() {
        val replay = ReplaySubtitles()
        val first = checkNotNull(replay.onJumpBack(60, 50, true, false, false, true))
        assertNull(replay.onJumpBack(50, 40, true, false, true, false))
        repeat(10) { assertFalse(replay.onPosition(40)) }
        assertTrue(replay.accepts(first, 59))
        assertTrue(replay.onPosition(61))
        assertFalse(replay.accepts(first, 59))
        assertFalse(replay.onPosition(62))
    }

    /** Held back with the remote, or the seek bar: another scene, where they show for two minutes and not the whole way */
    @Test
    fun farBackTheyEndTwoMinutesOn() {
        val replay = ReplaySubtitles()
        val ticket = checkNotNull(replay.onJumpBack(3_600_000, 3_590_000, true, false, false, true))
        assertFalse(replay.onPosition(3_590_000))
        assertTrue(replay.accepts(ticket, 3_599_999))
        assertFalse(replay.onPosition(5_000))
        assertTrue(replay.accepts(ticket, 124_999))
        assertFalse(replay.accepts(ticket, 125_000))
        assertFalse(replay.onPosition(124_999))
        assertTrue(replay.onPosition(125_000))
    }

    @Test
    fun aLateFileBelongsToOneWindow() {
        val replay = ReplaySubtitles()
        val first = checkNotNull(replay.onJumpBack(60, 50, true, false, false, true))
        assertFalse(replay.accepts(first, 60))
        assertTrue(replay.clear())
        val second = checkNotNull(replay.onJumpBack(60, 50, true, false, false, true))
        assertFalse(replay.accepts(first, 51))
        assertTrue(replay.accepts(second, 51))
    }
}
