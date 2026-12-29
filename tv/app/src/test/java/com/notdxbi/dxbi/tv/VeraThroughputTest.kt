package com.notdxbi.dxbi.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.playback.VeraNetSpeedCore
import com.notdxbi.dxbi.tv.playback.VeraQualityChoice
import com.notdxbi.dxbi.tv.playback.VeraStallVerdict
import com.notdxbi.dxbi.tv.playback.VeraThroughput
import com.notdxbi.dxbi.tv.playback.veraDowngradeAction
import com.notdxbi.dxbi.tv.playback.veraPickDowngrade
import com.notdxbi.dxbi.tv.playback.veraLoadControl
import com.notdxbi.dxbi.tv.playback.veraTvBufferBytes
import com.notdxbi.dxbi.tv.playback.veraTvDowngradeToast

class VeraThroughputTest {

    @Test
    fun healthyFillWithBackpressureIgnoresIdleGapsAndReportsZeroOnDrop() {
        // 1. Healthy 40 Mbit/s initial fill followed by 4K memory-capped backpressure pauses (>80 ms idle):
        //    backpressure reads must NOT drag downMbps down to the video's bitrate.
        val t = VeraThroughput()
        t.onOpen(320L)
        t.onOpen(999L) // second open must not overwrite first TTFB
        assertEquals(320L, t.ttfbMs())

        var now = 1000L
        // 512 KiB warm-up arriving instantaneously (kernel recv buffer spike) -> discarded
        t.onRead(now, now + 1L, 512 * 1024)
        now += 1L
        // 4 MiB contiguous active fill at 40 Mbit/s (4 MiB = 33.554 Mbit -> 839 ms) in 64 KiB chunks
        repeat(64) {
            val dt = 13L
            t.onRead(now, now + dt, 64 * 1024)
            now += dt
        }
        // Simulate 20 seconds of full-buffer backpressure: small 64 KiB reads separated by 200 ms idle gaps
        repeat(100) {
            now += 200L
            t.onRead(now, now + 5L, 64 * 1024)
            now += 5L
        }
        val healthy = t.medianMbps()
        assertNotNull("expected non-null healthy median", healthy)
        assertTrue("expected ~40 Mbit/s, got $healthy", healthy!! in 35.0..45.0)

        // 2. Sudden silent server drop for 10 s after healthy fill -> stallMbps == 0
        val dropRate = t.recentMbps(now + 11_000L)
        assertEquals("expected 0 on drop, got $dropRate", 0.0, dropRate, 0.0)
    }

    @Test
    fun sustainedSlowLinkMeasuresDownAndStallMbps() {
        // 3. Sustained slow VPN at ~12 Mbit/s (1.5 MB/s) -> downMbps ~12 and stallMbps ~12
        val slow = VeraThroughput()
        slow.onOpen(450L)
        assertEquals(450L, slow.ttfbMs())

        var sNow = 1000L
        // 512 KiB warm-up
        repeat(8) {
            slow.onRead(sNow, sNow + 43L, 64 * 1024)
            sNow += 43L
        }
        // 10 seconds of steady 12 Mbit/s (~1.5 MiB/s -> 24 * 64 KiB/s, 42 ms/chunk)
        repeat(240) {
            slow.onRead(sNow, sNow + 42L, 64 * 1024)
            sNow += 42L
        }
        val slowDown = slow.medianMbps()
        val slowStall = slow.recentMbps(sNow)
        assertNotNull("expected non-null slow median", slowDown)
        assertTrue("expected ~12.5 Mbit/s down, got $slowDown", slowDown!! in 10.5..14.0)
        assertTrue("expected ~12.5 Mbit/s at stall, got $slowStall", slowStall in 10.5..14.0)
    }

    @Test
    fun downgradeCandidateSelectorPicksFittingTierAndFormatsLabel() {
        // 4. REV 92: veraPickDowngrade selects lighter quality that fits measured throughput and formats CTA label
        val choices = listOf(
            VeraQualityChoice("#/player/4k", "4K · HDR", 2160, 24.0, true),
            VeraQualityChoice("#/player/1080-big", "1080p", 1080, 12.0, false),
            VeraQualityChoice("#/player/1080-fit", "1080p", 1080, 8.0, false),
            VeraQualityChoice("#/player/720", "720p", 720, 4.0, false),
        )
        val picked = veraPickDowngrade(choices, 24.0, 12.0, "wifi")
        assertNotNull("expected 1080p 8 Mbps candidate", picked)
        assertEquals("#/player/1080-fit", picked!!.link)
        assertEquals("Switch to 1080p (8 Mbit/s)", veraDowngradeAction(picked))
        assertEquals("Switch to a lighter 1080p (8 Mbit/s)", veraDowngradeAction(picked, sameResolution = true))
        // The room left depends on the network, as the picker's own: 70% on Wi-Fi, 60% on mobile data
        assertEquals("#/player/720", veraPickDowngrade(choices, 24.0, 12.0, "mobile data")!!.link)

        // When measured speed is 3 Mbps (below all tiers), fall back to lightest tier (720p)
        val lightest = veraPickDowngrade(choices, 24.0, 3.0, "wifi")
        assertNotNull("expected lightest 720p candidate", lightest)
        assertEquals("#/player/720", lightest!!.link)

        // Already on lightest tier -> null
        val none = veraPickDowngrade(listOf(VeraQualityChoice("#/player/720", "720p", 720, 4.0, true)), 4.0, 2.0, "wifi")
        assertNull("expected null when no lighter tier exists", none)
    }

