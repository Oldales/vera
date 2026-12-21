package com.notdxbi.dxbi.tv.phone.ui

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.ui.search.SearchGridKept
import com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchMemory
import com.notdxbi.dxbi.tv.phone.ui.search.VeraTypeTabsLayout
import com.notdxbi.dxbi.tv.phone.ui.search.veraSearchCacheKey
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabPagerMath

class VeraTabPagerRtlAndCacheTest {
    @Test
    fun stillTranslationCancelsPagerSlideInLtrAndRtl() {
        val width = 1080

        // At rest on page 0: both LTR and RTL stay at 0
        assertEquals(0f, VeraTabPagerMath.stillTranslationX(progress = 0f, index = 0, width = width, isRtl = false), 0.001f)
        assertEquals(0f, VeraTabPagerMath.stillTranslationX(progress = 0f, index = 0, width = width, isRtl = true), 0.001f)

        // Halfway between page 0 and page 1:
        // LTR: page 0 moved -540px, needs +540px; page 1 sits at +540px, needs -540px
        assertEquals(540f, VeraTabPagerMath.stillTranslationX(progress = 0.5f, index = 0, width = width, isRtl = false), 0.001f)
        assertEquals(-540f, VeraTabPagerMath.stillTranslationX(progress = 0.5f, index = 1, width = width, isRtl = false), 0.001f)

        // RTL: HorizontalPager moves page 0 +540px to the right, needs -540px; page 1 sits at -540px, needs +540px
        assertEquals(-540f, VeraTabPagerMath.stillTranslationX(progress = 0.5f, index = 0, width = width, isRtl = true), 0.001f)
        assertEquals(540f, VeraTabPagerMath.stillTranslationX(progress = 0.5f, index = 1, width = width, isRtl = true), 0.001f)

        // Non-paged (index = -1) or unmeasured width: always 0
        assertEquals(0f, VeraTabPagerMath.stillTranslationX(progress = 0.5f, index = -1, width = width, isRtl = true), 0.001f)
        assertEquals(0f, VeraTabPagerMath.stillTranslationX(progress = 0.5f, index = 1, width = 0, isRtl = true), 0.001f)
    }

    @Test
    fun typeTabsRelativeStartMirrorsPhysicalPositionInRtl() {
        // 3 tabs: All (100px), Films (120px), Series (140px), total parentWidth = 360px
        val parentW = 360f

        // LTR physical positions match relative starts [0, 100, 220]
        assertEquals(0f, VeraTypeTabsLayout.relativeStart(0f, 100f, parentW, isRtl = false), 0.001f)
        assertEquals(100f, VeraTypeTabsLayout.relativeStart(100f, 120f, parentW, isRtl = false), 0.001f)
        assertEquals(220f, VeraTypeTabsLayout.relativeStart(220f, 140f, parentW, isRtl = false), 0.001f)

        // RTL physical positions after placeRelative are [260, 140, 0] -> relative starts must recover [0, 100, 220]
        // so b.placeRelative(start + pad, ...) places the underline directly under each RTL tab without double-mirroring.
        assertEquals(0f, VeraTypeTabsLayout.relativeStart(260f, 100f, parentW, isRtl = true), 0.001f)
        assertEquals(100f, VeraTypeTabsLayout.relativeStart(140f, 120f, parentW, isRtl = true), 0.001f)
        assertEquals(220f, VeraTypeTabsLayout.relativeStart(0f, 140f, parentW, isRtl = true), 0.001f)
    }

    @Test
    fun searchCacheKeyCanonicalizesTransientFieldsAndKeyOrder() {
        val original = JSONObject()
            .put("type", "all")
            .put("sort", "votes")
            .put("reverse", false)
            .put("genres", JSONObject())
            .put("decades", JSONArray())
            .put("languages", JSONArray())
            .put("rating", 0)
            .put("hideWatched", true)
            .put("unreleased", false)

        // Same filter after round-tripping through searchTypeSwitch (different key order, explicit length="any", empty genreNames={})
        val roundTripped = JSONObject()
            .put("unreleased", false)
            .put("hideWatched", true)
            .put("rating", 0)
            .put("length", "any")
            .put("languages", JSONArray())
            .put("decades", JSONArray())
            .put("genres", JSONObject())
            .put("genreNames", JSONObject())
            .put("reverse", false)
            .put("sort", "votes")
            .put("type", "all")

        assertEquals(
            veraSearchCacheKey("viewer1", original),
            veraSearchCacheKey("viewer1", roundTripped),
        )

        // Distinct type, viewer, sort, or non-default length must never collide
        assertNotEquals(
            veraSearchCacheKey("viewer1", original),
            veraSearchCacheKey("viewer1", JSONObject(original.toString()).put("type", "movie")),
        )
        assertNotEquals(
            veraSearchCacheKey("viewer1", original),
            veraSearchCacheKey("viewer2", original),
        )
        assertNotEquals(
            veraSearchCacheKey("viewer1", original),
            veraSearchCacheKey("viewer1", JSONObject(original.toString()).put("length", "short")),
        )
    }

