package com.notdxbi.dxbi.tv.phone.ui.shared

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

/** The numbers of a poster growing into its page and back; the rules are proved in vera/proofs/TitleFlightSpec.lean */
class TitleFlightTest {
    private val poster = FlightSlot(128f, 384f, 104f, 156f, 8f)
    private fun flight() = TitleFlight(360f, 800f)
    private operator fun TitleFlight.get(v: FlightValue) = at[v]

    /** [ms] in frames of 8 */
    private fun TitleFlight.run(ms: Int, each: () -> Unit = {}) {
        repeat(ms / 8) { step(8f); each() }
    }

    private fun opened(ready: Boolean = true) = flight().apply {
        open(poster, calm = false)
        if (ready) pictureReady()
        run(480)
    }

    private fun assertFull(f: TitleFlight) {
        assertEquals(FlightPhase.Rest, f.phase)
        assertEquals(0f, f[FlightValue.X], 0f)
        assertEquals(0f, f[FlightValue.Y], 0f)
        assertEquals(360f, f[FlightValue.W], 0f)
        assertEquals(800f / 360f, f[FlightValue.K], 1e-5f)
        assertEquals(0f, f[FlightValue.R], 0f)
        assertEquals(1f, f[FlightValue.Card], 0f)
        assertEquals(1f, f[FlightValue.Facts], 0f)
        assertEquals(0f, f[FlightValue.Tab], 0f)
    }

    private fun assertHome(f: TitleFlight) {
        assertEquals(FlightPhase.Landed, f.phase)
        assertEquals(poster.x, f[FlightValue.X], .5f)
        assertEquals(poster.y, f[FlightValue.Y], .5f)
        assertEquals(poster.w, f[FlightValue.W], .5f)
        assertEquals(0f, f[FlightValue.Card], 0f)
        assertEquals(1f, f[FlightValue.Tab], 0f)
    }

    @Test fun startsExactlyOnThePoster() {
        val f = flight()
        f.open(poster, calm = false)
        assertEquals(poster.x, f[FlightValue.X], 0f)
        assertEquals(poster.y, f[FlightValue.Y], 0f)
        assertEquals(poster.w, f[FlightValue.W], 0f)
        assertEquals(1.5f, f[FlightValue.K], 0f)
        assertEquals(1f, f[FlightValue.Poster], 0f)
        assertEquals(0f, f[FlightValue.Dim], 0f)
        assertEquals(1f, f[FlightValue.Tab], 0f)
    }

    @Test fun coversTheScreenAfter256Ms() {
        val f = flight()
        f.open(poster, calm = false)
        f.pictureReady()
        f.run(248)
        assertEquals(FlightPhase.Opening, f.phase)
        f.run(8)
        assertFull(f)
        f.run(200)
        assertEquals(0f, f[FlightValue.Poster], 0f)
        assertEquals(1f, f[FlightValue.Logo], 0f)
    }

    @Test fun thePosterStandsInWhileThePictureIsLate() {
        val f = opened(ready = false)
        assertFull(f)
        assertEquals(1f, f[FlightValue.Poster], 0f)
        f.pictureReady()
        f.run(80)
        assertEquals(.5f, f[FlightValue.Poster], .01f)
        f.run(88)
        assertEquals(0f, f[FlightValue.Poster], 0f)
        assertEquals(1f, f[FlightValue.Logo], 0f)
    }

    @Test fun theNameDoesNotWaitForThePicture() {
        val late = flight()
        val quick = flight()
        late.open(poster, calm = false)
        quick.open(poster, calm = false)
        quick.pictureReady()
        repeat(272 / 8) {
            late.step(8f)
            quick.step(8f)
            assertEquals(quick[FlightValue.Logo], late[FlightValue.Logo], 0f)
        }
        assertEquals(1f, late[FlightValue.Logo], 0f)
        assertEquals(1f, late[FlightValue.Poster], 0f)
        // Nor does it start again once the picture comes
        late.pictureReady()
        late.step(8f)
        assertEquals(1f, late[FlightValue.Logo], 0f)
        // With Remove animations on it is there from the first frame
        val calm = flight()
        calm.open(poster, calm = true)
        assertEquals(1f, calm[FlightValue.Logo], 0f)
    }

    @Test fun backLandsOnThePoster() {
        val f = opened()
        f.beginClose(calm = false)
        f.fly(poster)
        f.run(200)
        assertEquals(FlightPhase.Closing, f.phase)
        f.run(8)
        assertHome(f)
    }

    @Test fun closingWaitsUntilItKnowsWhereTo() {
        val f = opened()
        f.beginClose(calm = false)
        f.run(80)
        assertEquals(FlightPhase.Closing, f.phase)
        assertEquals(360f, f[FlightValue.W], 0f)
        assertEquals(0f, f[FlightValue.Facts], 0f)
    }

    @Test fun withoutAPosterItShrinksALittleAndFades() {
        val f = opened()
        f.beginClose(calm = false)
        f.fly(null)
        f.run(152)
        assertTrue(f[FlightValue.W] in 360f * .92f..360f)
        assertFalse(f.catches(180f, 400f))
        f.run(16)
        assertEquals(FlightPhase.Landed, f.phase)
    }

