package com.notdxbi.dxbi.tv.phone.ui

import androidx.compose.ui.graphics.vector.PathParser
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.search.MOOD_PALETTE_ARGB
import com.notdxbi.dxbi.tv.phone.ui.search.VERA_DEFAULT_LIGHT_ARGB
import com.notdxbi.dxbi.tv.phone.ui.search.VERA_ICONS
import com.notdxbi.dxbi.tv.phone.ui.search.VERA_SMALL_ICONS
import com.notdxbi.dxbi.tv.phone.ui.search.VERA_SPOT_GEMS_LIGHT_ARGB
import com.notdxbi.dxbi.tv.phone.ui.search.VERA_SPOT_NEW_LIGHT_ARGB
import com.notdxbi.dxbi.tv.phone.ui.search.VERA_BROWSE_CARD_LOADS
import com.notdxbi.dxbi.tv.phone.ui.search.VERA_SPOT_SPECS
import com.notdxbi.dxbi.tv.phone.ui.search.veraBrowseCardPages
import com.notdxbi.dxbi.tv.phone.ui.search.veraBrandSpecs
import com.notdxbi.dxbi.tv.phone.ui.search.veraCustomMoodSpec
import com.notdxbi.dxbi.tv.phone.ui.search.veraDeduplicateSpotlights
import com.notdxbi.dxbi.tv.phone.ui.search.veraDefaultFirstGenres
import com.notdxbi.dxbi.tv.phone.ui.search.veraGenreIcon
import com.notdxbi.dxbi.tv.phone.ui.search.veraGridContextSpec
import com.notdxbi.dxbi.tv.phone.ui.search.veraIconShape
import com.notdxbi.dxbi.tv.phone.ui.search.veraMoodSpecs
import com.notdxbi.dxbi.tv.phone.ui.search.veraOrderedMoodSpecs
import com.notdxbi.dxbi.tv.phone.ui.search.veraParseArgbHex
import com.notdxbi.dxbi.tv.phone.ui.search.veraParseArgbHexOrDefault
import com.notdxbi.dxbi.tv.phone.ui.search.veraRowGridPure
import com.notdxbi.dxbi.tv.phone.ui.search.veraSpotFilters
import com.notdxbi.dxbi.tv.phone.ui.search.veraVisibleMoodSubgenres
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure-JVM tests for Long-ARGB Discovery & Moods catalog rules (Slice 2 — no android.graphics.Color). */
class SearchDiscoveryCatalogTest {

    @Test
    fun parsesRgbRrggbbAndAarrggbbHexWithoutAndroidGraphicsColor() {
        assertEquals(0xFFE7BF67L, veraParseArgbHex("#e7bf67"))
        assertEquals(0xFFE7BF67L, veraParseArgbHex("#E7BF67"))
        assertEquals(0x80112233L, veraParseArgbHex("#80112233"))
        assertEquals(0xFFAABBCCL, veraParseArgbHex("#abc"))
        assertNull(veraParseArgbHex("e7bf67"))
        assertNull(veraParseArgbHex("#zzzzzz"))
        assertNull(veraParseArgbHex(null))
        assertEquals(VERA_DEFAULT_LIGHT_ARGB, veraParseArgbHexOrDefault("not-a-color", VERA_DEFAULT_LIGHT_ARGB))
        assertTrue(MOOD_PALETTE_ARGB.all { (_, argb) -> (argb ushr 24) == 0xFFL })
    }

    @Test
    fun builtinMoodSpecsExposeOpaqueLongArgbAndRespectKidsProfile() {
        val adult = veraMoodSpecs(kids = false)
        val kids = veraMoodSpecs(kids = true)

        assertEquals(12, adult.size)
        assertTrue(adult.all { (it.lightArgb ushr 24) == 0xFFL && (it.groundArgb ushr 24) == 0xFFL })
        assertTrue(adult.any { it.id == "scary" })
        assertTrue(adult.any { it.id == "date-night" })
        assertFalse(adult.any { it.id == "together" })

        val kidsIds = kids.map { it.id }.toSet()
        assertTrue("together" in kidsIds)
        assertFalse("scary" in kidsIds)
        assertFalse("date-night" in kidsIds)
        assertFalse("late-night" in kidsIds)
        assertFalse("emotional" in kidsIds)
        assertTrue(kids.all { (it.lightArgb ushr 24) == 0xFFL && (it.groundArgb ushr 24) == 0xFFL })
    }

