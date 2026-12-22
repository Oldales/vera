package com.notdxbi.dxbi.tv.phone.ui

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.ui.search.SearchGridKept
import com.notdxbi.dxbi.tv.phone.ui.search.veraBrowseSort
import com.notdxbi.dxbi.tv.phone.ui.search.veraClearChoices
import com.notdxbi.dxbi.tv.phone.ui.search.veraGridSort
import com.notdxbi.dxbi.tv.phone.ui.search.veraKeyed
import com.notdxbi.dxbi.tv.phone.ui.search.veraKeylessSort
import com.notdxbi.dxbi.tv.phone.ui.search.veraLeftSort
import com.notdxbi.dxbi.tv.phone.ui.search.veraResetBrowse
import com.notdxbi.dxbi.tv.phone.ui.search.veraSearchEffective
import com.notdxbi.dxbi.tv.phone.ui.search.veraShownSort
import com.notdxbi.dxbi.tv.phone.ui.search.veraSpotFilters
import com.notdxbi.dxbi.tv.phone.ui.search.veraTypeGrid

/** REV 174: Spotlight's Hidden gems asks the catalog's gem set (gems), with TMDB's fallback floors kept */
class VeraSpotGemsTest {
    private fun effective(key: String, type: String) =
        veraSearchEffective(veraSpotFilters(key)(JSONObject().put("type", type)))

    @Test
    fun hiddenGemsSendsGemsAndFallbackFloors() {
        for (type in listOf("all", "movie", "series")) {
            val f = effective("gems", type)
            assertTrue("gems on $type", f.optBoolean("gems"))
            assertEquals(365, f.optInt("minAgeDays"))
            assertEquals(1500, f.optInt("maxVotes"))
            assertEquals(7.0, f.optDouble("rating"), 0.0)
            assertEquals("popular", f.optString("sort"))
        }
    }

    @Test
    fun otherListsAreNotGems() {
        for (key in listOf("new", "rated")) {
            val f = effective(key, "movie")
            assertFalse(key, f.optBoolean("gems"))
            assertEquals(0, f.optInt("minAgeDays"))
        }
    }

    // REV 175: New releases, Popular now and Browse each hold their own list
    @Test
    fun newReleasesAreFreshAndPopularFirst() {
        for (type in listOf("all", "movie", "series")) {
            val f = effective("new", type)
            assertTrue("fresh on $type", f.optBoolean("fresh"))
            assertEquals(60, f.optInt("recentDays"))
            assertEquals("popular", f.optString("sort"))
        }
    }

    @Test
    fun browseIsMostWatchedWithTmdbOnly() {
        assertEquals("votes", veraBrowseSort(true))
        assertEquals("popular", veraBrowseSort(false))
        assertEquals("votes", veraTypeGrid("series").optString("sort"))
        assertEquals("popular", veraTypeGrid("movie", tmdb = false).optString("sort"))
    }

    @Test
    fun mostWatchedSurvivesTmdbFailingAMoment() {
        val browse = JSONObject().put("type", "movie").put("sort", "votes").put("reverse", true)
        // (a key set, TMDB failing: the saved choice stays, shown as Popular while the installed catalogs answer)
        assertNull(veraKeylessSort(browse, keyed = true))
        assertEquals("popular" to false, veraShownSort("votes", true, installed = true))
        // (a grid TMDB still answers, New releases on Most watched, keeps its order's words)
        assertEquals("votes" to true, veraShownSort("votes", true, installed = false))
        assertEquals("rated" to true, veraShownSort("rated", true, installed = true))
        // (no key at all: Popular, in its own direction)
        val keyless = veraKeylessSort(browse, keyed = false)!!
        assertEquals("popular", keyless.optString("sort"))
        assertFalse(keyless.optBoolean("reverse"))
        assertEquals("votes", browse.optString("sort"))
        assertNull(veraKeylessSort(JSONObject().put("sort", "rated"), keyed = false))
    }