    @Test fun backCanInterruptTheOpening() {
        val f = flight()
        f.open(poster, calm = false)
        f.run(96)
        val w = f[FlightValue.W]
        f.beginClose(calm = false)
        f.fly(poster)
        f.step(1f)
        assertTrue(abs(f[FlightValue.W] - w) < 12f)
        f.run(216)
        assertHome(f)
    }

    @Test fun thePageMovesBeforeItShrinks() {
        val f = opened()
        f.grab(180f, 300f, side = false, time = 0)
        f.hold(180f, 350f, 16)
        assertEquals(360f, f[FlightValue.W], 0f)
        assertEquals(50f, f[FlightValue.Y], .001f)
        assertEquals(28f, f[FlightValue.R], .001f)
        f.hold(180f, 500f, 32)
        assertTrue(f[FlightValue.W] < 360f)
        // (the point held stays under the finger)
        val size = f[FlightValue.W] / 360f
        assertEquals(500f, f[FlightValue.Y] + 300f * size, .01f)
    }

    @Test fun fullSizeDoesNotSlideSideways() {
        val f = opened()
        f.grab(180f, 300f, side = false, time = 0)
        f.hold(260f, 350f, 16)
        assertEquals(0f, f[FlightValue.X], .001f)
    }

    @Test fun pullSizeStaysBetween58PercentAndFull() {
        var before = 1f
        for (d in -50..2000) {
            val s = TitlePull.size(d.toFloat())
            assertTrue(s in .58f..1f)
            assertTrue(s <= before + 1e-6f)
            before = s
        }
        assertEquals(1f, TitlePull.size(TitlePull.START), 0f)
        for (d in 60..300 step 20) assertEquals(d.toFloat(), TitlePull.pulled(TitlePull.size(d.toFloat())), .5f)
    }

    @Test fun aLongPullOrAFlickLeaves() {
        assertFalse(TitlePull.leaves(100f, 0f))
        assertTrue(TitlePull.leaves(111f, 0f))
        assertTrue(TitlePull.leaves(40f, .3f))
        assertFalse(TitlePull.leaves(150f, -.3f))
    }

    @Test fun comesBackWithoutPassingFull() {
        val f = opened()
        f.grab(180f, 300f, side = false, time = 0)
        f.hold(180f, 380f, 16)
        f.comeBack(calm = false, speed = 0f to -5f)
        f.run(600) {
            assertTrue(f[FlightValue.Y] >= 0f)
            assertTrue(f[FlightValue.W] <= 360f + 1e-3f)
        }
        assertFull(f)
    }

    @Test fun leavingByHandCarriesTheFingersSpeedHome() {
        val f = opened()
        f.grab(180f, 300f, side = false, time = 0)
        f.hold(180f, 440f, 100)
        val y = f[FlightValue.Y]
        f.beginClose(calm = false)
        f.fly(poster, 0f to 1.5f)
        f.step(8f)
        assertTrue(f[FlightValue.Y] > y)
        f.run(1200)
        assertHome(f)
    }

    @Test fun caughtOnItsWayHomeItCanBePushedBack() {
        val f = opened()
        f.beginClose(calm = false)
        f.fly(poster)
        f.run(64)
        val x = f[FlightValue.X] + 40f
        val y = f[FlightValue.Y] + 40f
        val w = f[FlightValue.W]
        assertTrue(w > 130f && f.catches(x, y))
        f.grab(x, y, side = false, time = 0)
        f.hold(x, y + 1f, 8)
        assertEquals(w, f[FlightValue.W], 6f)
        f.hold(x, y - 200f, 100)
        assertFalse(f.leaves(-1f))
        f.comeBack(calm = false)
        f.run(800)
        assertFull(f)
        assertEquals(0f, f[FlightValue.Poster], 0f)
        assertEquals(1f, f[FlightValue.Logo], 0f)
    }

    @Test fun caughtWhileThePictureIsLateThePosterStays() {
        val f = opened(ready = false)
        f.beginClose(calm = false)
        f.fly(poster)
        f.run(40)
        f.grab(180f, 400f, side = false, time = 0)
        f.comeBack(calm = false)
        f.run(800)
        assertFull(f)
        assertEquals(1f, f[FlightValue.Poster], 0f)
        assertEquals(1f, f[FlightValue.Logo], 0f)
    }

    @Test fun androidsBackSwipeKeepsThePageNearFull() {
        val f = opened()
        f.grab(2f, 400f, side = true, time = 0)
        f.hold(400f, 400f, 100)
        assertEquals(360f * .84f, f[FlightValue.W], .01f)
        val right = f[FlightValue.X]
        f.hold(-300f, 400f, 120)
        // (from the right edge it leans the other way)
        assertTrue(f[FlightValue.X] < right)
    }

