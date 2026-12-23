package com.notdxbi.dxbi.tv.tvui

import com.notdxbi.dxbi.tv.phone.CatalogAgePipeline
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.PendingAgeItem
import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.SearchRequest
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.VeraPlayAnswer
import com.notdxbi.dxbi.tv.phone.net.AgeState
import com.notdxbi.dxbi.tv.phone.net.RulesSnapshot
import com.notdxbi.dxbi.tv.phone.net.VeraAddonClient
import com.notdxbi.dxbi.tv.phone.net.filterItems
import com.notdxbi.dxbi.tv.phone.ui.search.SearchAnswer
import com.notdxbi.dxbi.tv.phone.ui.search.searchAiKeys
import com.notdxbi.dxbi.tv.phone.ui.search.searchBest
import com.notdxbi.dxbi.tv.phone.ui.search.searchMatch
import com.notdxbi.dxbi.tv.phone.ui.search.searchMergeSeries
import com.notdxbi.dxbi.tv.phone.ui.search.searchRanked
import com.notdxbi.dxbi.tv.phone.ui.search.searchTops
import com.notdxbi.dxbi.tv.phone.ui.search.veraBrandSpecs
import com.notdxbi.dxbi.tv.phone.ui.search.veraOrderedMoodSpecs
import com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvBox
import com.notdxbi.dxbi.tv.tvui.focus.TvDir
import com.notdxbi.dxbi.tv.tvui.focus.TvFocus
import com.notdxbi.dxbi.tv.tvui.focus.TvFocusRules
import com.notdxbi.dxbi.tv.tvui.focus.TvGroup
import com.notdxbi.dxbi.tv.tvui.focus.TvItem
import com.notdxbi.dxbi.tv.tvui.focus.TvPage
import com.notdxbi.dxbi.tv.tvui.search.TV_SEARCH_KBD_EDGE
import com.notdxbi.dxbi.tv.tvui.search.TV_SEARCH_LETTER_ROWS
import com.notdxbi.dxbi.tv.tvui.search.TV_SEARCH_LETTER_TAIL
import com.notdxbi.dxbi.tv.tvui.search.TV_SEARCH_MAX_IDLE_MOODS
import com.notdxbi.dxbi.tv.tvui.search.TV_SEARCH_NUMBER_ROWS
import com.notdxbi.dxbi.tv.tvui.search.TV_SEARCH_NUMBER_TAIL
import com.notdxbi.dxbi.tv.tvui.search.TvSearchAction
import com.notdxbi.dxbi.tv.tvui.search.TvSearchPhase
import com.notdxbi.dxbi.tv.tvui.search.TvSearchRightGroup
import com.notdxbi.dxbi.tv.tvui.search.formatRuntimeMinutes
import com.notdxbi.dxbi.tv.tvui.search.tvSearchAppend
import com.notdxbi.dxbi.tv.tvui.search.tvSearchBackspace
import com.notdxbi.dxbi.tv.tvui.search.tvSearchEffectiveAnswer
import com.notdxbi.dxbi.tv.tvui.search.tvSearchFieldDisplay
import com.notdxbi.dxbi.tv.tvui.search.tvSearchGenreFilter
import com.notdxbi.dxbi.tv.tvui.search.tvSearchGenres
import com.notdxbi.dxbi.tv.tvui.search.tvSearchHardwareDeleteGoesBack
import com.notdxbi.dxbi.tv.tvui.search.tvSearchIdleMoods
import com.notdxbi.dxbi.tv.tvui.search.tvSearchInRightPane
import com.notdxbi.dxbi.tv.tvui.search.tvSearchOpensDiscover
import com.notdxbi.dxbi.tv.tvui.search.tvSearchOrderForDisplay
import com.notdxbi.dxbi.tv.tvui.search.tvSearchPhase
import com.notdxbi.dxbi.tv.tvui.search.tvSearchRankForDisplay
import com.notdxbi.dxbi.tv.tvui.search.tvSearchRightTarget
import com.notdxbi.dxbi.tv.tvui.search.tvSearchShowCloseTo
import com.notdxbi.dxbi.tv.tvui.search.tvSearchShowMoods
import com.notdxbi.dxbi.tv.tvui.search.tvSearchSlug
import com.notdxbi.dxbi.tv.tvui.search.tvSearchSplitTopAndMore
import com.notdxbi.dxbi.tv.tvui.search.tvSearchTitleFacts
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Pure rules & phone-parity checks for native TV Search (mirrors `vera/proofs/TvSearchSpec.lean`). */
class TvSearchRulesTest {

