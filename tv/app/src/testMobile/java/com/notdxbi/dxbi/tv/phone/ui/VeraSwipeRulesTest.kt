package com.notdxbi.dxbi.tv.phone.ui

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.util.VelocityTracker
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.ui.home.veraCardStep
import com.notdxbi.dxbi.tv.phone.ui.shared.veraCardStart
import com.notdxbi.dxbi.tv.phone.ui.shared.veraLetGoSpeed
import com.notdxbi.dxbi.tv.phone.ui.shared.veraSheetLeaves

/** When a swiped card (billboard, Spotlight) changes, and when the player's pulled sheet goes */
class VeraSwipeRulesTest {
    private fun card(dx: Float, vx: Float) = veraCardStep(dx, vx, swipe = 100f, flick = 600f)

    @Test fun aCardPastTheLineChanges() {
        assertEquals(1, card(-100f, 0f))
        assertEquals(-1, card(100f, 0f))
        assertEquals(0, card(-99f, 0f))
        assertEquals(0, card(0f, -5000f))
    }

    @Test fun aShortThrowChangesIt() {
        assertEquals(1, card(-20f, -600f))
        assertEquals(-1, card(20f, 600f))
        assertEquals(0, card(-20f, -599f))
    }

    @Test fun aThrowBackUndoesIt() {
        assertEquals(0, card(-150f, 600f))
        assertEquals(0, card(150f, -600f))
        assertEquals(1, card(-150f, 599f))
    }

    @Test fun aCardStillLeavingTurnsRoundOnlyOnItsOwnSide() {
        assertEquals(100f, veraCardStart(null, 1, 700), 0f)
        assertEquals(-100f, veraCardStart(null, -1, 700), 0f)
        assertEquals(-80f, veraCardStart(-80f, -1, 700), 0f)
        // (two cards, two quick swipes the same way: the one that left to the left comes in from the right)
        assertEquals(100f, veraCardStart(-80f, 1, 700), 0f)
    }

    // (a short drag: moves 8 ms apart, as a finger sends them, 12 px each: 60 px at 1500 px/s to the left)
    private fun quickDrag(): VelocityTracker = VelocityTracker().apply {
        for (i in 0..5) addPosition(1_000L + i * 8L, Offset(500f - i * 12f, 300f))
    }

    @Test fun aShortDragThatStoppedBeforeLettingGoStaysPut() {
        // (still for 300 ms, no moves meanwhile, then lifted where it stopped)
        val v = veraLetGoSpeed(quickDrag(), 1_340L, Offset(440f, 300f))
        assertEquals(0f, v, 0f)
        assertEquals(0, veraCardStep(-60f, v, swipe = 100f, flick = 600f))
    }

    @Test fun aShortDragLetGoMovingIsAThrow() {
        val v = veraLetGoSpeed(quickDrag(), 1_048L, Offset(428f, 300f))
        assertTrue("speed $v", v < -1000f)
        assertEquals(1, veraCardStep(-72f, v, swipe = 100f, flick = 600f))
    }

    @Test fun theSheetGoesPulledFarOrThrownDown() {
        assertFalse(veraSheetLeaves(.4f, 0f, 600f))
        assertTrue(veraSheetLeaves(.41f, 0f, 600f))
        assertTrue(veraSheetLeaves(.05f, 600f, 600f))
        assertFalse(veraSheetLeaves(.9f, -600f, 600f))
    }
}
