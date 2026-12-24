package com.notdxbi.dxbi.tv.tvui.home

import com.notdxbi.dxbi.tv.phone.Airing
import com.notdxbi.dxbi.tv.phone.Continue
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.home.VeraHomeEntry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Home's rules (vera/proofs/TvHomeSpec.lean). */
class TvHomeRulesTest {

    private fun t(id: String, type: String = "movie") = Title(id, type, id)

    // ---- rows: own_first, kids_no_airing, kids_no_moods, empty_*_absent, continue_on_top ----

    @Test
    fun `own rows keep their order and drop empty ones`() {
        assertEquals(TvHomeOwn.entries.toList(), tvHomeOwn(cont = true, airing = true, moods = true, list = true, kids = false))
        assertEquals(listOf(TvHomeOwn.AIRING, TvHomeOwn.LIST), tvHomeOwn(cont = false, airing = true, moods = false, list = true, kids = false))
        assertEquals(emptyList<TvHomeOwn>(), tvHomeOwn(cont = false, airing = false, moods = false, list = false, kids = false))
    }

    @Test
    fun `a child gets no Airing this week and no Moods`() {
        assertEquals(listOf(TvHomeOwn.CONTINUE, TvHomeOwn.LIST), tvHomeOwn(cont = true, airing = true, moods = true, list = true, kids = true))
    }

    // ---- My List: myList_short, myList_not_gone, myList_newest ----

    @Test
    fun `My List is the newest first, 20 at most, none gone`() {
        val saved = (1..30).map { TvSaved(t("tt$it"), added = it.toLong()) }.shuffled()
        val shown = tvMyList(saved, gone = listOf("movie:tt30", "movie:tt28"))
        assertEquals(TV_MY_LIST_MOST, shown.size)
        assertEquals(listOf("tt29", "tt27", "tt26"), shown.take(3).map { it.id })
        assertTrue(shown.none { it.id == "tt30" || it.id == "tt28" })
        assertEquals(shown.map { it.id }, shown.sortedByDescending { it.id.removePrefix("tt").toInt() }.map { it.id })
    }

    @Test
    fun `gone is matched by type and id`() {
        val saved = listOf(TvSaved(t("tt1", "series"), 2), TvSaved(t("tt1", "movie"), 1))
        assertEquals(listOf("series"), tvMyList(saved, listOf("movie:tt1")).map { it.type })
    }

    // ---- Back: billboard_to_play, play_is_the_apps, card_to_first, first_to_bar, bar_is_the_apps, ends ----

    @Test
    fun `with a billboard Back goes to Play, then to the app`() {
        assertEquals(TvHomeSpot.Play, tvHomeBack(true, TvHomeSpot.Card("air", 4)))
        assertEquals(TvHomeSpot.Play, tvHomeBack(true, TvHomeSpot.Card("air", 0)))
        assertEquals(TvHomeSpot.Play, tvHomeBack(true, TvHomeSpot.Billboard))
        assertEquals(TvHomeSpot.Play, tvHomeBack(true, TvHomeSpot.Bar))
        assertNull(tvHomeBack(true, TvHomeSpot.Play))
    }

    @Test
    fun `without a billboard Back goes to the row's first card, then the bar, then the app`() {
        assertEquals(TvHomeSpot.Card("ff", 0), tvHomeBack(false, TvHomeSpot.Card("ff", 7)))
        assertEquals(TvHomeSpot.Bar, tvHomeBack(false, TvHomeSpot.Card("ff", 0)))
        assertNull(tvHomeBack(false, TvHomeSpot.Bar))
    }

    @Test
    fun `three presses always reach the app`() {
        for (billboard in listOf(true, false)) for (from in listOf(TvHomeSpot.Play, TvHomeSpot.Billboard, TvHomeSpot.Bar, TvHomeSpot.Card("x", 0), TvHomeSpot.Card("x", 9))) {
            var at: TvHomeSpot? = from
            repeat(3) { at = at?.let { tvHomeBack(billboard, it) } }
            assertNull("$billboard $from", at)
        }
    }

    // ---- the billboard's turn: never_covered, never_off_screen, waits_after_key, waits_after_turn, no_wait_no_turn, turns_when_left ----

