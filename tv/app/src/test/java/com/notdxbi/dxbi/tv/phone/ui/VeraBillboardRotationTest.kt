package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.home.BillboardRotation
import com.notdxbi.dxbi.tv.phone.ui.home.billboardHeldStill
import com.notdxbi.dxbi.tv.phone.ui.home.billboardPage
import com.notdxbi.dxbi.tv.phone.ui.home.billboardStill
import com.notdxbi.dxbi.tv.phone.ui.home.billboardToggleTransition
import com.notdxbi.dxbi.tv.phone.ui.home.billboardTurnWait
import com.notdxbi.dxbi.tv.phone.ui.home.billboardTurns
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Home's billboard stops turning for screen readers, focus and the viewer's own Pause (UX audit #1, WCAG 2.2.2) */
class VeraBillboardRotationTest {
    private fun turns(
        choice: BillboardRotation = BillboardRotation.Auto,
        talkBack: Boolean = false,
        focused: Boolean = false,
        covered: Boolean = false,
        calm: Boolean = false,
    ) = billboardTurns(choice, talkBack, focused, covered, calm)

    @Test
    fun turnsByDefaultWithNothingInTheWay() = assertTrue(turns())

    @Test
    fun touchExplorationStopsItUnlessResumed() {
        assertFalse(turns(talkBack = true))
        assertTrue("Resume overrides the screen reader default", turns(BillboardRotation.Playing, talkBack = true))
    }

    @Test
    fun focusAlwaysStopsIt() {
        for (choice in BillboardRotation.entries) {
            assertFalse(turns(choice, focused = true))
            assertFalse(turns(choice, talkBack = true, focused = true))
        }
    }

    @Test
    fun pauseStopsItWithoutAScreenReader() = assertFalse(turns(BillboardRotation.Paused))

    @Test
    fun coveredOrCalmStopsItWhateverTheChoice() {
        for (choice in BillboardRotation.entries) {
            assertFalse(turns(choice, covered = true))
            assertFalse(turns(choice, calm = true))
        }
    }

    /** The button, its menu and TalkBack's action share one path: still → Resume (Playing), turning → Pause */
    private fun toggle(choice: BillboardRotation, talkBack: Boolean, intervalZero: Boolean = false, sessionResume: Boolean = false, liveSeconds: Int = 9) =
        billboardToggleTransition(billboardStill(billboardHeldStill(choice, talkBack), intervalZero, sessionResume), liveSeconds)

    @Test
    fun theActionFlipsWhatTheViewerHears() {
        // (TalkBack on, nothing chosen: it's still, so the action offered is Resume)
        assertTrue(billboardHeldStill(BillboardRotation.Auto, touchExploration = true))
        assertEquals(BillboardRotation.Playing, toggle(BillboardRotation.Auto, talkBack = true).choice)
        assertEquals(BillboardRotation.Paused, toggle(BillboardRotation.Playing, talkBack = true).choice)
        assertEquals(BillboardRotation.Paused, toggle(BillboardRotation.Auto, talkBack = false).choice)
        assertEquals(BillboardRotation.Playing, toggle(BillboardRotation.Paused, talkBack = false).choice)
        // (a Resume after Pause turns it again)
        assertTrue(billboardTurns(toggle(BillboardRotation.Paused, talkBack = true).choice, true, false, false, false))
    }

    @Test
    fun dontRotateIsStillUntilResumedThisVisit() {
        assertTrue(billboardStill(heldStill = false, intervalZero = true, sessionResume = false))
        assertFalse(billboardStill(heldStill = false, intervalZero = true, sessionResume = true))
        // (Resume with the setting at 0: turns for this visit, Settings untouched, and the notice says so)
        val r = toggle(BillboardRotation.Auto, talkBack = false, intervalZero = true, liveSeconds = 0)
        assertEquals(BillboardRotation.Playing, r.choice)
        assertTrue(r.sessionResume)
        assertTrue(r.showSessionResumeNotice)
    }

    /** vera/proofs/BillboardTurnSpec.lean: a wait above 0, or no timer at all */
    @Test
    fun waitsARealTimeOrNotAtAll() {
        assertEquals(14, billboardTurnWait(turns = true, slideCount = 5, rawSeconds = 14, sessionResume = false, lastPositiveSeconds = 0))
        // ("Don't rotate": nothing to wake for, until it's resumed for this visit)
        assertNull(billboardTurnWait(true, 5, 0, false, 14))
        assertEquals(14, billboardTurnWait(true, 5, 0, true, 14))
        assertEquals(9, billboardTurnWait(true, 5, 0, true, 0))
        // (held still, or nothing to turn to)
        assertNull(billboardTurnWait(false, 5, 14, false, 14))
        assertNull(billboardTurnWait(true, 1, 14, false, 14))
        assertNull(billboardTurnWait(true, 0, 14, true, 14))
        for (turns in listOf(true, false)) for (slides in 0..3) for (raw in -1..2) for (resume in listOf(true, false)) for (last in 0..2)
            billboardTurnWait(turns, slides, raw, resume, last)?.let { assertTrue(it > 0) }
    }

    @Test
    fun pageIsOneBasedAndHiddenWhenThereIsNoPlace() {
        assertEquals(2, billboardPage(1, 5))
        assertEquals(5, billboardPage(4, 5))
        assertNull(billboardPage(0, 1))
        assertNull(billboardPage(-1, 5))
        assertNull(billboardPage(5, 5))
    }
}