    @Test
    fun `query editing drops leading space and backspaces cleanly`() {
        assertEquals("", tvSearchAppend("", ' '))
        assertEquals("d", tvSearchAppend("", 'd'))
        assertEquals("d ", tvSearchAppend("d", ' '))
        assertEquals("d", tvSearchBackspace("d "))
        assertEquals("", tvSearchBackspace("d"))
        assertEquals("", tvSearchBackspace(""))
        assertTrue(tvSearchHardwareDeleteGoesBack(""))
        assertFalse(tvSearchHardwareDeleteGoesBack("d"))
    }

    @Test
    fun `long query display keeps tail visible with ellipsis`() {
        assertEquals("dune", tvSearchFieldDisplay("dune", maxChars = 10))
        assertEquals("…the rings", tvSearchFieldDisplay("lord of the rings", maxChars = 9))
    }

    @Test
    fun `keyboard layouts have all letters, digits, mockup signs, unique ids, and no gaps`() {
        val letters = (TV_SEARCH_LETTER_ROWS.flatten() + TV_SEARCH_LETTER_TAIL)
        assertEquals(('a'..'z').toList(), letters.map { it.char })
        assertTrue(TV_SEARCH_LETTER_ROWS.all { it.size == 6 })
        assertEquals(2, TV_SEARCH_LETTER_TAIL.size)

        val numbers = (TV_SEARCH_NUMBER_ROWS.flatten() + TV_SEARCH_NUMBER_TAIL)
        assertTrue(TV_SEARCH_NUMBER_ROWS.all { it.size == 6 })
        assertEquals(2, TV_SEARCH_NUMBER_TAIL.size)
        for (c in "1234567890-&:!?.".toList()) {
            assertTrue("missing sign $c", numbers.any { it.char == c })
        }

        val idRegex = Regex("^[a-z]+(-[a-z0-9]+)+$")
        val allIds = (letters + numbers).map { it.id }
        assertEquals(allIds.size, allIds.toSet().size)
        for (id in allIds) assertTrue("bad id $id", idRegex.matches(id))

        // Left on col 0 and Right on last col (when right pane is empty) stop at keyboard edge instead of wrapping
        val kbd = TvGroup(
            "kbd", TvAxis.GRID,
            listOf(
                TvItem("k-a", TvBox(72f, 228f, 145f, 294f)),
                TvItem("k-f", TvBox(467f, 228f, 540f, 294f)),
                TvItem("k-g", TvBox(72f, 300f, 145f, 366f)),
                TvItem("k-l", TvBox(467f, 300f, 540f, 366f)),
                TvItem("k-m", TvBox(72f, 372f, 145f, 438f)),
            ),
            remembers = true, pane = "kbd", left = TV_SEARCH_KBD_EDGE, right = "hit",
        )
        val hit = TvGroup("hit", TvAxis.X, listOf(TvItem("q-top", TvBox(620f, 132f, 1800f, 396f))), pane = "res", left = "kbd")
        val page = TvPage(listOf(kbd, hit))
        assertNull(TvFocusRules.move(page, TvFocus().moved(page, "k-g"), "k-a", TvDir.LEFT))
        assertEquals("q-top", TvFocusRules.move(page, TvFocus().moved(page, "k-f"), "k-a", TvDir.RIGHT))
        assertEquals("k-f", TvFocusRules.move(page, TvFocus().moved(page, "k-f").moved(page, "q-top"), "k-a", TvDir.LEFT))

        // When right pane is empty (e.g. loading or empty results), right uses TV_SEARCH_KBD_EDGE and never wraps k-l -> k-m
        val kbdAlone = kbd.copy(right = TV_SEARCH_KBD_EDGE)
        val loadingPage = TvPage(listOf(kbdAlone))
        assertNull(TvFocusRules.move(loadingPage, TvFocus().moved(loadingPage, "k-l"), "k-a", TvDir.RIGHT))
    }