    @Test
    fun `the billboard turns only when left alone long enough`() {
        assertTrue(tvBillboardDue(now = 20_000, lastKey = 10_000, lastTurn = 11_000, waitMs = 9_000, covered = false, shown = true))
        assertFalse(tvBillboardDue(now = 19_999, lastKey = 10_000, lastTurn = 11_000, waitMs = 9_000, covered = false, shown = true))
        assertFalse(tvBillboardDue(now = 20_000, lastKey = 12_000, lastTurn = 0, waitMs = 9_000, covered = false, shown = true))
        assertFalse(tvBillboardDue(now = 99_000, lastKey = 0, lastTurn = 0, waitMs = 9_000, covered = true, shown = true))
        assertFalse(tvBillboardDue(now = 99_000, lastKey = 0, lastTurn = 0, waitMs = 9_000, covered = false, shown = false))
        assertFalse(tvBillboardDue(now = 99_000, lastKey = 0, lastTurn = 0, waitMs = 0, covered = false, shown = true))
    }

    // ---- words ----

    @Test
    fun `continue line says time left when runtime is known, else percent watched`() {
        val show = Title("tt9", "series", "Show")
        assertEquals("S2 · E4 · 37% watched", tvContinueLine(Continue(show, .37f, "tt9:2:4", 0)))
        assertEquals("S2 · E4", tvContinueLine(Continue(show, 0f, "tt9:2:4", 0)))
        assertEquals("80% watched", tvContinueLine(Continue(t("tt1"), .8f, null, 0)))
        assertEquals("", tvContinueLine(Continue(t("tt1"), 0f, null, 0)))
        val ep = Title("tt9", "series", "Show", runtime = "50 min")
        assertEquals("S2 · E4 · 30 min left", tvContinueLine(Continue(ep, .4f, "tt9:2:4", 0)))
        val film = Title("tt1", "movie", "Film", runtime = "2h 6m")
        assertEquals("1h 3m left", tvContinueLine(Continue(film, .5f, null, 0)))
        val hour = Title("tt2", "movie", "Hour", runtime = "2h")
        assertEquals("1h left", tvContinueLine(Continue(hour, .5f, null, 0)))
    }

    @Test
    fun `runtime minutes parser handles common formats`() {
        assertEquals(126, tvRuntimeMinutes("2h 6m"))
        assertEquals(120, tvRuntimeMinutes("2h"))
        assertEquals(48, tvRuntimeMinutes("48 min"))
        assertEquals(48, tvRuntimeMinutes("48m"))
        assertEquals(95, tvRuntimeMinutes("95"))
        assertNull(tvRuntimeMinutes(null))
        assertNull(tvRuntimeMinutes(""))
        assertNull(tvRuntimeMinutes("unknown"))
    }

    @Test
    fun `airing line and badge`() {
        val a = Airing("tt9", "Show", null, null, 2, 9, "Ep", 0, 0L, "Thu 9 pm", "in 4 days", false)
        assertEquals("S2 · E9 · Thu 9 pm", tvAiringLine(a))
        assertEquals("In 4 days", tvAiringBadge(a))
        assertNull(tvAiringBadge(a.copy(countdown = " ")))
        assertEquals("Thu 9 pm", tvAiringLine(a.copy(season = 0, episode = 0)))
    }

    @Test
    fun `facts are year, length, two genres and the rating`() {
        val title = Title("tt1", "movie", "Film", year = "2024", runtime = "2h 6m", imdb = "7.9", genres = listOf("Drama", "Crime", "War"))
        assertEquals(listOf("2024" to true, "2h 6m" to false, "Drama · Crime" to false, "IMDb 7.9" to true), tvFacts(title))
        assertEquals(emptyList<Pair<String, Boolean>>(), tvFacts(t("tt2")))
    }

    @Test
    fun `a row's name stays the same wherever it goes`() {
        fun row(index: Int) = Row(index, "addon/movie/top", "Top", "movie", "Cinemeta", null, Load.Ready, emptyList())
        val a = tvHomeRowId(VeraHomeEntry.Catalog(row(0)))
        assertEquals(a, tvHomeRowId(VeraHomeEntry.Catalog(row(5))))
        assertTrue(a.startsWith("c-") && a.length <= 9)
        assertEquals("ff", tvHomeRowId(VeraHomeEntry.ForYouMovie(emptyList())))
        assertEquals("sf", tvHomeRowId(VeraHomeEntry.ForYouSeries(emptyList())))
    }

    @Test
    fun `a catalog name shown twice says films or series`() {
        assertEquals("Popular Films", tvCatalogName("Popular", "movie", listOf("Popular", "Popular", "Top")))
        assertEquals("Popular Series", tvCatalogName("Popular", "series", listOf("Popular", "Popular")))
        assertEquals("Top", tvCatalogName("Top", "movie", listOf("Popular", "Popular", "Top")))
    }
}
