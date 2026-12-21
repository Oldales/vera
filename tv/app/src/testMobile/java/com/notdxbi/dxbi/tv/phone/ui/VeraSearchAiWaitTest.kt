package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.net.AddonCatalog
import com.notdxbi.dxbi.tv.phone.net.AddonCatalogRef
import com.notdxbi.dxbi.tv.phone.net.AddonDescriptor
import com.notdxbi.dxbi.tv.phone.net.AddonResource
import com.notdxbi.dxbi.tv.phone.net.CatalogExtra
import com.notdxbi.dxbi.tv.phone.net.searchCatalogs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.ui.search.searchAiPending
import com.notdxbi.dxbi.tv.phone.ui.search.searchLatePending
import com.notdxbi.dxbi.tv.phone.ui.search.searchWaiting
import com.notdxbi.dxbi.tv.phone.ui.search.veraAiCatalog

/** REV 118: typed Search doesn't wait on an AI search list (20 s or more for a new query) once the others answered */
class VeraSearchAiWaitTest {
    private fun row(key: String, name: String, state: Load, items: Int = 0) =
        Row(0, key, name, "movie", "AIOMetadata", null, state, List(items) { Title("tt100000$it", "movie", "T$it") })

    private val ai = "aiometadata/other/gemini.search"

    @Test
    fun anAiSearchListIsKnownByItsIdOrName() {
        assertTrue(veraAiCatalog("gemini.search", "AI Search"))
        assertTrue(veraAiCatalog("search", "AI Search"))
        assertTrue(veraAiCatalog("gpt-search", "Search"))
        assertFalse(veraAiCatalog("search.movie", "Movies Search"))
        assertFalse(veraAiCatalog("anime.series", "Anime Series Search"))
        // (a word that only contains "ai" isn't one)
        assertFalse(veraAiCatalog("search.trailers", "Trailers"))
    }

    @Test
    fun searchWaitsOnTheAiListOnlyWhileNothingElseFoundAnything() {
        // Another list still coming: waiting
        assertTrue(searchWaiting(listOf(row("a/movie/search.movie", "Movies Search", Load.Loading), row(ai, "AI Search", Load.Loading))))
        // The others answered with titles: done, the AI list joins later
        val othersIn = listOf(row("a/movie/search.movie", "Movies Search", Load.Ready, 5), row(ai, "AI Search", Load.Loading))
        assertFalse(searchWaiting(othersIn))
        assertTrue(searchAiPending(othersIn))
        // The others found nothing: the AI list is all there may be, so it's waited for
        assertTrue(searchWaiting(listOf(row("a/movie/search.movie", "Movies Search", Load.Ready, 0), row(ai, "AI Search", Load.Loading))))
        // Everything in
        val all = listOf(row("a/movie/search.movie", "Movies Search", Load.Ready, 5), row(ai, "AI Search", Load.Err))
        assertFalse(searchWaiting(all))
        assertFalse(searchAiPending(all))
    }

    @Test
    fun aLateListHoldsSearchUpOnlyWhileNothingElseFoundAnything() {
        val late = row("b/movie/search.movie", "Movies", Load.Loading).copy(late = true)
        val found = row("a/movie/search.movie", "Movies Search", Load.Ready, 5)
        assertTrue(searchWaiting(listOf(found, late.copy(late = false))))
        assertFalse(searchWaiting(listOf(found, late)))
        assertTrue(searchLatePending(listOf(found, late)))
        assertFalse(searchAiPending(listOf(found, late)))
        assertTrue(searchWaiting(listOf(found.copy(items = emptyList()), late)))
        assertTrue(searchWaiting(listOf(found.copy(items = listOf(Title("x", "movie", "⚠ Rate limited"))), late)))
        assertFalse(searchLatePending(listOf(found, late.copy(state = Load.Ready))))
        // (a kids profile's row still deciding some titles, showing the others)
        assertFalse(searchWaiting(listOf(found.copy(state = Load.Loading, late = true), late)))
        assertTrue(searchWaiting(listOf(found.copy(state = Load.Loading), late)))
    }

    @Test
    fun theAiListsAreLeftOutUnlessTheyAreAllThereIs() {
        fun addon(vararg c: Pair<String, String>) = AddonDescriptor("https://x.example/manifest.json", "x", "X", listOf("movie"), null,
            listOf(AddonResource("catalog", null, null)), c.map { AddonCatalog(it.first, "movie", it.second, listOf(CatalogExtra("search", isRequired = true))) })
        val both = listOf(addon("search.movie" to "Movies Search", "gemini.search" to "AI Search"))
        fun ids(list: List<AddonCatalogRef>) = list.map { it.catalog.id }
        assertEquals(listOf("search.movie", "gemini.search"), ids(searchCatalogs(both)))
        assertEquals(listOf("search.movie"), ids(searchCatalogs(both, ai = false)))
        assertEquals(listOf("gemini.search"), ids(searchCatalogs(listOf(addon("gemini.search" to "AI Search")), ai = false)))
    }
}
