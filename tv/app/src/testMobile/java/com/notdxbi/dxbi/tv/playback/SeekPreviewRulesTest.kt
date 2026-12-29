package com.notdxbi.dxbi.tv.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SeekPreviewRulesTest {
    private fun goodEnv(
        paceLeft: Long = SeekPreviewRules.FULL_BUCKET,
        bufferedMs: Long = 60_000L,
    ) = SeekPreviewEnv(
        enabled = true,
        wifiOrEthernet = true,
        metered = false,
        vpn = false,
        speedMbps = 40.0,
        hadBandwidthStall = false,
        lowRam = false,
        maxHeapBytes = 512L * 1024 * 1024,
        cpuCores = 8,
        streaming = true,
        localFile = false,
        videoBuffering = false,
        borrowPriming = false,
        borrowStarving = false,
        bufferedMs = bufferedMs,
        paceLeft = paceLeft,
    )

    private fun goodDonor(durationMs: Long = 3_600_000L) = SeekPreviewDonor(
        durationMs = durationMs,
        hasCopyMap = false,
        res = 480,
        rateMbps = 1.4,
        eightBitSdr = true,
        codecSupported = true,
        ready = true,
        offTitle = false,
        clip = false,
        cam = false,
        adultAllowed = true,
    )

    @Test
    fun paceFloorsStayStrictlyAboveBorrowAudioReserve() {
        assertTrue(SeekPreviewRules.AUDIO_RESERVE < SeekPreviewRules.DRAG_FLOOR)
        assertTrue(SeekPreviewRules.DRAG_FLOOR < SeekPreviewRules.IDLE_FLOOR)

        val d = goodDonor()
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, goodEnv(paceLeft = 39_999L), 3_600_000L, d))
        assertTrue(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, goodEnv(paceLeft = 40_000L), 3_600_000L, d))

        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.IDLE, goodEnv(paceLeft = 79_999L), 3_600_000L, d))
        assertTrue(SeekPreviewRules.canFetch(SeekPreviewMode.IDLE, goodEnv(paceLeft = 80_000L), 3_600_000L, d))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.IDLE, goodEnv(bufferedMs = 29_999L), 3_600_000L, d))
    }

    @Test
    fun hardOffSwitchesBlockPreview() {
        val d = goodDonor()
        val e = goodEnv()
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e.copy(enabled = false), 3_600_000L, d))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e.copy(wifiOrEthernet = false), 3_600_000L, d))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e.copy(metered = true), 3_600_000L, d))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e.copy(vpn = true), 3_600_000L, d))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e.copy(speedMbps = 14.9), 3_600_000L, d))
        assertTrue(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e.copy(speedMbps = null), 3_600_000L, d))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e.copy(hadBandwidthStall = true), 3_600_000L, d))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e.copy(lowRam = true), 3_600_000L, d))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e.copy(maxHeapBytes = 128L * 1024 * 1024), 3_600_000L, d))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e.copy(cpuCores = 2), 3_600_000L, d))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e.copy(localFile = true), 3_600_000L, d))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e.copy(videoBuffering = true), 3_600_000L, d))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e.copy(borrowPriming = true), 3_600_000L, d))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e.copy(borrowStarving = true), 3_600_000L, d))

        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e, 3_600_000L, d.copy(durationMs = 3_602_000L)))
        assertTrue(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e, 3_600_000L, d.copy(durationMs = 3_602_000L, hasCopyMap = true)))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e, 3_600_000L, d.copy(res = 1080)))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e, 3_600_000L, d.copy(rateMbps = 5.1)))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e, 3_600_000L, d.copy(eightBitSdr = false)))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e, 3_600_000L, d.copy(ready = false)))
        assertFalse(SeekPreviewRules.canFetch(SeekPreviewMode.DRAG, e, 3_600_000L, d.copy(adultAllowed = false)))

        assertNull(SeekPreviewRules.envBlockReason(e))
        assertEquals("video buffering", SeekPreviewRules.envBlockReason(e.copy(videoBuffering = true)))
        assertEquals("borrow busy", SeekPreviewRules.envBlockReason(e.copy(borrowPriming = true)))
        assertEquals("vpn", SeekPreviewRules.envBlockReason(e.copy(vpn = true)))
        assertEquals("metered", SeekPreviewRules.envBlockReason(e.copy(metered = true)))
        assertEquals("setting off", SeekPreviewRules.envBlockReason(e.copy(enabled = false)))
    }

    @Test
    fun nearFingerAndIdleBatchOrdering() {
        val batch = SeekPreviewRules.nextDragBatch(targetSlot = 10, totalSlots = 100, cachedSlots = setOf(10, 11))
        assertEquals(listOf(9, 8, 12, 7, 13, 6, 14), batch)

        val idle = SeekPreviewRules.nextIdleBatch(totalSlots = 30, cachedSlots = setOf(0, 12))
        assertEquals(listOf(6, 18, 24), idle)

        assertEquals(11, SeekPreviewRules.nearestCached(10, setOf(5, 11, 13)))
        assertNull(SeekPreviewRules.nearestCached(10, setOf(6, 14)))
    }

    @Test
    fun adultTitlesNeverPersistToDisk() {
        assertFalse(SeekPreviewRules.mayWriteDisk(isAdultTitle = true, stillAllowed = true))
        assertFalse(SeekPreviewRules.mayWriteDisk(isAdultTitle = false, stillAllowed = false))
        assertTrue(SeekPreviewRules.mayWriteDisk(isAdultTitle = false, stillAllowed = true))
        assertFalse(SeekPreviewRules.mayShowFrame(stillAllowed = false))
    }

    @Test
    fun adaptiveWindowBoundsAndConvergence() {
        assertEquals(48 * 1024, SeekPreviewRules.adaptiveWindow(emptyList(), is720p = false))
        assertEquals(80 * 1024, SeekPreviewRules.adaptiveWindow(emptyList(), is720p = true))
        assertEquals(24 * 1024, SeekPreviewRules.adaptiveWindow(listOf(10_000, 12_000), is720p = false))
        assertEquals(56 * 1024, SeekPreviewRules.adaptiveWindow(listOf(42_000, 44_000, 45_000), is720p = false))
        assertEquals(128 * 1024, SeekPreviewRules.adaptiveWindow(listOf(200_000), is720p = true))
    }

    @Test
    fun cardSizingAndEdgeClamping() {
        val (pw, ph) = SeekPreviewRules.cardSizeDp(16f / 9f, sideways = false)
        assertEquals(160f, pw, 0.5f)
        assertEquals(90f, ph, 0.5f)

        val (lw, lh) = SeekPreviewRules.cardSizeDp(16f / 9f, sideways = true)
        assertEquals(192f, lw, 0.5f)
        assertEquals(108f, lh, 0.5f)

        // Portrait 390dp phone (358dp seek bar)
        assertEquals(0f, SeekPreviewRules.cardLeftDp(358f, 0f, 160f), 0.01f)
        assertEquals(198f, SeekPreviewRules.cardLeftDp(358f, 1f, 160f), 0.01f)
        assertEquals(99f, SeekPreviewRules.cardLeftDp(358f, 0.5f, 160f), 0.01f)

        // Landscape 844dp phone (756dp safe seek bar)
        assertEquals(0f, SeekPreviewRules.cardLeftDp(756f, 0f, 192f), 0.01f)
        assertEquals(564f, SeekPreviewRules.cardLeftDp(756f, 1f, 192f), 0.01f)
    }

    @Test
    fun diskEvictionAndCodecSafety() {
        val plan = SeekPreviewRules.evictPlan(
            listOf(
                "old" to (10L to 100L),
                "mid" to (10L to 200L),
                "new" to (10L to 300L),
            ),
            maxBytes = 20L,
        )
        assertEquals(listOf("old"), plan)

        assertTrue(SeekPreviewRules.isSoftwareCodecName("c2.android.avc.decoder"))
        assertTrue(SeekPreviewRules.isSoftwareCodecName("OMX.google.h264.decoder"))
        assertFalse(SeekPreviewRules.isSoftwareCodecName("OMX.qcom.video.decoder.avc"))
        assertFalse(SeekPreviewRules.isSoftwareCodecName("c2.qti.hevc.decoder"))

        assertTrue(SeekPreviewRules.isEightBitSdrAvc(100, 0, 0, 1, 1))
        assertFalse(SeekPreviewRules.isEightBitSdrAvc(110, 0, 0, 1, 1)) // High 10
        assertFalse(SeekPreviewRules.isEightBitSdrAvc(100, 2, 2, 1, 1)) // 10-bit
        assertFalse(SeekPreviewRules.isEightBitSdrAvc(100, 0, 0, 9, 16)) // BT.2020 PQ

        assertTrue(SeekPreviewRules.isEightBitSdrHevc(1, 0, 0, 1, 1))
        assertFalse(SeekPreviewRules.isEightBitSdrHevc(2, 0, 0, 1, 1)) // Main10
        assertFalse(SeekPreviewRules.isEightBitSdrHevc(1, 0, 0, 1, 18)) // HLG
    }
}
