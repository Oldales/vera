package com.notdxbi.dxbi.tv.phone.ui.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VeraBarCapsuleTest {
    private val screenW = 412f
    private val barH = 58f
    private val gutter = 20f
    private val gap = 12f
    private val circleRight = screenW - gutter // 392
    private val circleLeft = circleRight - barH // 334
    private val circleCenterX = (circleLeft + circleRight) / 2f // 363
    private val pillRight = circleLeft - gap // 322

    @Test
    fun concentricTopCapAndClearPillGapAtDefaultScale() {
        val m = veraCapsuleMetrics(
            screenWidth = screenW,
            barHeight = barH,
            pillRight = pillRight,
            circleCenterX = circleCenterX,
            count = 3,
            px = 1f,
            fontScale = 1f,
        )
        assertEquals(70f, m.width, 0.01f)
        assertEquals(29f, m.outerRadius, 0.01f)
        assertEquals(m.outerRadius - m.inset, m.lensRadius, 0.01f)
        assertEquals(m.width - m.inset * 2f, m.lensWidth, 0.01f)
        assertTrue("capsule must keep clean separation from tab pill", m.left - pillRight >= 5f)
        assertTrue("capsule must stay well inside right screen edge", screenW - m.right >= 10f)
        // Top of the top-most slot lens sits exactly `inset` below the capsule's top edge
        val barTop = m.maxHeight
        val topSlotTop = m.slotCenterY(barTop, 2) - m.lensHeight / 2f
        assertEquals(m.inset, topSlotTop, 0.01f)
    }

    @Test
    fun scalesCleanlyWithLargeFontSize() {
        val normal = veraCapsuleMetrics(screenW, barH, pillRight, circleCenterX, count = 3, px = 1f, fontScale = 1f)
        val largeBarH = 58f + (1.3f - 1.2f) * 14f
        val largeCircleLeft = circleRight - largeBarH
        val largePillRight = largeCircleLeft - gap
        val largeCenterX = (largeCircleLeft + circleRight) / 2f
        val large = veraCapsuleMetrics(screenW, largeBarH, largePillRight, largeCenterX, count = 3, px = 1f, fontScale = 1.3f)

        assertTrue("lens height grows for 1.3x text so names never clip", large.lensHeight > normal.lensHeight)
        assertEquals(large.outerRadius - large.inset, large.lensRadius, 0.01f)
        assertTrue("pill separation preserved at 1.3x text", large.left - largePillRight >= 5f)
    }

    @Test
    fun compressesGracefullyWhenManyProfilesApproachWindowHeight() {
        val m = veraCapsuleMetrics(
            screenWidth = screenW,
            barHeight = barH,
            pillRight = pillRight,
            circleCenterX = circleCenterX,
            count = 7,
            px = 1f,
            fontScale = 1f,
            maxAvailableHeight = 560f,
        )
        assertTrue("lens compresses below 74dp default", m.lensHeight < 74f)
        assertTrue("capsule fits inside bounded viewport height", m.maxHeight + barH <= 560.5f)
        assertTrue("slots remain tall enough for avatar and label", m.lensHeight >= 60f)

        val cramped = veraCapsuleMetrics(
            screenWidth = screenW,
            barHeight = barH,
            pillRight = pillRight,
            circleCenterX = circleCenterX,
            count = 10,
            px = 1f,
            fontScale = 1f,
            maxAvailableHeight = 560f,
        )
        assertEquals("readability floor never crushes slots below 60dp at 1x", 60f, cramped.lensHeight, 0.01f)

        val crampedLarge = veraCapsuleMetrics(
            screenWidth = screenW,
            barHeight = barH,
            pillRight = pillRight,
            circleCenterX = circleCenterX,
            count = 10,
            px = 1f,
            fontScale = 1.3f,
            maxAvailableHeight = 560f,
        )
        assertEquals("readability floor scales with fontScale so large names never clip", 64.8f, crampedLarge.lensHeight, 0.01f)
    }

    @Test
    fun hitTestsSlotCentersMidpointsAndOutOfBounds() {
        val m = veraCapsuleMetrics(screenW, barH, pillRight, circleCenterX, count = 3, px = 1f, fontScale = 1f)
        val barTop = m.maxHeight
        for (i in 0 until 3) {
            val cy = m.slotCenterY(barTop, i)
            assertEquals(i, m.slotAt(barTop, 3, circleCenterX, cy, touchLeeway = 60f, triggerMargin = 2f))
        }
        // Just below and just above the exact midpoint between slot 0 and slot 1
        val mid01 = (m.slotCenterY(barTop, 0) + m.slotCenterY(barTop, 1)) / 2f
        assertEquals(0, m.slotAt(barTop, 3, circleCenterX, mid01 + 1f, touchLeeway = 60f, triggerMargin = 2f))
        assertEquals(1, m.slotAt(barTop, 3, circleCenterX, mid01 - 1f, touchLeeway = 60f, triggerMargin = 2f))
        // Below the bar top trigger or far left of the capsule returns null
        assertNull(m.slotAt(barTop, 3, circleCenterX, barTop, touchLeeway = 60f, triggerMargin = 2f))
        assertNull(m.slotAt(barTop, 3, m.left - 61f, m.slotCenterY(barTop, 1), touchLeeway = 60f, triggerMargin = 2f))
    }
}