    @Test
    fun `view phase and close-to eligibility follow TvSearchSpec`() {
        assertEquals(TvSearchPhase.IDLE, tvSearchPhase(0, hasHits = false, hasPeople = false, searching = false, answer = SearchAnswer.View.Empty))
        assertEquals(TvSearchPhase.IDLE, tvSearchPhase(1, hasHits = true, hasPeople = true, searching = false, answer = SearchAnswer.View.Results))
        assertEquals(TvSearchPhase.RESULTS, tvSearchPhase(4, hasHits = true, hasPeople = false, searching = true, answer = SearchAnswer.View.AllFailed))
        assertEquals(TvSearchPhase.RESULTS, tvSearchPhase(4, hasHits = false, hasPeople = true, searching = false, answer = SearchAnswer.View.Empty))
        assertEquals(TvSearchPhase.LOADING, tvSearchPhase(4, hasHits = false, hasPeople = false, searching = true, answer = SearchAnswer.View.Empty))
        assertEquals(TvSearchPhase.LOADING, tvSearchPhase(4, hasHits = false, hasPeople = false, searching = false, answer = SearchAnswer.View.Loading))
        assertEquals(TvSearchPhase.ALL_FAILED, tvSearchPhase(4, hasHits = false, hasPeople = false, searching = false, answer = SearchAnswer.View.AllFailed))
        assertEquals(TvSearchPhase.EMPTY, tvSearchPhase(4, hasHits = false, hasPeople = false, searching = false, answer = SearchAnswer.View.Empty))
        assertEquals(TvSearchPhase.EMPTY, tvSearchPhase(4, hasHits = false, hasPeople = false, searching = false, answer = SearchAnswer.View.PartialFailed))

        // Regression: a late/AI row still Loading must not block AllFailed once ordinary sources have all failed
        val failedWithLate = listOf(
            Row(0, "cinemeta/movie", "Popular", "movie", "Cinemeta", null, Load.Err, emptyList(), late = false),
            Row(1, "kitsu/anime", "Kitsu", "series", "Kitsu", null, Load.Loading, emptyList(), late = true),
        )
        val view = SearchAnswer.classify(SearchAnswer.sources(failedWithLate), titles = false, rec = false)
        assertEquals(SearchAnswer.View.AllFailed, view)
        assertEquals(TvSearchPhase.ALL_FAILED, tvSearchPhase(9, hasHits = false, hasPeople = false, searching = view == SearchAnswer.View.Loading, answer = view))

        // Loading timeout converts hung Loading -> AllFailed (unless hits arrive) while preserving settled states
        assertEquals(SearchAnswer.View.AllFailed, tvSearchEffectiveAnswer(SearchAnswer.View.Loading, timedOut = true))
        assertEquals(SearchAnswer.View.Loading, tvSearchEffectiveAnswer(SearchAnswer.View.Loading, timedOut = false))
        assertEquals(SearchAnswer.View.Empty, tvSearchEffectiveAnswer(SearchAnswer.View.Empty, timedOut = true))
        assertEquals(SearchAnswer.View.Results, tvSearchEffectiveAnswer(SearchAnswer.View.Results, timedOut = true))
        assertEquals(
            TvSearchPhase.ALL_FAILED,
            tvSearchPhase(4, hasHits = false, hasPeople = false, searching = false, answer = tvSearchEffectiveAnswer(SearchAnswer.View.Loading, timedOut = true)),
        )
        assertEquals(
            TvSearchPhase.RESULTS,
            tvSearchPhase(4, hasHits = true, hasPeople = false, searching = false, answer = tvSearchEffectiveAnswer(SearchAnswer.View.Loading, timedOut = true)),
        )

        assertTrue(tvSearchShowCloseTo(TvSearchPhase.EMPTY))
        assertFalse(tvSearchShowCloseTo(TvSearchPhase.RESULTS))
        assertFalse(tvSearchShowCloseTo(TvSearchPhase.IDLE))
        assertFalse(tvSearchShowCloseTo(TvSearchPhase.LOADING))
        assertFalse(tvSearchShowCloseTo(TvSearchPhase.ALL_FAILED))
    }

