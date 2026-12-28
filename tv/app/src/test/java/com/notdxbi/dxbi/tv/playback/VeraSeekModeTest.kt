package com.notdxbi.dxbi.tv.playback

import android.view.MotionEvent
import androidx.media3.exoplayer.SeekParameters
import com.notdxbi.dxbi.tv.SeekDrag
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same rules as `SeekSpec.lean`, with Media3's own choice of a keyframe */
class VeraSeekModeTest {
    private val hour = 3_600_000L

    /** Where Media3 goes from [from] to [to] in a video with a keyframe every [gap] ms */
    private fun lands(from: Long, to: Long, gap: Long, most: Long = VeraSeekMode.ANYWHERE): Long {
        val before = to / gap * gap
        val after = if (before == to) to else before + gap
        return VeraSeekMode.parameters(VeraSeekMode.slackMs(from, to, hour, most))
            .resolveSeekPositionUs(to * 1000, before * 1000, after * 1000) / 1000
    }

    @Test
    fun tenSecondsLandOnTheNearestKeyframe() {
        for (from in 60_000L..90_000L step 700) for (gap in listOf(1_000L, 4_000L, 10_000L)) {
            for (to in listOf(from + 10_000, from - 10_000)) {
                val at = lands(from, to, gap)
                assertEquals("$from to $to, one every $gap", 0L, at % gap)
                assertTrue(Math.abs(at - to) <= gap / 2)
            }
        }
    }

    /** The nearest keyframe alone would go back from 25 s to 24 s, and stay there press after press */
    @Test
    fun forwardNeverGoesBackHoweverFarKeyframesAreApart() {
        assertEquals(24_000L, SeekParameters.CLOSEST_SYNC.resolveSeekPositionUs(35_000_000, 24_000_000, 48_000_000) / 1000)
        for (from in 60_000L..200_000L step 900) for (gap in listOf(12_000L, 24_000L, 61_000L)) {
            assertTrue("forward from $from", lands(from, from + 10_000, gap) in from + 5_000..from + 15_000)
            assertTrue("back from $from", lands(from, from - 10_000, gap) in from - 15_000..from - 5_000)
            assertTrue("a short slide", lands(from, from + 3_000, gap) > from)
        }
    }

    @Test
    fun aLongJumpTakesTheNearestKeyframeAndTheEndIsTheEnd() {
        assertEquals(SeekParameters.CLOSEST_SYNC, VeraSeekMode.parameters(VeraSeekMode.slackMs(0, 1_800_000, hour)))
        assertEquals(SeekParameters.CLOSEST_SYNC, VeraSeekMode.parameters(VeraSeekMode.slackMs(1_800_000, 60_000, 0)))
        assertEquals(SeekParameters.EXACT, VeraSeekMode.parameters(VeraSeekMode.slackMs(0, hour, hour)))
        assertEquals(SeekParameters.EXACT, VeraSeekMode.parameters(VeraSeekMode.slackMs(hour - 4_000, hour, hour)))
    }

    @Test
    fun skipIntroStaysNearItsEndAndItsButtonDoesNotComeBack() {
        val end = 95_000L
        for (from in 5_000L..94_000L step 1_100) for (gap in listOf(2_000L, 10_000L, 24_000L, 61_000L)) {
            val at = lands(from, end, gap, VeraSeekMode.PART_MS)
            assertTrue("$from, one every $gap: $at", at in end - 5_000..end + 5_000)
            assertTrue(VeraSeekMode.partOver(at, end, skipped = true))
        }
        assertFalse("not skipped yet", VeraSeekMode.partOver(end - 4_000, end, skipped = false))
        assertTrue(VeraSeekMode.partOver(end - 1_000, end, skipped = false))
        assertFalse("back at its start", VeraSeekMode.partOver(5_000, end, skipped = true))
    }

    @Test
    fun theViewersJumpsAreNearAndEveryOtherOneIsExact() {
        var now = SeekParameters.EXACT
        val seeks = ArrayList<Pair<Long, SeekParameters>>()
        fun seekTo(ms: Long) { seeks += ms to now }
        fun jump(from: Long, to: Long, most: Long = VeraSeekMode.ANYWHERE) = VeraSeekMode.jump(from, to, hour, most, { now = it }, ::seekTo)
        jump(100_000, 1_800_000)
        // (a watch party's, or the one that brings a subtitle back, right after)
        seekTo(1_805_000)
        jump(1_805_000, 1_795_000)
        seekTo(1_795_000)
        jump(5_000, 95_000, VeraSeekMode.PART_MS)
        jump(hour - 3_000, hour)
        val near = SeekParameters(5_000_000, 5_000_000)
        assertEquals(
            listOf(
                1_800_000L to SeekParameters.CLOSEST_SYNC, 1_805_000L to SeekParameters.EXACT, 1_795_000L to near, 1_795_000L to SeekParameters.EXACT,
                95_000L to near, hour to SeekParameters.EXACT,
            ),
            seeks,
        )
        assertEquals(SeekParameters.EXACT, now)
    }

    @Test
    fun tenSecondsStayInsideTheVideo() {
        assertEquals(110_000L, VeraSeekMode.stepTo(100_000, 10_000, hour))
        assertEquals(0L, VeraSeekMode.stepTo(4_000, -10_000, hour))
        assertEquals(hour, VeraSeekMode.stepTo(hour - 3_000, 10_000, hour))
        // (a stream that doesn't say how long it is)
        assertEquals(hour + 10_000, VeraSeekMode.stepTo(hour, 10_000, 0))
    }

    @Test
    fun aFingerOnTheBarJumpsOnceWhenItLifts() {
        val drag = SeekDrag()
        assertNull(drag.touch(MotionEvent.ACTION_DOWN, 0.2f))
        assertEquals(0.2f, drag.at)
        for (i in 21..60) assertNull(drag.touch(MotionEvent.ACTION_MOVE, i / 100f))
        assertEquals("the bar follows it", 0.6f, drag.at)
        assertEquals(0.61f, drag.touch(MotionEvent.ACTION_UP, 0.61f))
        assertNull("the bar shows the video again", drag.at)
    }

    @Test
    fun aFingerTakenAwayJumpsNowhereAndTheBarHasEnds() {
        val drag = SeekDrag()
        drag.touch(MotionEvent.ACTION_DOWN, 0.5f)
        assertNull(drag.touch(MotionEvent.ACTION_CANCEL, 0.5f))
        assertNull(drag.at)
        drag.touch(MotionEvent.ACTION_DOWN, -0.3f)
        assertEquals(0f, drag.at)
        assertEquals(1f, drag.touch(MotionEvent.ACTION_UP, 1.4f))
    }
}