    @Test
    fun leavingAListDropsItsOwnOrderButKeepsTheViewers() {
        val list = veraSpotFilters("new")(JSONObject().put("type", "movie"))
        // (the list's own order, popular: Browse's own takes its place)
        assertEquals("votes", veraLeftSort(JSONObject(list.toString()), list, true).optString("sort"))
        assertEquals("popular", veraLeftSort(JSONObject(list.toString()), list, false).optString("sort"))
        // (an order the viewer chose stays)
        val chosen = JSONObject(list.toString()).put("sort", "rated")
        assertEquals("rated", veraLeftSort(JSONObject(chosen.toString()), chosen, true).optString("sort"))
        // (the list's order turned around is the viewer's too: it stays, both ways, never Least watched)
        val turned = JSONObject(list.toString()).put("reverse", true)
        val left = veraLeftSort(JSONObject(turned.toString()), turned, true)
        assertEquals("popular", left.optString("sort"))
        assertTrue(left.optBoolean("reverse"))
        // (replaced: in Browse's own direction)
        assertFalse(veraLeftSort(JSONObject(list.toString()), list, true).optBoolean("reverse"))
        // (a mood or list sorted Popular by default)
        val gems = veraSpotFilters("gems")(JSONObject().put("type", "movie"))
        assertEquals("votes", veraLeftSort(JSONObject(gems.toString()), gems, true).optString("sort"))
    }

    // (review 4: a key set while TMDB fails a moment, config tmdb false, still clears and resets to Most watched)
    @Test
    fun clearAllAndResetKeepMostWatchedWhileTmdbFails() {
        val config = JSONObject().put("tmdb", false).put("keyed", true)
        assertTrue(veraKeyed(config))
        assertFalse(veraKeyed(JSONObject().put("tmdb", false).put("keyed", false)))
        assertTrue("older pages without keyed", veraKeyed(JSONObject().put("tmdb", true)))
        // (review 5: no config yet, TMDB hanging: Clear all and Reset still save Most watched, and nothing is turned
        // to Popular until a config says there is no key)
        assertTrue("config still loading", veraKeyed(null))
        assertEquals("votes", veraGridSort(seeAll = false, dropped = false, keyed = veraKeyed(null)))
        assertNull(veraKeylessSort(JSONObject().put("sort", "votes"), veraKeyed(null)))
        assertEquals("popular", veraKeylessSort(JSONObject().put("sort", "votes"), veraKeyed(JSONObject().put("keyed", false)))!!.optString("sort"))
        // (the Sort sheet marks Popular for a saved Most watched while TMDB isn't answering, its row hidden)
        assertEquals("popular" to false, veraShownSort("votes", true, installed = true))
        assertEquals("votes" to true, veraShownSort("votes", true, installed = false))
        val sort = veraGridSort(seeAll = false, dropped = false, keyed = veraKeyed(config))
        assertEquals("votes", sort)
        val chosen = JSONObject().put("type", "series").put("sort", "rated").put("rating", 7)
        val cleared = veraClearChoices(chosen, sort)
        assertEquals("votes", cleared.optString("sort"))
        assertEquals(0, cleared.optInt("rating"))
        val reset = veraResetBrowse(chosen, sort)
        assertEquals("votes", reset.optString("sort"))
        assertEquals("movie", reset.optString("type"))
        assertFalse(reset.optBoolean("reverse"))
        // (Popular now on its own list keeps its order; a list keeps its own when cleared)
        assertEquals("popular", veraGridSort(seeAll = true, dropped = false, keyed = true))
        assertEquals("votes", veraGridSort(seeAll = true, dropped = true, keyed = true))
        val list = veraSpotFilters("new")(JSONObject().put("type", "movie"))
        assertEquals("popular", veraClearChoices(list, "votes").optString("sort"))
    }

    // (review 4: Back from a title shows the kept cards with the order they came in, not Most watched)
    @Test
    fun keptGridRemembersItCameFromTheInstalledCatalogs() {
        SearchGridKept.clear()
        SearchGridKept.keep("v|g", emptyList(), 2, true, 40, 0, installed = true)
        assertTrue(SearchGridKept.of("v|g")!!.installed)
        // (a card hidden or marked later keeps it)
        SearchGridKept.keep("v|g", emptyList(), 2, true, 40, 1, types = listOf("movie"))
        assertTrue(SearchGridKept.of("v|g")!!.installed)
        SearchGridKept.keep("v|g", emptyList(), 2, true, 40, 1, installed = false)
        assertFalse(SearchGridKept.of("v|g")!!.installed)
        SearchGridKept.clear()
    }
}