    @Test
    fun `right-pane target picks first present group in priority order`() {
        assertNull(tvSearchRightTarget(emptySet()))
        assertEquals("sb", tvSearchRightTarget(setOf(TvSearchRightGroup.SB)))
        assertEquals("sm", tvSearchRightTarget(setOf(TvSearchRightGroup.SB, TvSearchRightGroup.SG, TvSearchRightGroup.SM)))
        assertEquals("recent", tvSearchRightTarget(setOf(TvSearchRightGroup.RECENT, TvSearchRightGroup.SM)))
        assertEquals("hit", tvSearchRightTarget(setOf(TvSearchRightGroup.GR, TvSearchRightGroup.PP, TvSearchRightGroup.HIT)))
        assertEquals("pp", tvSearchRightTarget(setOf(TvSearchRightGroup.GR, TvSearchRightGroup.PP)))
        assertEquals("err", tvSearchRightTarget(setOf(TvSearchRightGroup.ERR)))
    }

    @Test
    fun `back from any right-pane control goes to keyboard first, also when idle`() {
        for (id in listOf("r-dune", "sm-cozy", "sg-action", "sb-a24", "q-top", "pp-1", "q-tt1", "retry", "err-lib", "missed-retry")) {
            assertTrue("expected right pane: $id", tvSearchInRightPane(id))
        }
        for (id in listOf(null, "", "k-a", "k-num", "k-del", "k-mic", "tab-Search", "nav-me")) {
            assertFalse("expected non-right pane: $id", tvSearchInRightPane(id))
        }
    }

    @Test
    fun `kids hides moods, filters studios to kidsSafe, and never opens Discover`() {
        assertFalse(tvSearchShowMoods(kids = true))
        assertTrue(tvSearchShowMoods(kids = false))
        for (action in TvSearchAction.entries) {
            assertFalse("kids must never open discover for $action", tvSearchOpensDiscover(kids = true, action = action))
        }
        assertTrue(tvSearchOpensDiscover(kids = false, action = TvSearchAction.OPEN_MOOD))
        assertTrue(tvSearchOpensDiscover(kids = false, action = TvSearchAction.OPEN_GENRE))
        assertTrue(tvSearchOpensDiscover(kids = false, action = TvSearchAction.OPEN_STUDIO))
        assertTrue(tvSearchOpensDiscover(kids = false, action = TvSearchAction.OPEN_PERSON))
        assertFalse(tvSearchOpensDiscover(kids = false, action = TvSearchAction.OPEN_TITLE))

        val kidsBrands = veraBrandSpecs("all", kids = true)
        assertTrue(kidsBrands.isNotEmpty())
        assertTrue(kidsBrands.all { it.kidsSafe })
        val kidsGenres = tvSearchGenres(emptyList(), kids = true)
        assertTrue(kidsGenres.none { it.name in setOf("Horror", "Crime", "Romance") })

        // Idle Moods: capped at 6 in adult mode (2 rows of 3) so Genres & Studios stay above the fold; empty in Kids
        val allAdultMoods = veraOrderedMoodSpecs(kids = false, state = null)
        assertTrue(allAdultMoods.size > TV_SEARCH_MAX_IDLE_MOODS)
        assertEquals(TV_SEARCH_MAX_IDLE_MOODS, tvSearchIdleMoods(kids = false, allAdultMoods).size)
        assertTrue(tvSearchIdleMoods(kids = true, allAdultMoods).isEmpty())
    }