    @Test
    fun keptGridsUpdateInPlaceOnWatchedAndHideWithoutLosingPages() {
        SearchGridKept.clear()
        SearchGridKept.recordKids("v1", false)
        val filmsKey = veraSearchCacheKey("v1", JSONObject().put("type", "movie").put("hideWatched", true))
        val allKey = veraSearchCacheKey("v1", JSONObject().put("type", "all").put("hideWatched", true))
        val showWatchedKey = veraSearchCacheKey("v1", JSONObject().put("type", "movie").put("hideWatched", false))

        val rows = listOf(
            JSONObject().put("id", "tt0245429").put("type", "movie").put("watched", false),
            JSONObject().put("id", "tmdb:123").put("type", "movie").put("watched", false),
            JSONObject().put("id", "tmdb:123").put("type", "series").put("watched", false),
        )
        SearchGridKept.keep(filmsKey, rows.take(2), page = 4, more = true, total = 100, hidden = 0, hideWatched = true)
        SearchGridKept.keep(allKey, rows, page = 2, more = true, total = 200, hidden = 0, hideWatched = true)
        SearchGridKept.keep(showWatchedKey, rows.take(2), page = 3, more = true, total = 100, hidden = 0, hideWatched = false)

        // Marking a film watched removes it from hideWatched grids while preserving page=4 and updates non-hiding grids in-place
        VeraSearchMemory.onTitleWatched("v1", "movie", "tt0245429", watched = true)
        val fAfterWatch = SearchGridKept.of(filmsKey, kids = false)!!
        assertEquals(4, fAfterWatch.page)
        assertEquals(1, fAfterWatch.hidden)
        assertEquals(listOf("tmdb:123"), fAfterWatch.rows.map { it.optString("id") })

        val swAfterWatch = SearchGridKept.of(showWatchedKey, kids = false)!!
        assertEquals(3, swAfterWatch.page)
        assertEquals(2, swAfterWatch.rows.size)
        assertEquals(true, swAfterWatch.rows.first { it.optString("id") == "tt0245429" }.optBoolean("watched"))

        // Unmarking watched (Undo) restores the row at its original index, resets watched=false, and decrements hidden
        VeraSearchMemory.onTitleWatched("v1", "movie", "tt0245429", watched = false)
        val fAfterUnwatch = SearchGridKept.of(filmsKey, kids = false)!!
        assertEquals(4, fAfterUnwatch.page)
        assertEquals(0, fAfterUnwatch.hidden)
        assertEquals(listOf("tt0245429", "tmdb:123"), fAfterUnwatch.rows.map { it.optString("id") })
        assertEquals(false, fAfterUnwatch.rows.first().optBoolean("watched"))
        assertEquals(false, SearchGridKept.of(showWatchedKey, kids = false)!!.rows.first().optBoolean("watched"))

        // Hiding movie tmdb:123 does NOT remove series tmdb:123 in the All grid
        VeraSearchMemory.onTitleHidden("v1", "movie", "tmdb:123", hidden = true)
        val allAfterHide = SearchGridKept.of(allKey, kids = false)!!
        assertEquals(listOf("movie:tt0245429", "series:tmdb:123"), allAfterHide.rows.map { "${it.optString("type")}:${it.optString("id")}" })
        assertEquals(4, SearchGridKept.of(filmsKey, kids = false)!!.page)
        assertEquals(listOf("tt0245429"), SearchGridKept.of(filmsKey, kids = false)!!.rows.map { it.optString("id") })

        // Undo hide restores movie tmdb:123 at its original index while keeping page counts intact
        VeraSearchMemory.onTitleHidden("v1", "movie", "tmdb:123", hidden = false)
        val allAfterUnhide = SearchGridKept.of(allKey, kids = false)!!
        assertEquals(
            listOf("movie:tt0245429", "movie:tmdb:123", "series:tmdb:123"),
            allAfterUnhide.rows.map { "${it.optString("type")}:${it.optString("id")}" },
        )
        assertEquals(listOf("tt0245429", "tmdb:123"), SearchGridKept.of(filmsKey, kids = false)!!.rows.map { it.optString("id") })

        SearchGridKept.clear()
    }
}
