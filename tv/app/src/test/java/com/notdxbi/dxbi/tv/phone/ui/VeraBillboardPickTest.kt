package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.Title
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard
import com.notdxbi.dxbi.tv.phone.ui.home.billboardCanRotate
import com.notdxbi.dxbi.tv.phone.ui.home.billboardEffectiveInterval
import com.notdxbi.dxbi.tv.phone.ui.home.billboardToggleTransition
import com.notdxbi.dxbi.tv.phone.ui.home.billboardPick
import com.notdxbi.dxbi.tv.phone.ui.home.billboardStep
import com.notdxbi.dxbi.tv.phone.ui.home.freshBillboardStart
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPosterColumns
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPosterWidthDp

/** Home's billboard keeps the title it shows by type:id while its list is replaced (REV 105 review, O2) */
class VeraBillboardPickTest {
    private fun t(id: String, type: String = "movie") = Title(id = id, type = type, name = id)

    @Test
    fun aNewListKeepsTheSameTitleWhereverItMoved() {
        val saved = listOf(t("a"), t("b"), t("c"))
        val live = listOf(t("x"), t("c"), t("a"), t("b"))
        val shown = billboardPick(saved, "movie:b", 1, emptyMap())
        assertEquals("b", shown.shown.id)
        val after = billboardPick(live, "movie:b", 1, mapOf("movie:b" to shown.shown))
        assertEquals("b", after.shown.id)
        assertEquals(3, after.at)
        assertEquals("the next turn goes on from where it is now", 0, billboardStep(live.size, after.at, 1, 1))
    }

    @Test
    fun aTitleTheNewListDroppedStaysUntilTheNextTurn() {
        val old = listOf(t("a"), t("b"), t("c"))
        val seen = mapOf("movie:b" to old[1])
        val next = listOf(t("x"), t("y"), t("z"))
        val pick = billboardPick(next, "movie:b", 1, seen)
        assertEquals("b", pick.shown.id)
        assertEquals(-1, pick.at)
        assertEquals("forward: the title that took its place", 1, billboardStep(next.size, pick.at, 1, 1))
        assertEquals("back: the one before its place", 0, billboardStep(next.size, pick.at, 1, -1))
    }

    @Test
    fun aFilmAndASeriesWithTheSameIdAreDifferentTitles() {
        val list = listOf(t("tt1", "series"), t("tt1", "movie"))
        assertEquals(1, billboardPick(list, "movie:tt1", 0, emptyMap()).at)
    }

    @Test
    fun noKeyFallsBackToThePlaceWrapped() {
        val list = listOf(t("a"), t("b"))
        val pick = billboardPick(list, null, 5, emptyMap())
        assertEquals("b", pick.shown.id)
        assertEquals(1, pick.at)
        assertEquals(0, billboardStep(list.size, pick.at, 5, 1))
    }

    @Test
    fun theFirstTitleSkipsWhatIsInContinueWatching() {
        val list = listOf(t("a"), t("b"), t("c"))
        assertEquals(2, freshBillboardStart(list, setOf("a", "b")))
        assertEquals(0, freshBillboardStart(list, setOf("a", "b", "c")))
    }

    @Test
    fun posterColumnsAndWidthMatchResponsiveBreakpoints() {
        assertEquals(3, veraPosterColumns(360))
        assertEquals(3, veraPosterColumns(411))
        assertEquals(3, veraPosterColumns(600))
        assertEquals(5, veraPosterColumns(800))
        assertEquals(6, veraPosterColumns(914))
        assertEquals(7, veraPosterColumns(1280))

        // (Vera's 20 dp gutter and 8 dp poster gap)
        assertEquals((411f - 40f - 16f) / 3f, veraPosterWidthDp(411), 0.01f)
        assertEquals((360f - 40f - 16f) / 3f, veraPosterWidthDp(360), 0.01f)
        assertEquals((448f - 40f - 16f) / 3f, veraPosterWidthDp(448), 0.01f)
        assertEquals((914f - 40f - 40f) / 6f, veraPosterWidthDp(914), 0.01f)
        assertEquals(121f, veraPosterWidthDp(411, marginDp = 16f, gapDp = 8f), 0.01f)
    }

    @Test
    fun billboardCutForCapsAtFifteenPercentAndSkipsWhenUnneeded() {
        val dp = 2.625f
        val cut = VeraBillboard.cutFor(1420f, 136f + 98f * dp, 20f * dp, 354.5f, 2185f, 8f * dp)
        assertEquals(21.3f, cut / dp, 0.5f)
        assertEquals(0f, VeraBillboard.cutFor(1420f, 136f + 98f * dp, 20f * dp, 0f, 2185f, 8f * dp), 0.001f)
        assertEquals(0f, VeraBillboard.cutFor(1420f, 136f + 98f * dp, 20f * dp, 354.5f, 0f, 8f * dp), 0.001f)
        assertEquals(1420f * 0.15f, VeraBillboard.cutFor(1420f, 136f + 98f * dp, 20f * dp, 354.5f, 1200f, 8f * dp), 0.01f)
        assertEquals(0f, VeraBillboard.cutFor(1420f, 136f + 98f * dp, 20f * dp, 354.5f, 3000f, 8f * dp), 0.001f)
    }