    /** The page's own list comes first, in its order: a lighter copy of the same resolution before a lower one */
    @Test
    fun anOfferNamesALighterCopyOfTheSameResolution() {
        val rows = listOf(
            VeraQualityChoice("#/player/4k", "4K", 2160, 60.0, true),
            VeraQualityChoice("#/player/1080", "1080p", 1080, 9.0, false),
        )
        val copies = listOf(
            VeraQualityChoice("#/player/4k-web", "4K", 2160, 15.0, false),
            VeraQualityChoice("#/player/1080-web", "1080p", 1080, 6.0, false),
        )
        assertEquals("#/player/4k-web", veraPickDowngrade(rows, 60.0, 25.0, "wifi", copies)!!.link)
        assertEquals("#/player/1080-web", veraPickDowngrade(rows, 60.0, 9.0, "wifi", copies)!!.link)
        // (nothing fits: during a stop the lightest known one is still offered)
        assertEquals("#/player/1080-web", veraPickDowngrade(rows, 60.0, 2.0, "wifi", copies)!!.link)
        assertEquals("the menu's own row without the page's list", "#/player/1080", veraPickDowngrade(rows, 60.0, 25.0, "wifi")!!.link)
    }

    /** What a slow start goes by: time in which data came, without each connection's first second */
    @Test
    fun startFlowLeavesOutSilenceAndEachConnectionsStart() {
        val t = VeraThroughput()
        assertEquals(0L, t.startFlow().flowMs)
        var now = 1_000L
        fun flow(ms: Long, bytesPer10Ms: Int) { val end = now + ms; while (now < end) { t.onRead(now, now + 10, bytesPer10Ms); now += 10 } }
        t.onOpen(50)
        // (0.8 Mbit/s for the first second, 4 from then on)
        flow(1_000, 1_000)
        flow(2_000, 5_000)
        t.startFlow().let {
            assertEquals(3_000L, it.flowMs)
            assertEquals(4.0, it.bestMbps, 0.01)
            assertEquals(2_000L, it.steadyMs)
            assertEquals(4.0, it.steadyMbps, 0.01)
        }
        // The server says nothing for eight seconds, then goes on: half a second of it counts at most
        t.onRead(now, now + 8_000, 5_000)
        now += 8_000
        assertEquals(3_500L, t.startFlow().flowMs)
        // A pause of the player's own doesn't count at all
        now += 5_000
        flow(10, 5_000)
        assertEquals(3_510L, t.startFlow().flowMs)
        // A new connection has a first second of its own
        t.onClose()
        t.onOpen(50)
        val steady = t.startFlow().steadyMs
        flow(900, 100)
        assertEquals(steady, t.startFlow().steadyMs)
        // Another network: nothing measured yet
        t.networkChanged(1L, 2L)
        assertEquals(0L, t.startFlow().flowMs)
        assertEquals(0.0, t.startFlow().bestMbps, 0.0)
    }

    /** A TV's own buffer size, through Media3's own decision */
    @Test
    fun aStreamStartsWithOneSecondAndGoesOnAfterAWaitWithThree() {
        val mib = 1024L * 1024L
        val player = androidx.media3.exoplayer.analytics.PlayerId.UNSET
        val timeline = androidx.media3.exoplayer.source.SinglePeriodTimeline(
            3_600_000_000L, true, false, false, null, androidx.media3.common.MediaItem.Builder().setMediaId("film").build(),
        )
        val period = androidx.media3.exoplayer.source.MediaSource.MediaPeriodId(timeline.getUidOfPeriod(0))
        for (lowRam in listOf(true, false)) {
            val control = veraLoadControl(veraTvBufferBytes(lowRam, 256L * mib), backMs = 10_000)
            control.onPrepared(player)
            fun starts(aheadMs: Long, again: Boolean) = control.shouldStartPlayback(
                androidx.media3.exoplayer.LoadControl.Parameters(player, timeline, period, 0, aheadMs * 1000, 1f, true, again, androidx.media3.common.C.TIME_UNSET, androidx.media3.common.C.TIME_UNSET),
            )
            assertFalse(starts(999, again = false))
            assertTrue(starts(1_000, again = false))
            assertFalse(starts(2_999, again = true))
            assertTrue(starts(3_000, again = true))
            assertEquals(10_000_000L, control.getBackBufferDurationUs(player))
        }
    }

