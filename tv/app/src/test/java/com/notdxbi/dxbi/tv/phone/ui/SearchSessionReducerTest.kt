package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.search.SEARCH_EMPTY_PAGE_MAX_HOPS
import com.notdxbi.dxbi.tv.phone.ui.search.SearchBackendPort
import com.notdxbi.dxbi.tv.phone.ui.search.SearchGridKept
import com.notdxbi.dxbi.tv.phone.ui.search.SearchSessionAction
import com.notdxbi.dxbi.tv.phone.ui.search.SearchSessionEffect
import com.notdxbi.dxbi.tv.phone.ui.search.SearchSessionEngine
import com.notdxbi.dxbi.tv.phone.ui.search.SearchSessionState
import com.notdxbi.dxbi.tv.phone.ui.search.SearchSourcePinKind
import com.notdxbi.dxbi.tv.phone.ui.search.computeTypedPrefixNarrowing
import com.notdxbi.dxbi.tv.phone.ui.search.isPresetBlockedForKids
import com.notdxbi.dxbi.tv.phone.ui.search.reduceSearchSession
import com.notdxbi.dxbi.tv.phone.ui.search.searchFirstScreen
import com.notdxbi.dxbi.tv.phone.ui.search.searchOpensHome
import com.notdxbi.dxbi.tv.phone.ui.search.searchLaunchType
import com.notdxbi.dxbi.tv.phone.ui.search.searchWithoutAdult
import com.notdxbi.dxbi.tv.phone.ui.search.veraBrandGrid
import com.notdxbi.dxbi.tv.phone.ui.search.veraMoodSpecs
import com.notdxbi.dxbi.tv.phone.ui.search.veraPersonGrid
import com.notdxbi.dxbi.tv.phone.ui.search.veraSearchCacheKey
import com.notdxbi.dxbi.tv.phone.ui.search.veraSpotFilters
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Pure-JVM tests for SearchSessionReducer and SearchSessionEngine (Slice 1). */
class SearchSessionReducerTest {

    @Before
    fun setUp() {
        SearchGridKept.clear()
    }

    @After
    fun tearDown() {
        SearchGridKept.clear()
    }

    private fun movieGrid(extra: JSONObject.() -> Unit = {}): JSONObject =
        JSONObject()
            .put("type", "movie")
            .put("sort", "popular")
            .put("reverse", false)
            .put("genres", JSONObject())
            .put("decades", JSONArray())
            .put("languages", JSONArray())
            .put("rating", 0)
            .put("length", "any")
            .put("hideWatched", true)
            .put("unreleased", false)
            .apply(extra)

    private fun itemJson(id: String, type: String = "movie", name: String = "Title $id"): JSONObject =
        JSONObject().put("id", id).put("type", type).put("name", name)

    private class FakeSearchPort(
        val configHandler: suspend (String) -> JSONObject = { JSONObject().put("tmdb", true).put("keyed", true).put("genres", JSONArray()) },
        val browseHandler: suspend (JSONObject, Int, String) -> JSONObject = { _, _, _ -> JSONObject().put("items", JSONArray()).put("more", false) },
        val cachedGenresMap: Map<String, List<JSONObject>> = emptyMap(),
    ) : SearchBackendPort {
        val browseCalls = mutableListOf<Pair<Int, String>>()
        val cancelledRequests = mutableListOf<String>()
        val prefsSaved = mutableListOf<JSONObject>()
        var delayCount = 0
        private var reqCounter = 0

        override suspend fun callConfig(type: String): JSONObject = configHandler(type)
        override suspend fun callPrefs(filters: JSONObject): JSONObject? {
            prefsSaved.add(JSONObject(filters.toString()))
            return JSONObject().put("ok", true)
        }
        override suspend fun callBrowse(effective: JSONObject, page: Int, requestId: String): JSONObject {
            browseCalls.add(page to requestId)
            return browseHandler(effective, page, requestId)
        }
        override suspend fun callCancel(requestId: String) {
            cancelledRequests.add(requestId)
        }
        override fun cachedGenres(viewerId: String?, type: String): List<JSONObject> =
            cachedGenresMap[type].orEmpty()
        override fun isViewerStillActive(viewerId: String?, kids: Boolean): Boolean = true
        override fun newRequestId(): String = "req-${++reqCounter}"
        override suspend fun delayMs(ms: Long) {
            delayCount++
        }
    }

