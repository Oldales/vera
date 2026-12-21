package com.notdxbi.dxbi.tv.phone.ui

import org.junit.Assert.*
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.ui.detail.Rating
import com.notdxbi.dxbi.tv.phone.ui.detail.RatingVisit
import com.notdxbi.dxbi.tv.phone.ui.detail.Thumb

class RatingVisitTest {
    private val calls = mutableListOf<String>()
    private fun visit(initial: Rating = Rating(null, 0)) = RatingVisit { kind, done ->
        calls.add(kind)
        done(if (kind == "rating") initial else Rating(Thumb.entries.find { it.signal == kind }, 0))
    }.apply { read() }

    @Test fun onlyUnratedCompletedTitlesWithinLimit() {
        for (rated in listOf(null, Thumb.Up, Thumb.Down)) for (count in 0..3) {
            val state = visit(Rating(rated, count))
            state.offer(false)
            assertFalse(state.showing)
            state.offer(true)
            assertEquals(rated == null && count < 3, state.showing)
        }
    }

    @Test fun ignoredOncePerVisit() {
        val state = visit()
        state.offer(true)
        state.close()
        state.close()
        state.offer(true)
        assertFalse(state.showing)
        assertEquals(listOf("rating", "ratingIgnored"), calls)
    }

    @Test fun manualMarkReopensWithNoEpisodeHistoryEvenAfterScrollOrThreeIgnores() {
        val state = visit(Rating(null, 3))
        state.offer(false)
        state.close()
        state.markWatched(true)
        assertTrue(state.pending)
        state.reveal()
        assertTrue(state.showing)
        state.close()
        assertEquals(listOf("rating"), calls)
    }

    @Test fun markReplaysAnOpenOfferAndUnmarkWinsOverStaleWatchedEpisodes() {
        val state = visit()
        state.offer(true)
        state.markWatched(true)
        assertFalse(state.showing)
        state.offer(true)
        assertFalse(state.showing)
        state.reveal()
        assertTrue(state.showing)
        state.markWatched(false)
        state.offer(true)
        state.reveal()
        assertFalse(state.showing)
        assertEquals(listOf("rating"), calls)
    }

    @Test fun savedChoiceCanBeChangedWithoutMarkingItAgain() {
        val state = visit(Rating(Thumb.Up, 0))
        state.markWatched(true)
        state.reveal()
        assertTrue(state.showing)
        assertNull(state.confirming)
        assertEquals(Thumb.Up, state.saved?.choice)
        state.choose(Thumb.Down, true)
        assertEquals(Thumb.Down, state.confirming)
        state.markWatched(false)
        assertNull(state.confirming)
        assertEquals(Thumb.Down, state.saved?.choice)
        assertEquals(listOf("rating", "dislike"), calls)
    }

    @Test fun delayedReadCannotReopenAfterUnmarkOrDismiss() {
        for (cancel in listOf("unmark", "scroll", "none")) {
            lateinit var reply: (Rating?) -> Unit
            val state = RatingVisit { _, done -> reply = done }
            state.read()
            state.markWatched(true)
            state.reveal()
            assertFalse(state.showing)
            if (cancel == "unmark") state.markWatched(false)
            if (cancel == "scroll") state.close()
            reply(Rating(null, 0))
            state.reveal()
            assertEquals(cancel == "none", state.showing)
        }
    }

    @Test fun moreCanRateChangeAndClearBeforeWatching() {
        val state = visit()
        state.choose(Thumb.Up, false)
        state.choose(Thumb.Down, false)
        state.choose(Thumb.Down, false)
        state.offer(true)
        assertNull(state.saved?.choice)
        assertFalse(state.showing)
        assertEquals(listOf("rating", "like", "dislike", "clearDislike"), calls)
    }

    @Test fun undoRestoresBothAndDoesNotCountAsIgnored() {
        for (thumb in Thumb.entries) {
            val state = visit()
            state.offer(true)
            state.choose(thumb, true)
            state.choose(Thumb.entries.first { it != thumb }, true)
            assertEquals(thumb, state.confirming)
            state.choose(thumb, true)
            assertTrue(state.showing)
            assertNull(state.confirming)
            assertNull(state.saved?.choice)
            state.close()
            assertEquals(listOf("rating", thumb.signal, thumb.undo), calls.takeLast(3))
        }
    }

    @Test fun lateUndoIsAbsorbedUntilTheGuardExpires() {
        for (thumb in Thumb.entries) {
            val state = visit()
            assertFalse(state.closing)
            state.offer(true)
            state.choose(thumb, true)
            state.close()
            state.close() // A simultaneous scroll must not drop the guard.
            assertTrue(state.closing)
            assertFalse(state.showing)
            state.choose(thumb, true)
            assertEquals(thumb, state.saved?.choice)
            state.finishClose()
            assertFalse(state.closing)
            assertEquals(listOf("rating", thumb.signal), calls.takeLast(2))
        }
    }

    @Test fun lateGuardExpiryCannotCloseAReopenedPrompt() {
        val state = visit()
        state.offer(true)
        state.close()
        state.markWatched(true)
        state.finishClose()
        state.reveal()
        state.finishClose()
        assertTrue(state.showing)
        assertFalse(state.closing)
    }

    @Test fun closedBarIsInertButEditorCanChangeOrClear() {
        val state = visit()
        state.offer(true)
        state.choose(Thumb.Down, true)
        state.close()
        state.choose(Thumb.Down, true)
        assertEquals(Thumb.Down, state.saved?.choice)
        state.choose(Thumb.Up, false)
        assertEquals(Thumb.Up, state.saved?.choice)
        state.choose(Thumb.Up, false)
        assertNull(state.saved?.choice)
        assertFalse(state.showing)
    }

    @Test fun writeAfterLeavingDoesNotReopenPrompt() {
        lateinit var finish: (Rating?) -> Unit
        val state = RatingVisit { _, done -> finish = done }
        state.read()
        finish(Rating(null, 0))
        state.offer(true)
        state.choose(Thumb.Up, true)
        state.close()
        finish(Rating(Thumb.Up, 0))
        assertFalse(state.showing)
        assertNull(state.confirming)
        assertEquals(Thumb.Up, state.saved?.choice)
    }

    @Test fun failedWriteNeverConfirms() {
        val state = RatingVisit { kind, done -> done(if (kind == "rating") Rating(null, 0) else null) }
        state.read()
        state.offer(true)
        state.choose(Thumb.Down, true)
        assertTrue(state.failed)
        assertNull(state.confirming)
        assertNull(state.saved?.choice)
    }
}
