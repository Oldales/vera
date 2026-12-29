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