    @Test
    fun sourcePinBindsAndReleasesAcrossHomeMoodPersonBrandAndLeave() {
        val moodFilter = veraMoodSpecs(kids = false).first { it.id == "feel-good" }.apply(movieGrid())
        val base = SearchSessionState(viewerId = "v1", config = JSONObject().put("tmdb", true).put("keyed", true))

        val opened = reduceSearchSession(base, SearchSessionAction.OpenFromHome(moodFilter))
        assertTrue(opened.state.fromHome)
        assertTrue(opened.state.loading)
        assertEquals(SearchSourcePinKind.MOOD, opened.state.sourcePin?.kind)
        assertEquals("feel-good", opened.state.sourcePin?.key)
        assertTrue(opened.effects.contains(SearchSessionEffect.ClearLikeOf))

        val left = reduceSearchSession(opened.state, SearchSessionAction.LeaveList)
        assertTrue(left.state.dropped)
        assertTrue(left.state.seeAll)
        assertEquals(SearchSourcePinKind.BROWSE, left.state.sourcePin?.kind)
        assertEquals("votes", left.state.filters?.optString("sort"))

        val person = reduceSearchSession(base, SearchSessionAction.OpenPreset(veraPersonGrid(42, "Denis Villeneuve", "Director")))
        assertEquals(SearchSourcePinKind.PERSON, person.state.sourcePin?.kind)
        assertEquals("person:42", person.state.sourcePin?.key)

        val brand = reduceSearchSession(base, SearchSessionAction.OpenPreset(veraBrandGrid("network", 49, "HBO")))
        assertEquals(SearchSourcePinKind.BRAND, brand.state.sourcePin?.kind)
        assertEquals("network:49", brand.state.sourcePin?.key)

        val spot = reduceSearchSession(base, SearchSessionAction.OpenSpot("gems"))
        assertEquals(SearchSourcePinKind.SPOTLIGHT, spot.state.sourcePin?.kind)
        assertEquals("Hidden gems", spot.state.sourcePin?.label)
    }

    @Test
    fun typeTabSwitchingCarriesGenresDropsFilmLengthAndUsesCachedTabSynchronously() = runBlocking {
        val movieGenres = JSONArray()
            .put(JSONObject().put("id", "28").put("name", "Action"))
            .put(JSONObject().put("id", "878").put("name", "Science Fiction"))
        val seriesGenres = listOf(
            JSONObject().put("id", "10759").put("name", "Action & Adventure"),
            JSONObject().put("id", "10765").put("name", "Sci-Fi & Fantasy"),
        )
        val startFilter = movieGrid {
            put("genres", JSONObject().put("28", 1).put("878", -1))
            put("length", "short")
        }
        val expectedSeriesFilter = JSONObject(startFilter.toString())
            .put("type", "series")
            .put("length", "any")
            .put("genres", JSONObject().put("10759", 1).put("10765", -1))
        SearchGridKept.recordKids("v1", false)
        val seriesKey = veraSearchCacheKey("v1", expectedSeriesFilter)
        SearchGridKept.keep(seriesKey, listOf(itemJson("tt999", "series", "Cached Show")), page = 2, more = true, total = 40, hidden = 1, recipeSig = "sig-s")

        val port = FakeSearchPort(cachedGenresMap = mapOf("series" to seriesGenres))
        val engine = SearchSessionEngine(
            port,
            SearchSessionState(
                viewerId = "v1",
                viewerKids = false,
                config = JSONObject().put("tmdb", true).put("genres", movieGenres),
                filters = startFilter,
            ),
        )

        assertTrue("cached genres should allow synchronous switch", engine.trySwitchTypeSync("series"))
        assertEquals("series", engine.state.currentType)
        assertEquals("any", engine.state.filters?.optString("length"))
        assertEquals(1, engine.state.filters?.optJSONObject("genres")?.optInt("10759"))
        assertEquals(-1, engine.state.filters?.optJSONObject("genres")?.optInt("10765"))
        // Cached tab restored synchronously without loading flash!
        assertFalse(engine.state.loading)
        assertEquals(1, engine.state.rows.size)
        assertEquals("tt999", engine.state.rows.first().optString("id"))
        assertEquals(2, engine.state.page)
        assertEquals(seriesKey, engine.state.keptSkip?.cacheKey)
    }

