package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.ui.detail.DetailAction
import com.notdxbi.dxbi.tv.phone.ui.detail.DetailActions
import com.notdxbi.dxbi.tv.phone.ui.detail.DetailAnswer
import com.notdxbi.dxbi.tv.phone.ui.detail.DetailAnswer.Src
import com.notdxbi.dxbi.tv.phone.ui.detail.DetailPlayGate
import com.notdxbi.dxbi.tv.phone.ui.detail.DetailTimeoutRetry
import com.notdxbi.dxbi.tv.phone.ui.detail.MoreRow
import com.notdxbi.dxbi.tv.phone.ui.detail.MoreSheetRows
import com.notdxbi.dxbi.tv.phone.ui.detail.RatingsReveal
import com.notdxbi.dxbi.tv.phone.ui.detail.runDetailFailedRetry
import com.notdxbi.dxbi.tv.phone.ui.home.HomeFailure
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Main quest phase 3: the title page's failure rule (the theorems of vera/proofs/DetailAnswerSpec.lean), its
 *  second button, the four circles, the More sheet's rows and the ratings reveal */
class VeraDetailAnswerTest {
    @Test fun aSavedPageWhoseNewerAnswerFailedIsAskedForAgain() {
        for (own in DetailAnswer.Src.values()) {
            assertTrue(DetailAnswer.asks(same = true, stale = true, own = own))
            assertTrue(DetailAnswer.asks(same = false, stale = false, own = own))
            assertEquals(own != DetailAnswer.Src.Ready, DetailAnswer.asks(same = true, stale = false, own = own))
            // (and it stays up meanwhile)
            for (b in listOf(true, false)) assertFalse(DetailAnswer.failLayout(own, DetailAnswer.Src.Ready, retrying = true, fresh = b, waited = !b))
        }
    }

    private val srcs = Src.values().toList()
    private val bools = listOf(false, true)

    // ---- #24: DetailAnswerSpec.lean ----

    @Test fun coreReadyNeverFails() {
        for (own in srcs) for (w in bools) assertFalse(DetailAnswer.shows(Src.Ready, own, w))
    }

    @Test fun ownReadyNeverFails() {
        for (core in srcs) for (w in bools) assertFalse(DetailAnswer.shows(core, Src.Ready, w))
    }

    @Test fun bothFailedShowsAtOnce() {
        assertTrue(DetailAnswer.shows(Src.Failed, Src.Failed, waited = false))
        assertTrue(DetailAnswer.shows(Src.Failed, Src.Failed, waited = true))
    }

    @Test fun bothAskingNeverFails() {
        for (w in bools) assertFalse(DetailAnswer.shows(Src.Asking, Src.Asking, w))
    }

    @Test fun oneFailureWaitsThenShows() {
        assertFalse(DetailAnswer.shows(Src.Failed, Src.Asking, waited = false))
        assertFalse(DetailAnswer.shows(Src.Asking, Src.Failed, waited = false))
        assertTrue(DetailAnswer.shows(Src.Failed, Src.Asking, waited = true))
        assertTrue(DetailAnswer.shows(Src.Asking, Src.Failed, waited = true))
    }

    @Test fun retryHidesAtOnce() {
        // (Try again: both sources asking again, the wait started over)
        assertFalse(DetailAnswer.shows(DetailAnswer.src(Load.Loading), DetailAnswer.src(null), waited = false))
    }

    @Test fun refetchKeepsTheFailureLayoutUntilTheNewAnswer() {
        // (no Play pill or action row flashes while Try again asks both sources again)
        for (core in srcs - Src.Ready) for (own in srcs - Src.Ready) for (f in bools)
            assertTrue("$core/$own fresh=$f", DetailAnswer.failLayout(core, own, retrying = true, fresh = f, waited = false))
    }

    @Test fun readyEndsTheHoldAndTheFailureLayout() {
        for (s in srcs) for (f in bools) for (w in bools) {
            assertFalse(DetailAnswer.retryHolds(Src.Ready, s, f, w))
            assertFalse(DetailAnswer.retryHolds(s, Src.Ready, f, w))
            for (r in bools) {
                assertFalse(DetailAnswer.failLayout(Src.Ready, s, r, f, w))
                assertFalse(DetailAnswer.failLayout(s, Src.Ready, r, f, w))
            }
        }
    }