    @Test
    fun togetherHasItsOwnArtworkEvenWhenTheCatalogSharesDateNight() {
        val together = JSONObject().put("id", "together").put("kidsSafe", true).put("icon", "datenight")
        val state = JSONObject().put("builtins", JSONArray().put(together))
        assertEquals("together", veraOrderedMoodSpecs(kids = true, state = state).single().icon)
        assertEquals("together", veraMoodSpecs(kids = true).single { it.id == "together" }.icon)
        assertEquals("datenight", veraMoodSpecs(kids = false).single { it.id == "date-night" }.icon)
        assertEquals("datenight", veraCustomMoodSpec(JSONObject().put("icon", "datenight")).icon)
    }

    @Test
    fun searchIconsCoverEveryMoodAndGenreAtBothSizes() {
        val moods = (veraMoodSpecs(kids = false) + veraMoodSpecs(kids = true)).map { it.icon }.toSet()
        val genres = listOf(
            "Action", "Adventure", "Animation", "Comedy", "Crime", "Documentary", "Drama",
            "Family", "Fantasy", "History", "Horror", "Music", "Mystery", "Romance",
            "Sci-Fi", "Thriller", "TV Movie", "War", "Western",
        ).map(::veraGenreIcon).toSet()
        assertEquals(13, moods.size)
        assertEquals(19, genres.size)
        assertEquals("action", veraGenreIcon("Action"))
        assertEquals("action", veraGenreIcon("Action & Adventure"))
        assertEquals(moods + genres, VERA_ICONS.keys)
        assertTrue("mindbending" in VERA_SMALL_ICONS)
        assertTrue(VERA_ICONS.keys.containsAll(VERA_SMALL_ICONS.keys))
        for ((key, shape) in VERA_ICONS) {
            assertSame(key, shape, veraIconShape(key, compact = false))
            val compact = VERA_SMALL_ICONS[key] ?: shape
            assertSame(key, compact, veraIconShape(key, compact = true))
            for (drawing in listOf(shape, compact)) {
                assertTrue(key, drawing.line.isNotEmpty() && drawing.line.all { it.isNotBlank() })
                assertEquals(key, key in moods, drawing.fill.isNotEmpty())
                if (key in genres) assertTrue(key, drawing.solid.isEmpty())
                for (path in drawing.fill + drawing.line + drawing.solid) {
                    assertTrue(key, PathParser().parsePathString(path).toNodes().isNotEmpty())
                }
            }
        }
    }

    @Test
    fun orderedMoodSpecsPlaceFavoritesThenCustomThenBuiltinsAndFilterKids() {
        val state = JSONObject()
            .put("favorites", JSONArray().put("cozy").put("custom_1"))
            .put("pinnedHome", JSONArray().put("custom_1"))
            .put(
                "custom",
                JSONArray()
                    .put(JSONObject().put("id", "custom_1").put("name", "Rainy Comfort").put("light", "#8bc4dc").put("ground", "#1b2b33").put("kidsSafe", true))
                    .put(JSONObject().put("id", "custom_2").put("name", "Midnight Noir").put("light", "#9eb3ef").put("ground", "#1d2438").put("kidsSafe", false))
            )

        val adultOrder = veraOrderedMoodSpecs(kids = false, state = state)
        assertEquals(listOf("cozy", "custom_1", "custom_2"), adultOrder.take(3).map { it.id })
        assertTrue(adultOrder[0].favorited)
        assertTrue(adultOrder[1].favorited)
        assertTrue(adultOrder[1].pinned)
        assertEquals(0xFF8BC4DCL, adultOrder[1].lightArgb)

        val kidsOrder = veraOrderedMoodSpecs(kids = true, state = state)
        assertEquals(listOf("cozy", "custom_1"), kidsOrder.take(2).map { it.id })
        assertFalse("unsafe custom mood filtered out for kids", kidsOrder.any { it.id == "custom_2" })
    }