    @Test
    fun staleAsyncTypeTabResponseIsDroppedWhenNewerTapWins() = runBlocking {
        val movieGenres = JSONArray().put(JSONObject().put("id", "28").put("name", "Action"))
        val gate = CompletableDeferred<JSONObject>()
        val port = FakeSearchPort(
            configHandler = { gate.await() },
            cachedGenresMap = mapOf("all" to listOf(JSONObject().put("id", "28").put("name", "Action"))),
        )
        val engine = SearchSessionEngine(
            port,
            SearchSessionState(
                viewerId = "v1",
                config = JSONObject().put("tmdb", true).put("genres", movieGenres),
                filters = movieGrid { put("genres", JSONObject().put("28", 1)) },
            ),
        )

        val slowSeriesTap = async(start = CoroutineStart.UNDISPATCHED) { engine.switchType("series") }
        // User taps "all" synchronously while "series" config request is still in flight.
        assertTrue(engine.trySwitchTypeSync("all"))
        assertEquals("all", engine.state.currentType)

        gate.complete(JSONObject().put("genres", JSONArray().put(JSONObject().put("id", "10759").put("name", "Action & Adventure"))))
        assertFalse("stale async switch must be ignored", slowSeriesTap.await())
        assertEquals("all", engine.state.currentType)
    }

    @Test
    fun kidsRestrictionEvictsBlockedAdultAndCustomMoodsAndKidsOnlyMoodsOnAdult() {
        val scary = veraMoodSpecs(kids = false).first { it.id == "scary" }.apply(movieGrid())
        val feelGood = veraMoodSpecs(kids = false).first { it.id == "feel-good" }.apply(movieGrid())
        val together = veraMoodSpecs(kids = true).first { it.id == "together" }.apply(movieGrid())
        val customUnsafe = movieGrid {
            put("preset", "Midnight Slashers")
            put("base", JSONObject().put("mood", JSONObject().put("id", "custom_1").put("custom", true).put("kidsSafe", false)))
        }

        assertTrue(isPresetBlockedForKids(scary, kids = true))
        assertTrue(isPresetBlockedForKids(customUnsafe, kids = true))
        assertFalse(isPresetBlockedForKids(feelGood, kids = true))
        assertTrue(isPresetBlockedForKids(together, kids = false))
        assertFalse(isPresetBlockedForKids(together, kids = true))

        val initial = SearchSessionState(
            viewerId = "v1",
            viewerKids = false,
            filters = scary,
            rows = listOf(itemJson("tt1")),
            page = 3,
            loadedPage = 3,
            rowTabs = listOf("all", "movie"),
        )
        val evicted = reduceSearchSession(initial, SearchSessionAction.SyncKids(kids = true, cacheFlipped = true)).state
        assertTrue(evicted.viewerKids)
        assertTrue(evicted.rows.isEmpty())
        assertEquals(1, evicted.page)
        assertEquals(0, evicted.loadedPage)
        assertEquals(1, evicted.reload)
        assertTrue("blocked preset evicted back to home", evicted.filters!!.isNull("preset"))
        assertNull(evicted.rowTabs)
        assertNull(evicted.sourcePin)
    }