    @Test
    fun tvBufferBytesRespectsHeapShareAndLowRamCapsAndFloor() {
        val mib = 1024L * 1024L
        // Normal TV with 512 MiB heap -> 25% is 128 MiB, capped at 96 MiB
        assertEquals((96L * mib).toInt(), veraTvBufferBytes(lowRam = false, heapBytes = 512L * mib))
        // Normal TV with 256 MiB heap -> 25% is 64 MiB (between 32 and 96 MiB)
        assertEquals((64L * mib).toInt(), veraTvBufferBytes(lowRam = false, heapBytes = 256L * mib))
        // Low-RAM TV with 512 MiB heap -> 25% is 128 MiB, capped at 64 MiB
        assertEquals((64L * mib).toInt(), veraTvBufferBytes(lowRam = true, heapBytes = 512L * mib))
        // Low-RAM TV with 192 MiB heap -> 25% is 48 MiB
        assertEquals((48L * mib).toInt(), veraTvBufferBytes(lowRam = true, heapBytes = 192L * mib))
        // Very small heap -> floored at 32 MiB regardless of lowRam
        assertEquals((32L * mib).toInt(), veraTvBufferBytes(lowRam = true, heapBytes = 64L * mib))
        assertEquals((32L * mib).toInt(), veraTvBufferBytes(lowRam = false, heapBytes = 96L * mib))
    }

    @Test
    fun tvDowngradeToastFormatsTierAndBitrate() {
        assertEquals(
            "Slow connection · Open Quality to switch to 1080p (8 Mbit/s)",
            veraTvDowngradeToast(VeraQualityChoice("#/player/1080", "1080p", 1080, 8.0, false)),
        )
        assertEquals(
            "Slow connection · Open Quality to switch to 4K (18 Mbit/s)",
            veraTvDowngradeToast(VeraQualityChoice("#/player/4k", "4K · HDR", 2160, 18.4, false)),
        )
        assertEquals(
            "Slow connection · Open Quality to switch to 720p",
            veraTvDowngradeToast(VeraQualityChoice("#/player/720", "720p · WEB", 0, 0.0, false)),
        )
        assertEquals(
            "Slow connection · Open Quality to switch to lighter quality",
            veraTvDowngradeToast(VeraQualityChoice("#/player/x", "", 0, 0.0, false)),
        )
    }

    /** REV 143: after a network change nothing measured before counts, not even a close from the old connection */
    @Test
    fun networkChangeDropsTheOldConnectionsMeasurements() {
        val t = VeraThroughput()
        val old = t.onOpen(100L)
        var now = 10_000L
        // (warm-up, then 8 MiB at about 40 Mbit/s: samples on the first network)
        t.onRead(now, now + 1L, 512 * 1024, old); now += 1L
        repeat(128) { t.onRead(now, now + 13L, 64 * 1024, old); now += 13L }
        assertNotNull(t.lineMbps(now))
        assertNotNull(t.networkMedianMbps())
        t.networkChanged()
        // (the old connection goes on reading, then closes: none of it counts on the new network)
        repeat(128) { t.onRead(now, now + 13L, 64 * 1024, old); now += 13L }
        t.onClose(old)
        assertNull(t.lineMbps(now))
        assertNull(t.networkMedianMbps())
        assertEquals(0.0, t.recentMbps(now), 0.0)
        assertNotNull("the whole playback's median keeps it", t.medianMbps())
        // (a connection opened on the new network counts again)
        val fresh = t.onOpen(80L)
        assertTrue(fresh != old)
        now += 1000L
        t.onRead(now, now + 1L, 512 * 1024, fresh); now += 1L
        repeat(128) { t.onRead(now, now + 26L, 64 * 1024, fresh); now += 26L }
        val line = t.lineMbps(now)
        assertNotNull(line)
        assertTrue("about 20 Mbit/s on the new network, got $line", line!! in 15.0..25.0)
    }