    @Test fun freshDoubleFailureEndsTheHoldWithTheBlockBack() {
        assertFalse(DetailAnswer.retryHolds(Src.Failed, Src.Failed, fresh = true, waited = false))
        assertTrue(DetailAnswer.shows(Src.Failed, Src.Failed, waited = false))
        // (the old failures, before either source was asked again, keep holding)
        assertTrue(DetailAnswer.retryHolds(Src.Failed, Src.Failed, fresh = false, waited = false))
    }

    @Test fun theWaitEndsTheHold() {
        for (core in srcs) for (own in srcs) for (f in bools) assertFalse(DetailAnswer.retryHolds(core, own, f, waited = true))
        // (both still asking after the wait: the ordinary loading page, as on a first open)
        assertFalse(DetailAnswer.failLayout(Src.Asking, Src.Asking, retrying = true, fresh = true, waited = true))
    }

    @Test fun loadStatesMapToSources() {
        assertEquals(Src.Ready, DetailAnswer.src(Load.Ready))
        assertEquals(Src.Failed, DetailAnswer.src(Load.Err))
        assertEquals(Src.Asking, DetailAnswer.src(Load.Loading))
        assertEquals(Src.Asking, DetailAnswer.src(Load.None))
        assertEquals(Src.Asking, DetailAnswer.src(null))
    }

    @Test fun waitsAsLongAsHome() {
        assertEquals(HomeFailure.WAIT_MS, DetailAnswer.WAIT_MS)
    }

    @Test fun secondButtonPlaysTheSavedCopyElseOpensDownloads() {
        assertEquals(DetailAnswer.Second.PlayDownloaded, DetailAnswer.second(savedHere = true))
        assertEquals(DetailAnswer.Second.Downloads, DetailAnswer.second(savedHere = false))
    }

    // ---- D7: the action row ----

    @Test fun fourCirclesInOrderForFilmsAndSeries() {
        assertEquals(listOf(DetailAction.MyList, DetailAction.Download, DetailAction.Streams, DetailAction.More), DetailActions.row)
        assertTrue(DetailActions.row.size <= DetailActions.MAX)
        assertEquals(DetailActions.row.size, DetailActions.row.toSet().size)
    }

    @Test fun rowScrollsOnlyAboveOneAndAHalfTimesText() {
        assertEquals(1.5f, DetailActions.SCROLL_FONT_SCALE)
    }

    // ---- D7: the More sheet ----

    @Test fun watchedIsFirstDirectlyAboveYourRating() {
        val rows = MoreSheetRows.rows(hasRating = true, canAllow = true, hasVera = true)
        assertEquals(
            listOf(MoreRow.Watched, MoreRow.Rating, MoreRow.Reviews, MoreRow.AllowKids, MoreRow.InfoCredits, MoreRow.Share, MoreRow.Hide),
            rows,
        )
    }

    @Test fun optionalRowsDropOutAndTheRestKeepTheirOrder() {
        assertEquals(
            listOf(MoreRow.Watched, MoreRow.Reviews, MoreRow.InfoCredits, MoreRow.Share),
            MoreSheetRows.rows(hasRating = false, canAllow = false, hasVera = false),
        )
        for (r in bools) for (c in bools) for (v in bools) {
            val rows = MoreSheetRows.rows(r, c, v)
            assertEquals(MoreRow.Watched, rows.first())
            assertEquals(r, MoreRow.Rating in rows)
            assertEquals(c, MoreRow.AllowKids in rows)
            assertEquals(v, MoreRow.Hide in rows)
            assertEquals(rows.sortedBy { it.ordinal }, rows)
        }
    }

    // ---- Phase 4, D6: the More sheet's groups and meta line, the Home row menu's meta line ----

    @Test fun dividersSitOnlyBetweenGroups() {
        val all = MoreSheetRows.rows(hasRating = true, canAllow = true, hasVera = true)
        val tops = all.indices.filter { MoreSheetRows.dividerBefore(all, it) }.map { all[it] }
        assertEquals(listOf(MoreRow.Reviews, MoreRow.Hide), tops)
        // (with every optional row gone, still one divider before Reviews and none inside a group)
        val few = MoreSheetRows.rows(hasRating = false, canAllow = false, hasVera = false)
        assertEquals(listOf(MoreRow.Reviews), few.indices.filter { MoreSheetRows.dividerBefore(few, it) }.map { few[it] })
        for (r in bools) for (c in bools) for (v in bools) {
            val rows = MoreSheetRows.rows(r, c, v)
            assertFalse(MoreSheetRows.dividerBefore(rows, 0))
            assertEquals(if (v) 2 else 1, rows.indices.count { MoreSheetRows.dividerBefore(rows, it) })
        }
    }