    @Test
    fun emptyPagePagingGuardStopsAfterThreeHopsAndMarksLimitReached() = runBlocking {
        val port = FakeSearchPort(
            browseHandler = { _, _, _ ->
                // Every page returns 0 visible items (e.g. all watched) while claiming more = true.
                JSONObject().put("items", JSONArray()).put("more", true).put("hidden", 20)
            }
        )
        val engine = SearchSessionEngine(
            port,
            SearchSessionState(viewerId = "v1", filters = movieGrid(), page = 1),
        )

        engine.loadBrowsePage(nameSearch = false)

        // Page 1 + 3 hops = 4 total browse calls (pages 1, 2, 3, 4), then capped!
        assertEquals(SEARCH_EMPTY_PAGE_MAX_HOPS + 1, port.browseCalls.size)
        assertEquals(listOf(1, 2, 3, 4), port.browseCalls.map { it.first })
        assertTrue(engine.state.emptyHopLimitReached)
        assertEquals(4, engine.state.loadedPage)
        assertEquals(80, engine.state.hidden)
        assertFalse(engine.state.loading)
        assertTrue(port.cancelledRequests.isNotEmpty())
    }

    @Test
    fun recipeSigInvalidationMidPaginationClearsCacheAndRestartsFromPageOne() = runBlocking {
        SearchGridKept.recordKids("v1", false)
        SearchGridKept.keep("v1|stale", listOf(itemJson("ttOld")), 1, false, 1, 0, recipeSig = "sig-v1")

        var calls = 0
        var rowsBeforeFreshPage1: List<String>? = null
        var hiddenBeforeFreshPage1: Int? = null
        lateinit var engine: SearchSessionEngine
        val port = FakeSearchPort(
            browseHandler = { _, page, _ ->
                calls++
                if (page == 2 && calls == 1) {
                    // Server reports updated mood recipe on page 2 -> must restart from page 1!
                    JSONObject().put("items", JSONArray().put(itemJson("ttStalePage2"))).put("more", true).put("recipeSig", "sig-v2")
                } else {
                    rowsBeforeFreshPage1 = engine.state.rows.map { it.optString("id") }
                    hiddenBeforeFreshPage1 = engine.state.hidden
                    JSONObject().put("items", JSONArray().put(itemJson("ttFreshPage1"))).put("more", true).put("recipeSig", "sig-v2").put("total", 50).put("hidden", 1)
                }
            }
        )
        engine = SearchSessionEngine(
            port,
            SearchSessionState(
                viewerId = "v1",
                filters = movieGrid(),
                rows = listOf(itemJson("ttOldPage1")),
                hidden = 4,
                page = 2,
                loadedPage = 1,
                activeRecipeSig = "sig-v1",
            ),
        )

        engine.loadBrowsePage(nameSearch = false)

        assertEquals(listOf(2, 1), port.browseCalls.map { it.first })
        assertEquals("existing rows stay visible while restarted page 1 loads", listOf("ttOldPage1"), rowsBeforeFreshPage1)
        assertEquals("existing hidden count stays visible while restarted page 1 loads", 4, hiddenBeforeFreshPage1)
        assertEquals("sig-v2", engine.state.activeRecipeSig)
        assertEquals(1, engine.state.loadedPage)
        assertEquals(listOf("ttFreshPage1"), engine.state.rows.map { it.optString("id") })
        assertEquals(1, engine.state.hidden)
        assertNull("stale cache cleared on recipeSig mismatch", SearchGridKept.of("v1|stale"))
        assertEquals(50, engine.state.total)
    }

