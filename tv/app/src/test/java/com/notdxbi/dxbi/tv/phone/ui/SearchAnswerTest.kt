package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.ui.search.SearchAnswer
import com.notdxbi.dxbi.tv.phone.ui.search.SearchAnswer.Src
import com.notdxbi.dxbi.tv.phone.ui.search.SearchAnswer.State
import com.notdxbi.dxbi.tv.phone.ui.search.SearchAnswer.View
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Typed Search's answer: the same cases as vera/proofs/SearchAnswerSpec.lean */
class SearchAnswerTest {
    private val bools = listOf(false, true)

    /** Every list of up to 3 sources */
    private val sourceLists: List<List<Src>> = buildList {
        add(emptyList())
        for (a in Src.entries) {
            add(listOf(a))
            for (b in Src.entries) {
                add(listOf(a, b))
                for (c in Src.entries) add(listOf(a, b, c))
            }
        }
    }
    private val views = View.entries

    @Test fun titlesNeverShowTheErrorOrSearching() {
        for (s in sourceLists) for (r in bools) assertTrue(SearchAnswer.classify(s, true, r) in setOf(View.Results, View.PartialFailed))
    }

    @Test fun theErrorMeansNoTitlesAndEverySourceFailed() {
        for (s in sourceLists) for (t in bools) for (r in bools) {
            if (SearchAnswer.classify(s, t, r) == View.AllFailed) {
                assertEquals(false, t)
                assertTrue(s.isNotEmpty() && s.all { it == Src.Err })
            }
        }
    }

    @Test fun oneSourceThatAnsweredKeepsTheErrorAway() {
        for (s in sourceLists) if (Src.Ready in s) for (t in bools) for (r in bools) assertNotEquals(View.AllFailed, SearchAnswer.classify(s, t, r))
    }

    @Test fun aSourceStillWorkingIsNeverReportedMissing() {
        for (s in sourceLists) if (Src.Loading in s) for (t in bools) for (r in bools) assertNotEquals(View.PartialFailed, SearchAnswer.classify(s, t, r))
    }

    @Test fun theMutedLineMeansARecoveryAndAFailure() {
        for (s in sourceLists) for (t in bools) for (r in bools) {
            if (SearchAnswer.classify(s, t, r) == View.PartialFailed) assertTrue(r && Src.Err in s && Src.Loading !in s)
        }
    }

    @Test fun anOrdinarySearchStaysQuietAboutFailedSources() {
        for (s in sourceLists) for (t in bools) assertNotEquals(View.PartialFailed, SearchAnswer.classify(s, t, false))
        assertEquals(View.Results, SearchAnswer.classify(listOf(Src.Ready, Src.Err), true, false))
        assertEquals(View.Empty, SearchAnswer.classify(listOf(Src.Ready, Src.Err), false, false))
    }

    @Test fun afterARecoveryAStillFailingSourceIsNamed() {
        assertEquals(View.PartialFailed, SearchAnswer.classify(listOf(Src.Ready, Src.Err), true, true))
        assertEquals(View.PartialFailed, SearchAnswer.classify(listOf(Src.Ready, Src.Err), false, true))
    }

    @Test fun noSourcesIsEmptyNotAnError() {
        for (r in bools) assertEquals(View.Empty, SearchAnswer.classify(emptyList(), false, r))
    }

    @Test fun tryAgainFromAFailureStartsARecoveringAsk() {
        for (r in bools) {
            assertEquals(State(4, true, View.Loading), SearchAnswer.retry(State(3, r, View.AllFailed)))
            assertEquals(State(4, true, View.Loading), SearchAnswer.retry(State(3, r, View.PartialFailed)))
            assertEquals(State(4, true, View.Loading), SearchAnswer.reconnect(State(3, r, View.AllFailed)))
        }
    }

    @Test fun tryAgainAndReconnectDoNothingUnlessSomethingFailed() {
        for (v in views) if (!SearchAnswer.failed(v)) for (r in bools) {
            val s = State(3, r, v)
            assertEquals(s, SearchAnswer.retry(s))
            assertEquals(s, SearchAnswer.reconnect(s))
        }
    }

    @Test fun theOldFailedAnswerCantBringTheErrorBack() {
        for (v in listOf(View.AllFailed, View.PartialFailed)) {
            val s = State(3, false, v)
            val r = SearchAnswer.retry(s)
            for (src in sourceLists) for (t in bools) assertEquals(r, SearchAnswer.answer(r, s.ask, src, t))
        }
    }

    @Test fun aNewQueryStartsFresh() {
        for (v in views) for (r in bools) assertEquals(State(8, false, View.Loading), SearchAnswer.query(State(7, r, v)))
    }

    @Test fun answersShowWhatTheirSourcesSayAndKeepTheAsk() {
        for (v in views) for (r in bools) for (src in sourceLists) for (t in bools) {
            val s = State(5, r, v)
            val a = SearchAnswer.answer(s, 5, src, t)
            assertEquals(SearchAnswer.classify(src, t, r), a.view)
            assertEquals(5, a.ask)
            assertEquals(r, a.recovering)
            assertEquals(s, SearchAnswer.answer(s, 4, src, t))
        }
    }

    @Test fun aRecoveryWithOneAnswerEndsWithoutTheError() {
        val r = SearchAnswer.retry(State(2, false, View.AllFailed))
        for (src in sourceLists) if (Src.Ready in src) for (t in bools) assertNotEquals(View.AllFailed, SearchAnswer.answer(r, 3, src, t).view)
    }

    private fun row(key: String, addon: String, state: Load) = Row(0, key, "Search", "movie", addon, null, state, emptyList())

    @Test fun theMutedLineNamesOneSourceOrCountsThem() {
        assertNull(SearchAnswer.missedLine(listOf(row("a", "Cinemeta", Load.Ready))))
        assertEquals(
            "IMDb suggestions didn't load.",
            SearchAnswer.missedLine(listOf(row("a", "Cinemeta", Load.Ready), row("vera.imdb.suggest:multi:search", "IMDb", Load.Err))),
        )
        assertEquals("Cinemeta didn't load.", SearchAnswer.missedLine(listOf(row("a", "Cinemeta", Load.Err))))
        assertEquals(
            "2 sources didn't load.",
            SearchAnswer.missedLine(listOf(row("a", "Cinemeta", Load.Err), row("vera.imdb.suggest:multi:search", "IMDb", Load.Err))),
        )
    }

    @Test fun aLateRowStillWorkingDoesNotHoldTheAnswer() {
        val late = Row(1, "late", "Search", "movie", "Slow", null, Load.Loading, emptyList(), late = true)
        val failed = row("a", "Cinemeta", Load.Err)
        assertEquals(listOf(Src.Err), SearchAnswer.sources(listOf(failed, late)))
        val view = SearchAnswer.classify(SearchAnswer.sources(listOf(failed, late)), false, false)
        assertEquals(View.AllFailed, view)
        assertTrue(SearchAnswer.watchesOnline(view))
        // (a late row that failed still counts)
        assertEquals(listOf(Src.Err, Src.Err), SearchAnswer.sources(listOf(failed, late.copy(state = Load.Err))))
    }

    @Test fun watchesOnlineMatchesAllFailedOnly() {
        for (v in views) {
            assertEquals(v == View.AllFailed, SearchAnswer.watchesOnline(v))
        }
        assertFalse(SearchAnswer.watchesOnline(View.Loading))
        assertFalse(SearchAnswer.watchesOnline(View.PartialFailed))
    }
}
