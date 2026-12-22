package com.notdxbi.dxbi.tv.phone.ui.settings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VeraAvatarRetryTest {
    @Test
    fun backoffDoublesFromOneSecondAndCapsAtEight() {
        assertEquals(0L, VeraAvatarRetry.backoffMs(0))
        assertEquals(1_000L, VeraAvatarRetry.backoffMs(1))
        assertEquals(2_000L, VeraAvatarRetry.backoffMs(2))
        assertEquals(4_000L, VeraAvatarRetry.backoffMs(3))
        assertEquals(8_000L, VeraAvatarRetry.backoffMs(4))
        assertEquals(8_000L, VeraAvatarRetry.backoffMs(5))
        assertEquals(8_000L, VeraAvatarRetry.backoffMs(Int.MAX_VALUE))
    }

    @Test
    fun failuresWaitUntilAutoRetriesRunOutThenShowRetryMark() {
        var s = AvatarTileState()
        repeat(VeraAvatarRetry.MAX_AUTO) { i ->
            s = VeraAvatarRetry.failed(s)
            assertEquals(AvatarTilePhase.Waiting, s.phase)
            assertEquals(i + 1, s.failures)
            val before = s.attempt
            s = VeraAvatarRetry.retryDue(s)
            assertEquals(AvatarTilePhase.Loading, s.phase)
            assertEquals(before + 1, s.attempt)
        }
        s = VeraAvatarRetry.failed(s)
        assertEquals(AvatarTilePhase.Failed, s.phase)
        assertEquals(VeraAvatarRetry.MAX_AUTO + 1, s.failures)
        // (no more automatic tries once failed)
        assertEquals(s, VeraAvatarRetry.retryDue(s))
        assertEquals(s, VeraAvatarRetry.failed(s))
    }

    @Test
    fun tapOnFailedTileStartsOverWithNewAttempt() {
        val failed = AvatarTileState(AvatarTilePhase.Failed, failures = 5, attempt = 4)
        assertFalse(VeraAvatarRetry.tapPicks(failed))
        val again = VeraAvatarRetry.tapped(failed)
        assertEquals(AvatarTileState(AvatarTilePhase.Loading, failures = 0, attempt = 5), again)
        assertTrue(VeraAvatarRetry.tapPicks(again))
    }

    @Test
    fun tapOnOtherPhasesPicksAndChangesNothing() {
        for (phase in listOf(AvatarTilePhase.Loading, AvatarTilePhase.Shown, AvatarTilePhase.Waiting)) {
            val s = AvatarTileState(phase, failures = 1, attempt = 2)
            assertTrue(VeraAvatarRetry.tapPicks(s))
            assertEquals(s, VeraAvatarRetry.tapped(s))
        }
    }

    @Test
    fun loadedClearsFailuresAndIgnoresLateFailure() {
        val shown = VeraAvatarRetry.loaded(AvatarTileState(AvatarTilePhase.Loading, failures = 3, attempt = 3))
        assertEquals(AvatarTilePhase.Shown, shown.phase)
        assertEquals(0, shown.failures)
        assertEquals(shown, VeraAvatarRetry.failed(shown))
    }

    @Test
    fun pacerSpacesStartsAcrossTiles() {
        val p = VeraAvatarPacer(spacingMs = 125L)
        assertEquals(1_000L, p.reserve(now = 0L, earliest = 1_000L))
        assertEquals(1_125L, p.reserve(now = 0L, earliest = 1_000L))
        assertEquals(1_250L, p.reserve(now = 10L, earliest = 500L))
        // (a later wait or clock is kept as it is)
        assertEquals(5_000L, p.reserve(now = 5_000L, earliest = 0L))
        assertEquals(9_000L, p.reserve(now = 5_000L, earliest = 9_000L))
    }
}
