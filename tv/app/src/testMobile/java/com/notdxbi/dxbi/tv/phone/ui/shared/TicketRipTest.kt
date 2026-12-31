package com.notdxbi.dxbi.tv.phone.ui.shared

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs

/** The numbers of a ticket's rip; the rules are proved in vera/proofs/TicketRipSpec.lean */
class TicketRipTest {
    private val w = 353f
    private val h = TicketRip.LEAST
    private val end = TicketRip.TEAR + TicketRip.LAND

    private fun kept(ms: Float, again: Boolean = false) = TicketRip.kept(ms, w, h, 12f, -180f, again)
    private fun net(p: TicketRip.Pose) = TicketRip.Net(TicketRip.STUB, 0f, w - TicketRip.STUB, h, h).apply { lay(p, 0f, 0f, 1f) }

    @Test fun theHolesFitEveryHeight() {
        assertEquals(11, TicketRip.holes(96f))
        var tall = TicketRip.LEAST
        while (tall < 420f) { // (a ticket grows with the size of the phone's text)
            val n = TicketRip.holes(tall)
            val first = TicketRip.holeY(0, tall)
            assertTrue("$tall", first - TicketRip.HOLE > TicketRip.NOTCH)
            assertEquals("$tall: as far from the bottom", first, tall - TicketRip.holeY(n - 1, tall), .01f)
            tall += 1.3f
        }
    }

    @Test fun aTicketAlwaysTearsTheSameWay() {
        val a = TicketRip.Tear(h, 3)
        val b = TicketRip.Tear(h, 3)
        a.bits.zip(b.bits).forEach { (x, y) -> assertArrayEquals(x.x, y.x, 0f) }
        assertTrue("another one another way", a.bits.zip(TicketRip.Tear(h, 4).bits).any { (x, y) -> !x.x.contentEquals(y.x) })
        // (close enough to the holes for the stub and the half you keep to be cut from it)
        for (seed in 0 until 60) for (bit in TicketRip.Tear(h, seed).bits) {
            assertTrue(bit.to > bit.from)
            assertTrue(bit.x.all { abs(it) < TicketArt.PAD - 1 })
        }
    }

    @Test fun itTearsHoleByHoleFasterAndFaster() {
        var was = -1f
        for (ms in 0..TicketRip.TEAR.toInt()) {
            val now = TicketRip.run(ms.toFloat())
            assertTrue(now >= was)
            was = now
        }
        assertEquals(0f, TicketRip.run(TicketRip.GIVE), 0f)
        assertEquals(1f, TicketRip.run(TicketRip.TEAR), 0f)
        val at = List(TicketRip.holes(h)) { TicketRip.passes(it, h) }
        val steps = at.zipWithNext { a, b -> b - a }
        assertTrue(steps.all { it > 0 })
        assertTrue(steps.zipWithNext().all { (a, b) -> b < a })
        assertTrue(at.first() > TicketRip.GIVE && at.last() < TicketRip.TEAR)
    }

    /** Frame by frame nothing jumps: not at the tap, not as it snaps, not as it comes to rest */
    @Test fun theHalfYouKeepNeverJumps() {
        var was = net(kept(0f)).at.copyOf()
        for (ms in 1..(end + 40).toInt()) {
            val now = net(kept(ms.toFloat())).at
            val most = now.indices.maxOf { abs(now[it] - was[it]) }
            assertTrue("$ms ms: $most dp in one", most < 3f)
            was = now.copyOf()
        }
    }

    @Test fun itStartsAndEndsLyingFlatWhereItShould() {
        for (again in listOf(false, true)) {
            val start = net(kept(0f, again))
            val rest = net(kept(end, again))
            for (i in 0 until TicketRip.POINTS) {
                val x = TicketRip.STUB + (w - TicketRip.STUB) * (i % (TicketRip.ACROSS + 1)) / TicketRip.ACROSS
                val y = start.y(i)
                assertEquals(x, start.at[i * 2], .02f)
                assertEquals(y, start.at[i * 2 + 1], .02f)
                assertEquals(x + 12, rest.at[i * 2], .02f)
                assertEquals(y - 180, rest.at[i * 2 + 1], .02f)
                assertEquals("its own colour", 1f, rest.light[i], .004f)
                assertEquals(0f, rest.high[i], .02f)
            }
        }
    }

    @Test fun theStubDropsOutOfSight() {
        val last = TicketRip.stub(TicketRip.TEAR + TicketRip.FALL - 1, w, h)!!
        assertTrue(last.fade < .01f)
        assertTrue("downwards", last.y > 60f)
        assertNull(TicketRip.stub(TicketRip.TEAR + TicketRip.FALL, w, h))
        // (held by nothing but the paper below the spot that tears: that part hasn't moved)
        val half = net(TicketRip.stub(TicketRip.GIVE, w, h)!!)
        assertEquals(h, half.at[(TicketRip.POINTS - 1) * 2 + 1], .02f)
        assertNotNull(TicketRip.stub(0f, w, h))
    }

    @Test fun theNameComesBeforeItIsThere() {
        assertEquals(0f, TicketRip.named(TicketRip.TEAR), 0f)
        assertEquals(1f, TicketRip.named(end), 0f)
        assertTrue("the words under it as it lands", TicketRip.WORDS_FROM > TicketRip.TEAR && TicketRip.WORDS_FROM < end)
        assertTrue("dark before that", TicketRip.DARK <= TicketRip.WORDS_FROM)
    }

    @Test fun theSpecksComeAsTheirHoleTearsAndGo() {
        val dust = TicketRip.Dust(h, 1)
        assertTrue(dust.at(TicketRip.GIVE - 1).isEmpty())
        assertTrue(dust.at(TicketRip.TEAR).isNotEmpty())
        assertTrue(dust.at(end).isEmpty())
    }
}
