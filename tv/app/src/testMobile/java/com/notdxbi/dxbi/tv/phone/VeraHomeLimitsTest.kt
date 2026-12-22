package com.notdxbi.dxbi.tv.phone

import com.notdxbi.dxbi.tv.phone.net.RulesSnapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Home rows made under other limits: "Rows made under other limits" in vera/proofs/HomeQuietSpec.lean */
class VeraHomeLimitsTest {
    private fun rules(kidsAge: Int = 0, adult: Boolean = false) =
        RulesSnapshot("a", "A", "", kidsAge, unlocked = false, canAllow = false, hidden = emptySet(), allowed = emptySet(), adultContent = adult)

    @Test fun aKidsProfileIsKnownWithoutItsRules() {
        assertEquals(VeraHomeLimits.KIDS, VeraHomeLimits.of(true, null))
        assertEquals(VeraHomeLimits.KIDS, VeraHomeLimits.of(false, rules(kidsAge = 7, adult = true)))
        assertNull(VeraHomeLimits.of(false, null))
        assertTrue(VeraHomeLimits.of(false, rules()) != VeraHomeLimits.of(false, rules(adult = true)))
    }

    @Test fun savedRowsStayUnderTheSameLimits() {
        val l = VeraHomeLimits()
        assertTrue(l.take("a", "18+"))
        assertFalse(l.seen("a", "18+"))
        assertEquals("18+", l.now("a"))
    }

    @Test fun savedRowsLeaveWhenTheLimitsTurnOutToBeOthers() {
        val l = VeraHomeLimits()
        assertTrue(l.take("a", "18+"))
        assertTrue(l.seen("a", "grown"))
        assertFalse(l.seen("a", "grown"))
        assertTrue(l.seen("a", VeraHomeLimits.KIDS))
    }

    @Test fun savedRowsReadAfterTheLimitsAreCheckedAgainstThem() {
        val l = VeraHomeLimits()
        assertFalse(l.seen("a", "grown"))
        assertFalse(l.take("a", "18+"))
        assertTrue(l.take("a", "grown"))
    }

    @Test fun anAnswerAskedForBeforeAChangeIsNotShownAfterIt() {
        val l = VeraHomeLimits()
        l.seen("a", "18+")
        val asked = l.now("a")
        assertTrue(l.holds("a", asked))
        l.seen("a", "grown")
        assertFalse(l.holds("a", asked))
        // (asked before anything was known: the page went by its own rules)
        assertTrue(l.holds("a", null))
    }

    @Test fun anotherProfileIsNoChange() {
        val l = VeraHomeLimits()
        l.seen("a", "18+")
        assertFalse(l.seen("b", "grown"))
        assertNull(l.now("a"))
        l.clear()
        assertNull(l.now("b"))
    }
}
