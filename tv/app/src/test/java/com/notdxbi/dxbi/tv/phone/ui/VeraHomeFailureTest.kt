package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.home.HomeFailure
import com.notdxbi.dxbi.tv.phone.ui.home.HomeFailure.WAIT_MS
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Home's "Couldn't reach your addons" rule: the same cases as vera/proofs/HomeFailureSpec.lean */
class VeraHomeFailureTest {
    private val bools = listOf(false, true)
    private val states = listOf(HomeFailure.start(1_000), HomeFailure.retry(5_000), HomeFailure.State(false, 0), HomeFailure.State(true, 0))

    @Test fun anythingLoadedNeverShowsTheMessage() {
        for (s in states) for (af in bools) for (now in listOf(0L, 10_000L, 100_000L)) assertFalse(HomeFailure.shows(s, now, af, anyLoaded = true))
    }

    @Test fun everyAddonFailedShowsItAtOnce() {
        assertTrue(HomeFailure.shows(HomeFailure.start(1_000), 1_000, allFailed = true, anyLoaded = false))
    }

    @Test fun fifteenSecondsWithNothingShowsIt() {
        val s = HomeFailure.start(1_000)
        assertFalse(HomeFailure.shows(s, 1_000 + WAIT_MS - 1, allFailed = false, anyLoaded = false))
        assertTrue(HomeFailure.shows(s, 1_000 + WAIT_MS, allFailed = false, anyLoaded = false))
    }

    @Test fun tryAgainHidesItAtOnceWhateverTheRowsSay() {
        for (af in bools) for (al in bools) assertFalse(HomeFailure.shows(HomeFailure.retry(7_000), 7_000, af, al))
    }

    @Test fun theOldFailureDoesNotBringItStraightBack() {
        val s = HomeFailure.retry(7_000)
        assertFalse(HomeFailure.shows(s, 7_000 + WAIT_MS - 1, allFailed = true, anyLoaded = false))
    }

    @Test fun aFreshAnswerThenAnotherFailureShowsIt() {
        val s = HomeFailure.observe(HomeFailure.retry(7_000), allFailed = false)
        assertTrue(HomeFailure.shows(s, 7_001, allFailed = true, anyLoaded = false))
    }

    @Test fun tryAgainThenFifteenSecondsShowsIt() {
        for (af in bools) assertTrue(HomeFailure.shows(HomeFailure.retry(7_000), 7_000 + WAIT_MS, af, anyLoaded = false))
    }

    @Test fun observingKeepsTheClockAndAnArmedRule() {
        for (s in states) for (af in bools) {
            assertEquals(s.since, HomeFailure.observe(s, af).since)
            if (s.armed) assertTrue(HomeFailure.observe(s, af).armed)
        }
    }

    @Test fun onceShownItStaysWhileNothingChanges() {
        for (s in states) for (af in bools) for (now in listOf(0L, 5_000L, 16_000L, 30_000L)) {
            if (HomeFailure.shows(s, now, af, false)) assertTrue(HomeFailure.shows(s, now + 60_000, af, false))
        }
    }
}