    @Test fun moreSheetMetaLine() {
        assertEquals("Film · 2003 · 2h 5m", MoreSheetRows.meta("movie", "2003", "125 min"))
        assertEquals("Series · 2019", MoreSheetRows.meta("series", "2019", null))
        assertEquals("2001", MoreSheetRows.meta("other", "2001", ""))
        assertEquals("", MoreSheetRows.meta("other", null, null))
    }

    @Test fun homeRowMenuMetaLine() {
        assertEquals("Films · Cinemeta", com.notdxbi.dxbi.tv.phone.ui.home.veraRowMeta("movie", "Cinemeta"))
        assertEquals("Series · Vera", com.notdxbi.dxbi.tv.phone.ui.home.veraRowMeta("series", "Vera"))
        assertEquals("Vera", com.notdxbi.dxbi.tv.phone.ui.home.veraRowMeta("all", "Vera"))
        assertEquals("Anime", com.notdxbi.dxbi.tv.phone.ui.home.veraRowMeta("anime", " "))
        assertEquals(null, com.notdxbi.dxbi.tv.phone.ui.home.veraRowMeta(null, null))
    }

    @Test fun watchedLabels() {
        assertEquals("Mark as watched", MoreSheetRows.watchedLabel(false))
        assertEquals("Mark as not watched", MoreSheetRows.watchedLabel(true))
    }

    // ---- D9: the ratings line ----

    @Test fun ratingsWaitForEverySourceOr800Ms() {
        assertEquals(800L, RatingsReveal.WAIT_MS)
        assertFalse(RatingsReveal.revealed(aboutAnswered = true, scoresAnswered = false, elapsedMs = 0))
        assertFalse(RatingsReveal.revealed(aboutAnswered = false, scoresAnswered = true, elapsedMs = 799))
        assertTrue(RatingsReveal.revealed(aboutAnswered = true, scoresAnswered = true, elapsedMs = 0))
        assertTrue(RatingsReveal.revealed(aboutAnswered = false, scoresAnswered = false, elapsedMs = 800))
    }

    @Test fun detailPlayGateClaimsActiveCoverOnceAndRejectsSupersededCovers() {
        val gate = DetailPlayGate()
        assertFalse(gate.claim(1))
        gate.begin(1)
        assertTrue(gate.claim(1))
        // Duplicate trigger for the same cover cannot start a second playback.
        assertFalse(gate.claim(1))
        // Retry allocates a new cover; late answers for cover 1 are rejected, cover 2 plays once.
        gate.begin(2)
        assertFalse(gate.claim(1))
        assertTrue(gate.claim(2))
        assertFalse(gate.claim(2))
        gate.cancel()
        assertFalse(gate.claim(2))
    }

    @Test fun detailTimeoutRetryUsesLatestBindingAndStopsAfterClear() {
        val retry = DetailTimeoutRetry()
        val seen = mutableListOf<String>()
        retry.bind { v, fs -> seen += "old:$v:$fs" }
        retry.bind { v, fs -> seen += "new:$v:$fs" }
        retry.trigger("ep1", true)
        assertEquals(listOf("new:ep1:true"), seen)
        retry.clear()
        retry.trigger("ep1", false)
        assertEquals(listOf("new:ep1:true"), seen)
    }

    @Test fun failedRetryClearsLeavingEvenWhenFadeIsCancelled() = runBlocking {
        var leaving = false
        var retried = 0
        try {
            runDetailFailedRetry(
                setLeaving = { leaving = it },
                fadeOut = {
                    assertTrue(leaving)
                    throw CancellationException("snapTo interrupted fade")
                },
                onRetry = { retried++ },
            )
        } catch (_: CancellationException) {
            // Expected when LaunchedEffect(failHeld) calls fade.snapTo(0f) mid-fade.
        }
        assertFalse("leaving must reset on cancellation", leaving)
        assertEquals(0, retried)

        runDetailFailedRetry(
            setLeaving = { leaving = it },
            fadeOut = { assertTrue(leaving) },
            onRetry = { retried++ },
        )
        assertFalse(leaving)
        assertEquals(1, retried)
    }
}