    @Test
    fun `title facts join only available fields and format runtime`() {
        assertEquals("2h 46m", formatRuntimeMinutes(166))
        assertEquals("2h", formatRuntimeMinutes(120))
        assertEquals("45 min", formatRuntimeMinutes(45))

        val sparse = Title(id = "tt15239678", type = "movie", name = "Dune: Part Two", year = "2024")
        val details = JSONObject().put("rating", 8.5).put("genres", JSONArray(listOf("Sci-Fi", "Adventure", "Action")))
        val intel = JSONObject().put("runtime", 166).put("overview", "Paul Atreides unites with the Fremen.")
        val facts = tvSearchTitleFacts(sparse, details, intel)
        assertEquals("2024", facts.year)
        assertEquals("2h 46m", facts.runtime)
        assertEquals("Sci-Fi · Adventure", facts.genres)
        assertEquals("8.5", facts.imdb)
        assertEquals("Paul Atreides unites with the Fremen.", facts.description)

        val bare = Title(id = "tt0", type = "movie", name = "Unknown")
        val bareFacts = tvSearchTitleFacts(bare)
        assertNull(bareFacts.year)
        assertNull(bareFacts.runtime)
        assertNull(bareFacts.genres)
        assertNull(bareFacts.imdb)
        assertNull(bareFacts.description)
    }

    @Test
    fun `genre filter and slug helpers produce stable valid outputs`() {
        val genres = tvSearchGenres(emptyList(), kids = false)
        assertEquals(8, genres.size)
        val scifi = genres.first { it.name == "Sci-Fi" }
        val f = tvSearchGenreFilter(scifi)
        assertEquals(1, f.getJSONObject("genres").getInt("878"))
        assertEquals("dune-part-two", tvSearchSlug("Dune: Part Two!", "t"))
        assertEquals("fallback", tvSearchSlug("!!!", "fallback"))
    }