    @Test
    fun billboardRotationStopsWhenPausedScrollingOrMostlyOffScreen() {
        assertTrue(billboardCanRotate(paused = false, covered = false, calm = false, scrolling = false, showingFraction = 1f, slideCount = 3, intervalSeconds = 9))
        assertTrue(billboardCanRotate(paused = false, covered = false, calm = false, scrolling = false, showingFraction = 0.5f, slideCount = 2, intervalSeconds = 9))
        assertFalse(billboardCanRotate(paused = true, covered = false, calm = false, scrolling = false, showingFraction = 1f, slideCount = 3, intervalSeconds = 9))
        assertFalse(billboardCanRotate(paused = false, covered = true, calm = false, scrolling = false, showingFraction = 1f, slideCount = 3, intervalSeconds = 9))
        assertFalse(billboardCanRotate(paused = false, covered = false, calm = true, scrolling = false, showingFraction = 1f, slideCount = 3, intervalSeconds = 9))
        assertFalse(billboardCanRotate(paused = false, covered = false, calm = false, scrolling = true, showingFraction = 1f, slideCount = 3, intervalSeconds = 9))
        assertFalse(billboardCanRotate(paused = false, covered = false, calm = false, scrolling = false, showingFraction = 0.49f, slideCount = 3, intervalSeconds = 9))
        assertFalse(billboardCanRotate(paused = false, covered = false, calm = false, scrolling = false, showingFraction = 1f, slideCount = 1, intervalSeconds = 9))
        assertFalse(billboardCanRotate(paused = false, covered = false, calm = false, scrolling = false, showingFraction = 1f, slideCount = 3, intervalSeconds = 0))
    }

    @Test
    fun uprightBillboardLeavesContinueWatchingRoomAboveBar() {
        val dp = 2.625f
        val cardWidth = 1080f - (VeraSpace.gutter.value * 2f) * dp
        val legacyHeight = cardWidth / 0.70f
        val currentHeight = cardWidth / VeraBillboard.UPRIGHT
        val reduction = (legacyHeight - currentHeight) / legacyHeight
        assertTrue("expected 8–12% shorter than 0.70, got $reduction", reduction in 0.08f..0.12f)
        // On 1080x2400 @ 420 dpi, billboard + billboardGap (16 dp) + Continue Watching (header ~35 dp + half poster + half 44 dp play circle) clears barTop (2185 px) without needing cutFor.
        val top = 136f + 98f * dp
        val gap = VeraSpace.billboardGap.value * dp
        val posterHeightDp = veraPosterWidthDp(411) * 1.5f
        val cwReach = (35f + posterHeightDp / 2f + 22f) * dp
        val barTop = 2185f
        assertEquals(0f, VeraBillboard.cutFor(currentHeight, top, gap, cwReach, barTop, 8f * dp), 0.001f)
        assertTrue("Continue Watching play circles clear bar", barTop - (top + currentHeight + gap + cwReach) > 32f * dp)
    }

    @Test
    fun billboardEffectiveIntervalResumesSessionWithoutMutatingSavedZero() {
        assertEquals(14, billboardEffectiveInterval(rawSeconds = 14, sessionResume = false, lastPositiveSeconds = 9))
        assertEquals(0, billboardEffectiveInterval(rawSeconds = 0, sessionResume = false, lastPositiveSeconds = 14))
        assertEquals(14, billboardEffectiveInterval(rawSeconds = 0, sessionResume = true, lastPositiveSeconds = 14))
        assertEquals(9, billboardEffectiveInterval(rawSeconds = 0, sessionResume = true, lastPositiveSeconds = 0))
    }

    @Test
    fun billboardToggleTransitionResumesInOneTapEvenWhenIntervalBecameZeroWhilePaused() {
        val resumeZero = billboardToggleTransition(currentlyStill = true, liveSeconds = 0)
        assertFalse(resumeZero.paused)
        assertTrue(resumeZero.intervalZero)
        assertTrue(resumeZero.sessionResume)
        assertTrue(resumeZero.showSessionResumeNotice)

        val resumePositive = billboardToggleTransition(currentlyStill = true, liveSeconds = 14)
        assertFalse(resumePositive.paused)
        assertFalse(resumePositive.intervalZero)
        assertFalse(resumePositive.sessionResume)
        assertFalse(resumePositive.showSessionResumeNotice)

        val pauseNow = billboardToggleTransition(currentlyStill = false, liveSeconds = 14)
        assertTrue(pauseNow.paused)
        assertFalse(pauseNow.sessionResume)
        assertFalse(pauseNow.showSessionResumeNotice)
    }
}