    /** REV 143: an open that a network change crosses counts for neither network */
    @Test
    fun openAcrossANetworkChangeCountsForNeither() {
        val t = VeraThroughput()
        val asked = t.epochNow()
        t.networkChanged() // (the handoff happens while the open waits for its answer)
        val e = t.onOpen(150L, asked)
        assertEquals(-1, e)
        assertNull("its time to first byte isn't this network's either", t.ttfbMs())
        var now = 20_000L
        t.onRead(now, now + 1L, 512 * 1024, e); now += 1L
        repeat(128) { t.onRead(now, now + 13L, 64 * 1024, e); now += 13L }
        t.onClose(e)
        assertNull(t.lineMbps(now))
        assertNull(t.networkMedianMbps())
        assertNull(t.medianMbps())
        assertEquals(0.0, t.recentMbps(now), 0.0)
        // (an open asked for after the change is the new network's)
        val ok = t.onOpen(90L, t.epochNow())
        assertTrue(ok != asked)
        t.onRead(now, now + 1L, 512 * 1024, ok); now += 1L
        repeat(128) { t.onRead(now, now + 13L, 64 * 1024, ok); now += 13L }
        assertNotNull(t.lineMbps(now))
    }

    /** REV 143 (Codex round 5): an open asked for after a change that got a pooled socket from before it counts for neither */
    @Test
    fun aPooledSocketFromTheOldNetworkCountsForNeither() {
        val t = VeraThroughput()
        val before = t.epochNow()
        t.networkChanged()
        val e = t.onOpen(120L, t.epochNow(), before)
        assertEquals(-1, e)
        var now = 40_000L
        t.onRead(now, now + 1L, 512 * 1024, e); now += 1L
        repeat(128) { t.onRead(now, now + 13L, 64 * 1024, e); now += 13L }
        t.onClose(e)
        assertNull(t.lineMbps(now))
        assertNull(t.networkMedianMbps())
        assertEquals(0.0, t.recentMbps(now), 0.0)
        // (a socket made on the new network counts)
        val ok = t.onOpen(90L, t.epochNow(), t.epochNow())
        assertEquals(t.epochNow(), ok)
        t.onRead(now, now + 1L, 512 * 1024, ok); now += 1L
        repeat(128) { t.onRead(now, now + 13L, 64 * 1024, ok); now += 13L }
        assertNotNull(t.lineMbps(now))
    }

    /** REV 143: VeraPlayback's check before asking the learner is the learner's own threshold, in whole tenths */
    @Test
    fun playbackThresholdIsTheLearners() {
        // (10.051 → 10.1 and 9.046 → 9.0 tenths: 90 < 90.9, counted; in Doubles 9.046 >= 10.051 x 0.9 = 9.0459)
        assertTrue(VeraNetSpeedCore.belowFile(9.046, 10.051))
        assertEquals(VeraStallVerdict.COUNTS, VeraNetSpeedCore.verdict("wifi", 9.046, 10.051, null))
        assertTrue(!VeraNetSpeedCore.belowFile(18.0, 20.0))
        assertEquals(VeraStallVerdict.KEPT_UP, VeraNetSpeedCore.verdict("wifi", 17.96, 20.0, null))
        assertTrue(!VeraNetSpeedCore.belowFile(17.96, 20.0))
        assertTrue(!VeraNetSpeedCore.belowFile(0.0, 20.0))
        assertTrue(!VeraNetSpeedCore.belowFile(Double.NaN, 20.0))
        for (st in 0..300) for (fl in listOf(1, 50, 101, 133, 200, 250)) {
            val a = st / 10.0
            val b = fl / 10.0
            assertEquals("$a vs $b", VeraNetSpeedCore.verdict("vpn", a, b, null) != VeraStallVerdict.SILENT &&
                VeraNetSpeedCore.verdict("vpn", a, b, null) != VeraStallVerdict.KEPT_UP &&
                VeraNetSpeedCore.verdict("vpn", a, b, null) != VeraStallVerdict.INVALID, VeraNetSpeedCore.belowFile(a, b))
        }
    }

    /** REV 143 (Codex round 4): a burst that hasn't rolled over yet still counts once it has measured enough */
    @Test
    fun theBurstInProgressCountsForTheStall() {
        val t = VeraThroughput()
        val e = t.onOpen(100L)
        var now = 30_000L
        t.onRead(now, now + 1L, 512 * 1024, e); now += 1L
        // (3 MiB at about 33 Mbit/s: under the 4 MiB rollover, so no completed burst; then the host goes quiet)
        repeat(48) { t.onRead(now, now + 16L, 64 * 1024, e); now += 16L }
        val line = t.lineMbps(now + 3000L)
        assertNotNull("the stall still sees what the connection showed", line)
        assertTrue("about 33 Mbit/s, got $line", line!! in 28.0..38.0)
        // (and a stall judged against it is the server's, not the connection's: 20 Mbit/s file)
        assertEquals(VeraStallVerdict.LINE_CARRIED, VeraNetSpeedCore.verdict("wifi", 1.0, 20.0, line))
        // (a minute after its last read, it's out of the window)
        assertNull(t.lineMbps(now + 61_000L))
    }
}
