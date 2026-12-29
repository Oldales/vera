package com.notdxbi.dxbi.tv

import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.exoplayer.LoadControl
import androidx.media3.exoplayer.analytics.PlayerId
import androidx.media3.exoplayer.source.MediaSource
import androidx.media3.exoplayer.source.SinglePeriodTimeline
import com.notdxbi.dxbi.tv.playback.VeraLoadControl
import com.notdxbi.dxbi.tv.playback.veraLoadControl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.InvocationHandler
import java.lang.reflect.Modifier
import java.lang.reflect.Proxy

/** How long a stop waits, through Media3's own buffer rules (SlowStartSpec.lean, section 4) */
class VeraLoadControlTest {
    private var now = 100_000L
    private var slow = false
    private val timeline = SinglePeriodTimeline(3_600_000_000L, true, false, false, null, MediaItem.Builder().setMediaId("film").build())
    private val period = MediaSource.MediaPeriodId(timeline.getUidOfPeriod(0))

    private fun at(aheadMs: Long, stoppedAt: Long? = null, speed: Float = 1f) = LoadControl.Parameters(
        PlayerId.UNSET, timeline, period, 0, aheadMs * 1000, speed, true, stoppedAt != null, C.TIME_UNSET, stoppedAt ?: C.TIME_UNSET,
    )

    private fun control(fresh: Boolean = false) =
        VeraLoadControl(veraLoadControl(64 * 1024 * 1024, 0), fresh, clock = { now }) { slow }.also { it.onPrepared(PlayerId.UNSET) }

    @Test
    fun aFastOrUnknownConnectionWaitsAsBefore() {
        val c = control()
        assertFalse(c.shouldStartPlayback(at(999)))
        assertTrue(c.shouldStartPlayback(at(1_000)))
        assertFalse(c.shouldStartPlayback(at(2_999, stoppedAt = now)))
        assertTrue(c.shouldStartPlayback(at(3_000, stoppedAt = now)))
    }

    @Test
    fun aStopOnASlowConnectionWaitsForTwelveSecondsOrFifteenGone() {
        val c = control()
        slow = true
        val stopped = now
        assertTrue("a start isn't a stop", c.shouldStartPlayback(at(1_000)))
        assertFalse(c.shouldStartPlayback(at(3_000, stopped)))
        assertFalse(c.shouldStartPlayback(at(11_999, stopped)))
        assertTrue(c.shouldStartPlayback(at(12_000, stopped)))
        now = stopped + 14_999
        assertFalse(c.shouldStartPlayback(at(6_000, stopped)))
        now = stopped + 15_000
        assertTrue(c.shouldStartPlayback(at(6_000, stopped)))
        assertFalse("never before Media3 itself would", c.shouldStartPlayback(at(2_000, stopped)))
        now = stopped
        assertFalse("twice as fast, twelve seconds are half as long", c.shouldStartPlayback(at(23_000, stopped, speed = 2f)))
    }

    @Test
    fun aFullMemoryEndsTheWait() {
        slow = true
        var room = true
        val rules = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(LoadControl::class.java)) { _, m, _ ->
            when (m.name) { "shouldContinueLoading" -> room; "shouldStartPlayback" -> true; else -> null }
        } as LoadControl
        val c = VeraLoadControl(rules, fresh = false, clock = { now }) { slow }
        assertTrue(c.shouldContinueLoading(at(4_000)))
        assertFalse(c.shouldStartPlayback(at(4_000, now)))
        room = false
        assertFalse(c.shouldContinueLoading(at(4_000)))
        assertTrue(c.shouldStartPlayback(at(4_000, now)))
    }

    @Test
    fun aStreamTheLoadingScreenSwitchedToStartsWithFiveSecondsOnce() {
        val c = control(fresh = true)
        assertFalse(c.shouldStartPlayback(at(1_000)))
        assertFalse(c.shouldStartPlayback(at(4_999)))
        assertTrue(c.shouldStartPlayback(at(5_000)))
        assertTrue("a jump afterwards waits for one second again", c.shouldStartPlayback(at(1_000)))

        val stuck = control(fresh = true)
        assertFalse(stuck.shouldStartPlayback(at(2_000)))
        now += 15_000
        assertTrue("never endless", stuck.shouldStartPlayback(at(2_000)))

        val trickling = control(fresh = true)
        now += 10_000
        assertFalse(trickling.shouldStartPlayback(at(1_000)))
        now += 5_000
        assertTrue("the first second's own ten count too", trickling.shouldStartPlayback(at(1_500)))
        val retried = control(fresh = true)
        now += 15_000
        retried.onPrepared(PlayerId.UNSET)
        assertFalse("prepared again: it begins again", retried.shouldStartPlayback(at(1_500)))
    }

    /** Media3's interface has a body for most methods: one left out here would run that instead of the rules' own. */
    @Test
    fun everyMethodOfTheInterfaceIsPassedOn() {
        val asked = ArrayList<String>()
        val answer = InvocationHandler { _, m, _ ->
            asked += m.toString()
            when (m.returnType) { Boolean::class.java -> true; Long::class.java -> 7L; else -> null }
        }
        val rules = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(LoadControl::class.java), answer) as LoadControl
        val c = VeraLoadControl(rules, fresh = false, clock = { now }) { false }
        val methods = LoadControl::class.java.methods.filter { !Modifier.isStatic(it.modifiers) }
        assertTrue(methods.size >= 20)
        for (m in methods) {
            assertEquals("$m has a body here", VeraLoadControl::class.java, VeraLoadControl::class.java.getMethod(m.name, *m.parameterTypes).declaringClass)
            // (getAllocator may not be null in Kotlin's eyes: only that it's asked matters)
            val args = m.parameterTypes.map { t ->
                when (t) {
                    Boolean::class.java -> false
                    Long::class.java -> 0L
                    Float::class.java -> 1f
                    LoadControl.Parameters::class.java -> at(20_000)
                    PlayerId::class.java -> PlayerId.UNSET
                    androidx.media3.common.Timeline::class.java -> timeline
                    MediaSource.MediaPeriodId::class.java -> period
                    androidx.media3.exoplayer.source.TrackGroupArray::class.java -> androidx.media3.exoplayer.source.TrackGroupArray.EMPTY
                    else -> java.lang.reflect.Array.newInstance(t.componentType, 0)
                }
            }.toTypedArray()
            asked.clear()
            runCatching { m.invoke(c, *args) }
            assertEquals("asked of the rules", listOf(m.toString()), asked)
        }
    }
}