    @Test fun reducedMotionOnlyFades() {
        val f = flight()
        f.open(poster, calm = true)
        // (the page is there at once; only its picture fades in)
        assertEquals(1f, f[FlightValue.Card], 0f)
        f.run(128) { assertEquals(360f, f[FlightValue.W], 0f) }
        assertFull(f)
        f.beginClose(calm = true)
        f.fly(poster)
        f.run(112) { assertEquals(360f, f[FlightValue.W], 0f) }
        f.run(8)
        assertEquals(FlightPhase.Landed, f.phase)
    }

    @Test fun cutShortItIsGone() {
        val f = opened()
        f.beginClose(calm = false)
        f.fly(poster)
        f.run(40)
        f.cut()
        assertEquals(FlightPhase.Landed, f.phase)
        f.run(400)
        assertEquals(FlightPhase.Landed, f.phase)
        f.grab(180f, 400f, side = false, time = 0)
        assertEquals(FlightPhase.Landed, f.phase)
    }

    @Test fun aSmallOrFadingPageCoversItsPlaceButIsntCaught() {
        val f = opened()
        f.beginClose(calm = false)
        f.fly(poster)
        f.run(200)
        assertTrue(f[FlightValue.W] <= 130f)
        val x = f[FlightValue.X] + f[FlightValue.W] / 2f
        val y = f[FlightValue.Y] + f[FlightValue.W]
        // (a touch here must not reach the page's buttons, one beside it is the screen's under it)
        assertFalse(f.catches(x, y))
        assertTrue(f.covers(x, y))
        assertFalse(f.covers(f[FlightValue.X] - 4f, y))
        assertFalse(f.covers(x, f[FlightValue.Y] + f[FlightValue.W] * f[FlightValue.K] + 4f))

        val gone = opened()
        gone.beginClose(calm = false)
        gone.fly(null)
        gone.run(48)
        assertFalse(gone.catches(180f, 500f))
        assertTrue(gone.covers(180f, 500f))
    }

    @Test fun aPageCoveredWhileItLeftIsWholeAgain() {
        val f = opened()
        f.stay()
        assertFull(f)
        f.beginClose(calm = false)
        f.fly(poster)
        f.run(40)
        f.stay()
        assertEquals(FlightPhase.Closing, f.phase)
        f.run(168)
        assertEquals(FlightPhase.Landed, f.phase)
        f.stay()
        assertFull(f)
        assertEquals(0f, f[FlightValue.Poster], 0f)
        assertEquals(1f, f[FlightValue.Logo], 0f)
        f.run(400)
        assertFull(f)
    }

    @Test fun aPageTakenOffWhileItOpensIsAtRestAtOnce() {
        val f = flight()
        f.open(poster, calm = false)
        f.run(48)
        assertEquals(FlightPhase.Opening, f.phase)
        f.stay()
        assertFull(f)
        assertEquals(0f, f[FlightValue.Poster], 0f)
        f.run(400)
        assertFull(f)
    }

    @Test fun aPageTakenOffSaysSoBeforeTheNextFrame() {
        val f = opened()
        f.grab(200f, 100f, side = false, time = 0)
        f.hold(200f, 160f, 16)
        f.comeBack(calm = false)
        val page = VeraTitlePage(f)
        assertEquals(FlightPhase.Opening, page.phase)
        page.rests()
        assertEquals(FlightPhase.Rest, page.phase)
        assertFull(f)
    }

    @Test fun aBackWithNoPlaceTakesHoldOfNothing() {
        val f = opened()
        f.grab(Float.NaN, Float.NaN, side = true, time = 0)
        assertFull(f)
        f.grab(180f, 300f, side = false, time = 0)
        f.hold(180f, 400f, 16)
        val y = f[FlightValue.Y]
        f.hold(Float.NaN, Float.POSITIVE_INFINITY, 32)
        assertEquals(y, f[FlightValue.Y], 0f)
        assertTrue(f.speed(32).second.isFinite())
    }

    @Test fun aSpeedThatIsNoNumberStillLands() {
        val f = opened()
        f.grab(180f, 300f, side = false, time = 0)
        f.hold(180f, 440f, 100)
        f.beginClose(calm = false)
        f.fly(poster, Float.NaN to Float.NaN)
        f.run(1200)
        assertHome(f)

        val back = opened()
        back.grab(180f, 300f, side = false, time = 0)
        back.hold(180f, 380f, 16)
        back.comeBack(calm = false, speed = Float.NaN to Float.POSITIVE_INFINITY)
        back.run(800)
        assertFull(back)
    }

    @Test fun aFingerThatStoppedHasNoSpeed() {
        val t = FlightTrail()
        for (i in 0..10) t.add(0f, i * 10f, i * 10L)
        assertEquals(1f, t.speed(100).second, .05f)
        assertEquals(0f, t.speed(300).second, 0f)
        t.add(0f, 100f, 300)
        assertEquals(0f, t.speed(300).second, 0f)
    }

    @Test fun aLateLiftStillHasItsSpeed() {
        val t = FlightTrail()
        t.add(0f, 0f, 0)
        t.add(0f, 40f, 100)
        // (one long frame: the lift is all that's in the last 80 ms)
        t.add(0f, 80f, 194)
        assertEquals(40f / 94f, t.speed(194).second, .001f)
    }
}