    @Test
    fun pendingBrowseResponsePollsUntilReadyAndAppliesRows() = runBlocking {
        var attempt = 0
        val port = FakeSearchPort(
            browseHandler = { _, _, _ ->
                attempt++
                if (attempt == 1) {
                    JSONObject().put("items", JSONArray()).put("pending", true).put("more", true)
                } else {
                    JSONObject().put("items", JSONArray().put(itemJson("ttReady"))).put("pending", false).put("more", false).put("total", 1)
                }
            }
        )
        val engine = SearchSessionEngine(port, SearchSessionState(viewerId = "v1", filters = movieGrid(), page = 1))

        engine.loadBrowsePage(nameSearch = false)

        assertEquals(1, port.delayCount)
        assertEquals(2, port.browseCalls.size)
        assertEquals(listOf("ttReady"), engine.state.rows.map { it.optString("id") })
        assertFalse(engine.state.more)
        assertFalse(engine.state.loading)
    }

    @Test
    fun keptResultsGoByAdultAsItIsNow() {
        val marked = Title.from(JSONObject("""{"id":"tt1","type":"movie","name":"A","adult":true}"""))
        val clean = Title.from(JSONObject("""{"id":"tt2","type":"movie","name":"B"}"""))
        assertEquals(listOf(true, false), listOf(marked.adult, clean.adult))
        val both = listOf(marked, clean)
        assertEquals(listOf(clean), searchWithoutAdult(both, adultOn = false))
        assertTrue(both === searchWithoutAdult(both, adultOn = true))
        val only = listOf(clean)
        assertTrue(only === searchWithoutAdult(only, adultOn = false))
    }

    @Test
    fun typedPrefixNarrowingFiltersCachedHitsSynchronously() {
        val prev = listOf(
            Title("tt1160419", "movie", "Dune", year = "2021"),
            Title("tt15239678", "movie", "Dune: Part Two", year = "2024"),
            Title("tt0107290", "movie", "Dunkirk", year = "2017"),
        )
        val narrowed = computeTypedPrefixNarrowing("dune", prevQuery = "dun", prevTitles = prev)
        assertNotNull(narrowed)
        assertEquals(listOf("Dune", "Dune: Part Two"), narrowed!!.first.map { it.name })
        assertTrue(narrowed.second.any { it.name == "Dune" })

        // Unrelated or shorter query does not reuse previous results.
        assertNull(computeTypedPrefixNarrowing("du", prevQuery = "dun", prevTitles = prev))
        assertNull(computeTypedPrefixNarrowing("matrix", prevQuery = "dun", prevTitles = prev))
    }

    @Test
    fun filterSheetApplyResetAndEditRowUndoStayConsistent() {
        val port = FakeSearchPort()
        val f = veraSpotFilters("new")(movieGrid())
        val engine = SearchSessionEngine(
            port,
            SearchSessionState(
                viewerId = "v1",
                filters = f,
                openedType = "movie",
                rows = listOf(itemJson("tt1"), itemJson("tt2")),
                loadedPage = 1,
                more = false,
            ),
        )

        val undo = engine.editRow("tt1", countHidden = true) { null }
        assertEquals(listOf("tt2"), engine.state.rows.map { it.optString("id") })
        assertEquals(1, engine.state.hidden)
        assertTrue("tt1" in engine.state.gone)

        undo()
        assertEquals(listOf("tt1", "tt2"), engine.state.rows.map { it.optString("id") })
        assertEquals(0, engine.state.hidden)
        assertFalse("tt1" in engine.state.gone)

        val rated = JSONObject(f.toString()).put("rating", 8).put("type", "series")
        engine.dispatch(SearchSessionAction.ApplyFilterSheet(rated))
        assertEquals(8, engine.state.filters?.optInt("rating"))
        assertEquals("series", engine.state.currentType)

        engine.dispatch(SearchSessionAction.ResetGrid)
        assertEquals(0, engine.state.filters?.optInt("rating"))
        assertEquals("movie", engine.state.currentType)
        assertEquals("New releases", engine.state.filters?.optString("preset"))
    }

