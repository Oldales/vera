package com.notdxbi.dxbi.tv.phone.net

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same cases as vera/proofs/AheadBudgetSpec.lean, and its rules over many random hours */
class VeraAheadBudgetTest {
    private val s = 1_000L
    private val host = "addon.example"

    @Test fun fourInAMinuteThenRoomAgain() {
        val b = VeraAheadBudget()
        for (t in 101..104) assertTrue(b.take(host, "k$t", t * s))
        assertFalse(b.take(host, "k5", 105 * s))
        assertTrue("another server has its own", b.take("other.example", "k5", 105 * s))
        assertTrue(b.take(host, "k6", 161 * s))
    }

    @Test fun thePagesOwnRequestsCountButAreNeverRefused() {
        val b = VeraAheadBudget()
        repeat(4) { b.asked(host, 100 * s) }
        assertFalse(b.take(host, "k", 101 * s))
        assertTrue(b.take(host, "k", 160 * s))
    }

    @Test fun quietAfterTooManyRequests() {
        val b = VeraAheadBudget()
        b.busy(host, null, 100 * s)
        assertFalse(b.take(host, "k", 699 * s))
        assertTrue(b.take(host, "k", 700 * s))
        b.busy(host, 1_800, 1_000 * s)
        b.busy(host, 5, 1_001 * s) // (a shorter wait doesn't cut it)
        assertFalse(b.take(host, "l", 2_799 * s))
        assertTrue(b.take(host, "l", 2_800 * s))
        b.busy(host, Long.MAX_VALUE, 3_000 * s)
        assertTrue(b.take(host, "m", 3_000 * s + VeraAheadBudget.BUSY_MOST_MS))
    }

    @Test fun theSameTitleIsNotSearchedAgainForTenMinutes() {
        val b = VeraAheadBudget()
        assertTrue(b.take(host, "k", 0))
        assertFalse(b.take(host, "k", VeraAheadBudget.AGAIN_MS - 1))
        assertTrue(b.take(host, "k", VeraAheadBudget.AGAIN_MS))
    }

    @Test fun neverOverTheLimits() {
        val random = java.util.Random(11)
        repeat(50) { round ->
            val b = VeraAheadBudget()
            val early = ArrayList<Long>()
            var now = 0L
            repeat(2_000) { i ->
                now += random.nextInt(20_000)
                when (random.nextInt(20)) {
                    0 -> b.asked(host, now)
                    else -> if (b.take(host, "$round-$i", now)) early += now
                }
                for (l in VeraAheadBudget.LIMITS) assertTrue(early.count { now - it < l.windowMs } <= l.most)
            }
            assertTrue("it does search", early.size > 20)
        }
        assertEquals(listOf(4, 20), VeraAheadBudget.LIMITS.map { it.most })
    }
}