    @Test
    fun brandSpecsAlwaysKeepEvenTwoColumnCountsAndRespectKidsSafety() {
        for (type in listOf("movie", "series", "all")) {
            for (kids in listOf(false, true)) {
                val brands = veraBrandSpecs(type, kids)
                assertTrue("brands($type, kids=$kids) must be non-empty", brands.isNotEmpty())
                assertEquals("brands($type, kids=$kids) must have even count for 2-column grid", 0, brands.size % 2)
                if (kids) assertTrue(brands.all { it.kidsSafe })
                assertTrue(brands.all { (it.groundArgb ushr 24) == 0xFFL && (it.lightArgb ushr 24) == 0xFFL })
            }
        }
        val allAdult = veraBrandSpecs("all", kids = false)
        assertFalse("first tile in All is a studio", allAdult[0].isNetwork)
        assertTrue("second tile in All is a network", allAdult[1].isNetwork)
        assertFalse("kids hides Blumhouse & HBO", veraBrandSpecs("all", kids = true).any { it.name == "HBO" || it.name == "A24" })
    }

    @Test
    fun spotlightDeduplicationPreventsSharedTitlesAndOmitsEmptyLoadedCards() {
        val shared = Title("tt1", "movie", "Shared Hit")
        val second = Title("tt2", "movie", "Second")
        val third = Title("tt3", "movie", "Third")
        val gem = Title("tt4", "movie", "Hidden Gem")

        val loaded = mapOf(
            "new" to listOf(shared, second, third),
            "gems" to listOf(shared, gem),
        )
        val deduped = veraDeduplicateSpotlights(VERA_SPOT_SPECS, loaded)
        assertEquals(2, deduped.size)
        assertEquals(listOf("tt1", "tt2", "tt3"), deduped[0].second!!.map { it.id })
        assertEquals(listOf("tt4"), deduped[1].second!!.map { it.id })

        // Card whose titles were all taken is omitted cleanly.
        val fullyOverlapped = veraDeduplicateSpotlights(
            VERA_SPOT_SPECS,
            mapOf("new" to listOf(shared), "gems" to listOf(shared)),
        )
        assertEquals(listOf("new"), fullyOverlapped.map { it.first.key })

        // Unloaded card stays present with null preview list.
        val pending = veraDeduplicateSpotlights(VERA_SPOT_SPECS, mapOf("new" to listOf(shared)))
        assertEquals(2, pending.size)
        assertNull(pending[1].second)
    }

    @Test
    fun browseCardPagesFollowTheTmdbKeyAndSkipSharedTitles() {
        val hit = Title("tt1", "movie", "Hit")
        val gem = Title("tt2", "movie", "Gem")
        val top = Title("tt3", "movie", "Top")

        // Without a TMDB key the card is Popular now alone, waiting until the popular row loads.
        val waiting = veraBrowseCardPages(false, emptyMap(), null)
        assertEquals(listOf("popular"), waiting.map { it.first.key })
        assertEquals("Popular now", waiting[0].first.title)
        assertNull(waiting[0].second)
        assertEquals(listOf("tt1"), veraBrowseCardPages(false, mapOf("new" to listOf(gem)), listOf(hit))[0].second!!.map { it.id })

        // With one, the pages run New, Gems, Popular now, Top rated; a page whose titles were all shown earlier drops out.
        val keyed = veraBrowseCardPages(
            true,
            mapOf("new" to listOf(hit), "gems" to listOf(gem), "rated" to listOf(hit, top)),
            listOf(hit),
        )
        assertEquals(listOf("new", "gems", "rated"), keyed.map { it.first.key })
        assertEquals(listOf("tt3"), keyed[2].second!!.map { it.id })
        assertEquals(listOf("new", "gems", "popular", "rated"), veraBrowseCardPages(true, emptyMap(), null).map { it.first.key })
        assertEquals(listOf("new", "gems", "rated"), VERA_BROWSE_CARD_LOADS.map { it.key })
    }