    @Test
    fun searchHomeShowsWhileTheFirstConfigLoadsNotTheBrowsingGrid() {
        // the first Search tap after launch: no filters until veraSearchConfig answers
        assertTrue(searchFirstScreen("", null, false, null))
        // that config failed: the grid's error and Try again show
        assertFalse(searchFirstScreen("", null, false, null, failed = true))
        // Popular's grid asked for, typed text, and a non-Home filter stay as they were
        assertFalse(searchFirstScreen("", null, true, null))
        assertFalse(searchFirstScreen("dune", null, false, null))
        assertFalse(searchFirstScreen("", null, false, JSONObject().put("genres", JSONObject().put("28", 1))))
        assertTrue(searchFirstScreen("", null, false, JSONObject().put("type", "movie")))
    }

    @Test
    fun savedPrefsSayWhetherSearchOpensAtHomeBeforeTheirConfigComesBack() {
        // nothing saved, or plain prefs: Home
        assertTrue(searchOpensHome(null))
        assertTrue(searchOpensHome(JSONObject().put("type", "movie").put("sort", "popular").put("genres", JSONObject())))
        // a saved mood opens Home too (the mood itself is not reopened)
        assertTrue(searchOpensHome(JSONObject().put("type", "movie").put("preset", "Midnight Slashers").put("genres", JSONObject().put("27", 1))))
        // a saved Browse grid: a genre, a sort, a catalog
        assertFalse(searchOpensHome(JSONObject().put("type", "movie").put("genres", JSONObject().put("28", 1))))
        assertFalse(searchOpensHome(JSONObject().put("type", "series").put("sort", "rating")))
        assertFalse(searchOpensHome(JSONObject().put("type", "movie").put("catalog", "https://x/manifest.json|movie|top")))
    }

    @Test
    fun savedPrefsGiveTheTabHomeOpensOnBeforeTheirConfigComesBack() {
        assertEquals(null, searchLaunchType(null))
        assertEquals("all", searchLaunchType(JSONObject().put("type", "all").put("sort", "popular")))
        assertEquals("series", searchLaunchType(JSONObject().put("type", "series").put("preset", "Cozy")))
        assertEquals("series", searchLaunchType(JSONObject().put("type", "anime")))
    }

    @Test
    fun cancelledBrowseLoadDoesNotClearLoadingForNewerSameKeyLoad() = runBlocking {
        val firstStarted = CompletableDeferred<Unit>()
        val firstGate = CompletableDeferred<Unit>()
        val secondStarted = CompletableDeferred<Unit>()
        val secondGate = CompletableDeferred<Unit>()
        var call = 0
        val port = FakeSearchPort(
            browseHandler = { _, _, _ ->
                when (++call) {
                    1 -> {
                        firstStarted.complete(Unit)
                        firstGate.await()
                        JSONObject().put("items", JSONArray().put(itemJson("ttFirst"))).put("more", false)
                    }
                    else -> {
                        secondStarted.complete(Unit)
                        secondGate.await()
                        JSONObject().put("items", JSONArray().put(itemJson("ttSecond"))).put("more", false)
                    }
                }
            },
        )
        val engine = SearchSessionEngine(port, SearchSessionState(viewerId = "v1", filters = movieGrid(), page = 1))

        val firstJob = launch { engine.loadBrowsePage(nameSearch = false) }
        firstStarted.await()
        assertTrue(engine.state.loading)

        // Start a retry for the exact same cacheKey before cancelling the older load.
        engine.dispatch(SearchSessionAction.Retry)
        val secondJob = launch { engine.loadBrowsePage(nameSearch = false) }
        secondStarted.await()

        firstJob.cancel()
        firstJob.join()

        // The cancelled older load's finally must NOT clear loading while the newer load is in flight.
        assertTrue("newer same-key browse load stays loading", engine.state.loading)

        secondGate.complete(Unit)
        secondJob.join()

        assertFalse(engine.state.loading)
        assertEquals(listOf("ttSecond"), engine.state.rows.map { it.optString("id") })
    }
}