    /**
     * Ten-search phone parity test (LANES.md: film, series, anime with several entries, actor, typo, year,
     * accent, two letters, nonsense, adult title — first ten results on TV match the phone identically).
     * Exercises the exact production ordering entrypoints called by `TvSearchState.kt` (`tvSearchRankForDisplay` →
     * `tvSearchRankRows` + `searchMergeSeries` + `tvSearchOrderForDisplay`, plus `tvSearchSplitTopAndMore`),
     * including series merge, AI/settled rows, removed/hidden titles, no-match flat grid, and real
     * `CatalogAgePipeline` filtering for Case 10.
     */
    @Test
    fun `ten canonical searches produce the exact same first ten results as the phone`() {
        fun title(id: String, type: String, name: String, year: String? = null, genres: List<String> = emptyList()) =
            Title(id = id, type = type, name = name, year = year, genres = genres)

        fun row(key: String, type: String, items: List<Title>, name: String = key, addon: String = "Cinemeta") =
            Row(index = 0, key = key, name = name, type = type, addon = addon, discover = null, state = Load.Ready, items = items)

        data class ParityCase(
            val query: String,
            val rows: List<Row>,
            val details: Map<String, JSONObject?> = emptyMap(),
            val verdicts: Map<String, VeraSeriesMerge.Verdict> = emptyMap(),
            val parentNames: Map<String, String> = emptyMap(),
            val goneKeys: Set<String> = emptySet(),
            val expectNoMatch: Boolean = false,
        )

        val frierenMerge = VeraSeriesMerge.Verdict(
            splitId = "tt29355001",
            parentId = "tt22248376",
            season = 2,
            videoId = "tt22248376:2:1",
            map = mapOf("tt29355001:1:1" to "tt22248376:2:1"),
        )

        val cases = listOf(
            // 1. Film (includes a removed/hidden title in goneKeys)
            ParityCase(
                query = "dune",
                rows = listOf(row("cinemeta/movie", "movie", listOf(
                    title("tt1160419", "movie", "Dune", "2021"),
                    title("tt15239678", "movie", "Dune: Part Two", "2024"),
                    title("tt0087182", "movie", "Dune", "1984"),
                    title("tt10466872", "series", "Dune: Prophecy", "2024"),
                    title("tt0142032", "series", "Frank Herbert's Dune", "2000"),
                ))),
                details = mapOf(
                    "tt15239678" to JSONObject().put("votes", 6000).put("rating", 8.5),
                    "tt1160419" to JSONObject().put("votes", 12000).put("rating", 8.0),
                ),
                goneKeys = setOf("movie:tt0087182"),
            ),
            // 2. Series (includes an AI search row to verify searchAiKeys + settled searchBest parity)
            ParityCase(
                query = "severance",
                rows = listOf(
                    row("cinemeta/series", "series", listOf(
                        title("tt11280740", "series", "Severance", "2022"),
                        title("tt0464196", "movie", "Severance", "2006"),
                    )),
                    row("ai-search/series", "series", listOf(
                        title("tt9990001", "series", "Severance: Behind the Scenes", "2023"),
                    ), name = "AI Search", addon = "AI Search"),
                ),
                details = mapOf("tt11280740" to JSONObject().put("votes", 5000).put("rating", 8.7)),
            ),
            // 3. Anime with several entries (exercises real searchMergeSeries verdict folding split season into parent)
            ParityCase(
                query = "frieren",
                rows = listOf(row("cinemeta/series", "series", listOf(
                    title("tt22248376", "series", "Frieren: Beyond Journey's End", "2023", listOf("Anime")),
                    title("tt29355001", "series", "Frieren: Beyond Journey's End Season 2", "2025", listOf("Anime")),
                    title("tt29355002", "movie", "Frieren: Special", "2024", listOf("Anime")),
                ))),
                details = mapOf("tt22248376" to JSONObject().put("votes", 4000).put("rating", 8.9).put("anime", true)),
                verdicts = mapOf("tt29355001" to frierenMerge),
                parentNames = mapOf("tt22248376" to "Frieren: Beyond Journey's End"),
            ),
            // 4. Actor / creator (none of the returned titles contain "villeneuve" → no-match flat grid, no Top Hit)
            ParityCase(
                query = "villeneuve",
                rows = listOf(row("cinemeta/movie", "movie", listOf(
                    title("tt15239678", "movie", "Dune: Part Two", "2024"),
                    title("tt2543164", "movie", "Arrival", "2016"),
                    title("tt1856101", "movie", "Blade Runner 2049", "2017"),
                ))),
                expectNoMatch = true,
            ),
            // 5. Typo
            ParityCase(
                query = "oppenhimer",
                rows = listOf(row("cinemeta/movie", "movie", listOf(
                    title("tt15398776", "movie", "Oppenheimer", "2023"),
                    title("tt0078037", "series", "Oppenheimer", "1980"),
                ))),
                details = mapOf("tt15398776" to JSONObject().put("votes", 9000).put("rating", 8.3)),
            ),
            // 6. Year
            ParityCase(
                query = "2001",
                rows = listOf(row("cinemeta/movie", "movie", listOf(
                    title("tt0062622", "movie", "2001: A Space Odyssey", "1968"),
                    title("tt0245429", "movie", "Spirited Away", "2001"),
                    title("tt0120737", "movie", "The Lord of the Rings: The Fellowship of the Ring", "2001"),
                ))),
            ),
            // 7. Accent
            ParityCase(
                query = "amelie",
                rows = listOf(row("cinemeta/movie", "movie", listOf(
                    title("tt0211915", "movie", "Amélie", "2001"),
                    title("tt1234567", "movie", "Amelie's World", "2018"),
                ))),
            ),
            // 8. Two letters
            ParityCase(
                query = "up",
                rows = listOf(row("cinemeta/movie", "movie", listOf(
                    title("tt1049413", "movie", "Up", "2009"),
                    title("tt1193138", "movie", "Up in the Air", "2009"),
                    title("tt0388500", "movie", "Upgrade", "2018"),
                ))),
                details = mapOf("tt1049413" to JSONObject().put("votes", 15000).put("rating", 8.3)),
            ),
            // 9. Nonsense
            ParityCase(
                query = "zzxqwk99",
                rows = listOf(row("cinemeta/movie", "movie", emptyList())),
            ),
        )

        fun assertPhoneParity(case: ParityCase) {
            for (settled in listOf(false, true)) {
                // Phone pipeline (VeraSearchTyped.kt rememberTypedPage)
                val rawRanked = searchRanked(case.rows, case.query)
                val rawExact = searchTops(rawRanked, case.query)
                val (merged, mergedExact) = searchMergeSeries(rawRanked, rawExact, { case.verdicts[it] }, { case.parentNames[it] })
                val ai = searchAiKeys(case.rows)
                val phoneBase = if (settled) searchBest(merged, case.query, case.details, ai) else merged
                val phoneOrdered = phoneBase.filter { "${it.type}:${it.id}" !in case.goneKeys }
                val phoneHero = if (settled) searchTops(phoneOrdered, case.query, case.details).firstOrNull()
                else mergedExact.firstOrNull { e -> phoneOrdered.any { it.type == e.type && it.id == e.id } }
                val phoneDisplay = buildList {
                    if (phoneHero != null) add(phoneHero)
                    addAll(phoneOrdered.filter { phoneHero == null || "${it.type}:${it.id}" != "${phoneHero.type}:${phoneHero.id}" })
                }.take(10).map { "${it.type}:${it.id}" }

                // TV production pipeline (TvSearchRules.kt, invoked directly by TvSearchState.kt)
                val (tvOrdered, tvHero) = tvSearchRankForDisplay(
                    results = case.rows,
                    query = case.query,
                    details = case.details,
                    settled = settled,
                    verdictOf = { case.verdicts[it] },
                    parentName = { case.parentNames[it] },
                    goneKeys = case.goneKeys,
                )
                val noneMatch = tvOrdered.isNotEmpty() && tvOrdered.none { searchMatch(it.searchName, case.query) < 4 }
                assertEquals("noneMatch mismatch for '${case.query}'", case.expectNoMatch, noneMatch)
                val (tvTop, tvMore) = tvSearchSplitTopAndMore(tvOrdered, tvHero, matching = !noneMatch)
                if (case.expectNoMatch) assertNull("no-match query must not show Top Hit", tvTop)
                val tvDisplay = buildList {
                    if (tvTop != null) add(tvTop)
                    addAll(tvMore)
                }.take(10).map { "${it.type}:${it.id}" }

                assertEquals("parity failed for query='${case.query}' settled=$settled", phoneDisplay, tvDisplay)
                for (gone in case.goneKeys) {
                    assertFalse("gone title $gone leaked for '${case.query}'", gone in tvDisplay)
                }
            }
        }

        for (case in cases) assertPhoneParity(case)

        // Verify Case 3 actually merged split anime tt29355001 into tt22248376
        val (frierenOrdered, _) = tvSearchRankForDisplay(
            results = cases[2].rows,
            query = cases[2].query,
            details = cases[2].details,
            settled = true,
            verdictOf = { cases[2].verdicts[it] },
            parentName = { cases[2].parentNames[it] },
        )
        assertFalse("split anime season should be merged into parent", frierenOrdered.any { it.id == "tt29355001" })
        assertTrue("parent anime must remain", frierenOrdered.any { it.id == "tt22248376" })

        // Verify tvSearchOrderForDisplay directly drops gone hero and promotes next match
        val duneTitles = cases[0].rows[0].items
        val (afterGone, heroAfterGone) = tvSearchOrderForDisplay(
            ranked = duneTitles,
            exact = listOf(duneTitles[0]),
            query = "dune",
            settled = false,
            goneKeys = setOf("movie:tt1160419"),
        )
        assertFalse(afterGone.any { it.id == "tt1160419" })
        assertNull(heroAfterGone)

        // 10. Adult title — run raw addon rows through the REAL CatalogAgePipeline.SearchPolicy before ranking
        val ages = mapOf(
            "movie:tt1937390" to AgeState.Rated(18),
            "movie:tt2382009" to AgeState.Rated(18),
        )
        val rawAdultRow = VeraAddonClient.RawCatalogRow(
            index = 0,
            key = "cinemeta/movie",
            id = "movie",
            name = "Popular",
            type = "movie",
            addonId = "cinemeta",
            addonName = "Cinemeta",
            discover = "",
            state = Load.Ready,
            rawItems = listOf(
                JSONObject().put("type", "movie").put("id", "tt1937390").put("name", "Nymphomaniac: Vol. I").put("releaseInfo", "2013"),
                JSONObject().put("type", "movie").put("id", "tt2382009").put("name", "Nymphomaniac: Vol. II").put("releaseInfo", "2013"),
            ),
            answered = true,
        )

        fun emitFilteredRows(rules: RulesSnapshot): List<Row> {
            val scope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
            try {
                val pipeline = CatalogAgePipeline(
                    applyRowFilter = { r, snap, expectedViewer, pendingOut: MutableList<PendingAgeItem>? ->
                        val filtered = filterItems(
                            rules = snap,
                            expectedViewer = expectedViewer,
                            items = r.rawItems,
                            ageLookup = { t, id -> ages["$t:$id"] ?: AgeState.Unknown },
                            genreLookup = { null },
                        )
                        pendingOut?.addAll(filtered.pending)
                        JSONObject()
                            .put("index", r.index)
                            .put("key", r.key)
                            .put("id", r.id)
                            .put("name", r.name)
                            .put("type", r.type)
                            .put("addon", r.addonName)
                            .put("discover", r.discover)
                            .put("state", r.state.name)
                            .put("items", JSONArray(filtered.kept))
                    },
                    resolveBatch = {},
                    currentRules = { rules },
                    currentViewerId = { rules.viewerId },
                    knownAge = { t, id -> ages["$t:$id"] ?: AgeState.Unknown },
                )
                val policy = pipeline.SearchPolicy()
                val req = SearchRequest("req-1", "${rules.viewerId}|nymphomaniac", "nymphomaniac", rules.viewerId)
                policy.requestFlow.value = req
                policy.rawRequest = req
                policy.emitSearch(req, rules.viewerId, listOf(rawAdultRow), mutableSetOf(), scope)
                val catalogs = policy.stateFlow.value?.optJSONArray("catalogs") ?: JSONArray()
                return (0 until catalogs.length()).map { Row.from(catalogs.getJSONObject(it)) }
            } finally {
                scope.cancel()
            }
        }

        // 10a. Kids / restricted viewer (18+ off, kidsAge = 10): CatalogAgePipeline filters out both 18+ titles
        val kidsRules = RulesSnapshot(
            viewerId = "kid-1",
            viewerName = "Kid",
            stremioId = "s-kid",
            kidsAge = 10,
            unlocked = false,
            canAllow = false,
            hidden = emptySet(),
            allowed = emptySet(),
            adultContent = false,
        )
        val kidsFilteredRows = emitFilteredRows(kidsRules)
        assertPhoneParity(ParityCase(query = "nymphomaniac", rows = kidsFilteredRows))
        val (kidsTvOrdered, kidsTvHero) = tvSearchRankForDisplay(kidsFilteredRows, "nymphomaniac", settled = true)
        assertTrue("CatalogAgePipeline must drop 18+ titles for restricted viewer", kidsTvOrdered.isEmpty())
        assertNull(kidsTvHero)
        assertFalse(VeraPlayAnswer.adultOn("kid-1", kidsRules.viewerId, kidsRules.adultContent, kidsRules.kidsAge, kids = true))

        // 10b. Adult viewer with 18+ off vs 18+ on: hidden title filtered by CatalogAgePipeline; adultOn gates 18+ playback
        val adultOffRules = RulesSnapshot(
            viewerId = "adult-1",
            viewerName = "Alex",
            stremioId = "s-adult",
            kidsAge = 0,
            unlocked = true,
            canAllow = true,
            hidden = setOf("movie:tt2382009"),
            allowed = emptySet(),
            adultContent = false,
        )
        assertFalse(VeraPlayAnswer.adultOn("adult-1", adultOffRules.viewerId, adultOffRules.adultContent, adultOffRules.kidsAge, kids = false))
        val adultOnRules = adultOffRules.copy(adultContent = true)
        assertTrue(VeraPlayAnswer.adultOn("adult-1", adultOnRules.viewerId, adultOnRules.adultContent, adultOnRules.kidsAge, kids = false))
        val adultFilteredRows = emitFilteredRows(adultOnRules)
        assertPhoneParity(ParityCase(query = "nymphomaniac", rows = adultFilteredRows))
        val (adultTvOrdered, _) = tvSearchRankForDisplay(adultFilteredRows, "nymphomaniac", settled = true)
        assertEquals(listOf("movie:tt1937390"), adultTvOrdered.map { "${it.type}:${it.id}" })
    }
}