    @Test
    fun gridContextSpecResolvesLongArgbDotsAndSubtitlesOnJvm() {
        val newReleases = veraSpotFilters("new")(JSONObject().put("type", "movie"))
        val newCtx = veraGridContextSpec(newReleases, seeAll = false, kids = false, sort = "popular")
        assertEquals("New releases", newCtx.title)
        assertEquals(VERA_SPOT_NEW_LIGHT_ARGB, newCtx.dotArgb)

        val gems = veraSpotFilters("gems")(JSONObject().put("type", "all"))
        val gemsCtx = veraGridContextSpec(gems, seeAll = false, kids = false, sort = "popular")
        assertEquals("Hidden gems", gemsCtx.title)
        assertEquals(VERA_SPOT_GEMS_LIGHT_ARGB, gemsCtx.dotArgb)

        val customMood = JSONObject()
            .put("type", "movie")
            .put("preset", "Cozy")
            .put("base", JSONObject().put("mood", JSONObject().put("id", "custom_cozy").put("custom", true).put("line", "My custom cozy line").put("light", "#9eb3ef")))
        val customCtx = veraGridContextSpec(customMood, seeAll = false, kids = false, sort = "popular")
        assertEquals("My custom cozy line", customCtx.line)
        assertEquals(0xFF9EB3EFL, customCtx.dotArgb)

        val popularCtx = veraGridContextSpec(JSONObject().put("type", "movie"), seeAll = true, kids = false, sort = "popular")
        assertEquals("Popular now", popularCtx.title)
    }

    @Test
    fun subgenresDefaultGenresAndDiscoverRowGridRunOnJvm() {
        val adultSubs = veraVisibleMoodSubgenres(kids = false)
        val kidsSubs = veraVisibleMoodSubgenres(kids = true)
        assertTrue(adultSubs.size > kidsSubs.size)
        assertFalse(kidsSubs.any { it.adultOnly })

        val genres = listOf("Action", "Comedy", "Drama", "Horror", "Family", "Science Fiction", "Animation", "Kids")
            .mapIndexed { i, n -> JSONObject().put("id", "$i").put("name", n) }
        assertEquals(listOf("Action", "Comedy", "Drama", "Horror", "Science Fiction", "Animation"), veraDefaultFirstGenres(genres, kids = false).map { it.optString("name") })
        assertEquals(listOf("Action", "Comedy", "Drama", "Family", "Science Fiction", "Animation"), veraDefaultFirstGenres(genres, kids = true).map { it.optString("name") })
        assertEquals("scifi", veraGenreIcon("Sci-Fi & Fantasy"))

        val row = Row(0, "k", "Top Picks", "movie", "Cinemeta", "#/discover/https%3A%2F%2Fex.io/movie/top", Load.Ready, emptyList())
        val grid = veraRowGridPure(row.discover!!, listOf(row), decode = { it.replace("%3A", ":").replace("%2F", "/") }, takePendingMood = { null })
        assertNotNull(grid)
        assertEquals("Top Picks", grid!!.optString("preset"))
        assertEquals("https://ex.io|movie|top", grid.optString("catalog"))
    }

    @Test
    fun customMoodSpecPreservesIncludeAdultOnlyWhenNotKidsSafe() {
        val adultMoodObj = JSONObject()
            .put("id", "custom_adult")
            .put("name", "After Hours")
            .put("line", "Late night cinema")
            .put("kidsSafe", false)
            .put("includeAdult", true)
        val adultFilter = veraCustomMoodSpec(adultMoodObj).apply(JSONObject().put("type", "all"))
        val adultBase = adultFilter.getJSONObject("base")
        assertTrue("non-kids custom mood preserves includeAdult on base", adultBase.optBoolean("includeAdult"))
        assertTrue("non-kids custom mood preserves includeAdult on mood meta", adultBase.getJSONObject("mood").optBoolean("includeAdult"))

        val kidsMoodObj = JSONObject()
            .put("id", "custom_kids")
            .put("name", "Family Fun")
            .put("line", "Cozy family picks")
            .put("kidsSafe", true)
            .put("includeAdult", true)
        val kidsFilter = veraCustomMoodSpec(kidsMoodObj).apply(JSONObject().put("type", "all"))
        val kidsBase = kidsFilter.getJSONObject("base")
        assertFalse("kidsSafe custom mood strips includeAdult on base", kidsBase.optBoolean("includeAdult"))
        assertFalse("kidsSafe custom mood strips includeAdult on mood meta", kidsBase.getJSONObject("mood").optBoolean("includeAdult"))
    }
}
