package com.notdxbi.dxbi.tv.phone

import com.notdxbi.dxbi.tv.phone.net.AddonDescriptor
import com.notdxbi.dxbi.tv.phone.net.AddonResource
import com.notdxbi.dxbi.tv.phone.net.VeraAddonClient
import com.notdxbi.dxbi.tv.phone.net.VeraAgeLookup
import com.notdxbi.dxbi.tv.phone.net.VeraDiskCache
import com.notdxbi.dxbi.tv.phone.net.VeraSeriesMergeClient
import com.notdxbi.dxbi.tv.phone.net.metaJsonToDetailsJson
import com.notdxbi.dxbi.tv.phone.ui.search.searchMergeSeries
import com.notdxbi.dxbi.tv.phone.ui.search.searchBest
import com.notdxbi.dxbi.tv.phone.ui.search.searchMatch
import com.notdxbi.dxbi.tv.phone.ui.shared.veraHoldItem
import com.notdxbi.dxbi.tv.phone.ui.shared.veraHoldShowsWatched
import com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Series merge (REV 205) end to end on the phone side, over Cinemeta answers recorded 2026-12-18
 * (`vera/test/fixtures/series-merge/`): the lookup client as Search drives it, Search's collapse and "Season N" label,
 * the Title page's meta choice and gap fill through [VeraAddonClient.fetchMeta], opening a split id from Library (Continue
 * Watching keeps resuming the split as saved), and the stream fallback to the split's own episode id.
 */
class VeraSeriesMergeIntegrationTest {
    @Rule
    @JvmField
    val tmp = TemporaryFolder()

    private fun fixturesDir(): File {
        System.getProperty("vera.fixturesDir")?.let { return File(it) }
        val candidates = listOf(File("../../vera/test/fixtures"), File("../vera/test/fixtures"), File("vera/test/fixtures"))
        return candidates.firstOrNull { it.isDirectory } ?: candidates.first()
    }

    private val metas = HashMap<String, JSONObject>()

    private fun meta(id: String): JSONObject = metas.getOrPut(id) {
        val f = File(fixturesDir(), "series-merge/cinemeta-$id.json")
        if (f.isFile) JSONObject(f.readText(Charsets.UTF_8)).getJSONObject("meta") else JSONObject()
    }

    // ids in the recorded fixtures
    private val mmpr = "tt0106064"
    private val zeo = "tt0115319"
    private val lostGalaxy = "tt0175059"
    private val samurai = "tt1704503"
    private val pokemon = "tt0168366"
    private val horizons = "tt26692417"

    // a normal show (no fixture: a short synthetic Cinemeta answer)
    private val breakingBad = "tt0903747"
    private val breakingBadMeta = JSONObject()
        .put("id", breakingBad).put("type", "series").put("name", "Breaking Bad").put("year", "2008–2013")
        .put("videos", JSONArray().apply {
            for (e in 1..7) put(
                JSONObject().put("id", "$breakingBad:1:$e").put("season", 1).put("episode", e)
                    .put("title", "Episode title $e word").put("released", "2008-0${1 + e / 4}-${10 + e}T00:00:00.000Z"),
            )
        })

    private val metaCalls = CopyOnWriteArrayList<String>()
    private val searches = CopyOnWriteArrayList<String>()

    private fun searchMeta(id: String, name: String, year: String) =
        JSONObject().put("id", id).put("type", "series").put("name", name).put("releaseInfo", year)

    private fun client(
        disk: VeraDiskCache? = VeraDiskCache(tmp.newFolder(), maxEntries = 200),
        failMeta: Set<String> = emptySet(),
        partialSearch: Set<String> = emptySet(),
        altName: suspend (List<AddonDescriptor>, String, String) -> String? = { _, id, _ -> if (id == mmpr) "Power Rangers" else null },
    ) = VeraSeriesMergeClient(
        diskCache = disk,
        fetchMeta = { _, id ->
            metaCalls += id
            when (id) {
                in failMeta -> null
                breakingBad -> JSONObject(breakingBadMeta.toString())
                else -> JSONObject(meta(id).toString())
            }
        },
        search = { _, q ->
            searches += q
            val items = when (q) {
                "Power Rangers" -> listOf(searchMeta(mmpr, "Mighty Morphin Power Rangers", "1993–1996"))
                "Pokémon" -> listOf(searchMeta(pokemon, "Pokémon", "1997–2023"))
                else -> emptyList()
            }
            if (q in partialSearch || "*" in partialSearch) VeraSeriesMergeClient.SearchAnswer(items, complete = false)
            else VeraSeriesMergeClient.SearchAnswer(items, complete = true)
        },
        // AIOMetadata names tt0106064 "Power Rangers"; nothing else is renamed
        altName = altName,
    )

    private fun series(id: String, name: String, year: String) = Title(id = id, type = "series", name = name, year = year)

    /** What typed Search does for one result list (VeraSearchTyped calls the same lookUpForSearch) */
    private suspend fun lookUp(
        c: VeraSeriesMergeClient,
        ranked: List<Title>,
        limits: VeraSeriesMergeClient.Limits = VeraSeriesMergeClient.Limits(),
    ): Int {
        var passes = 0
        val results = ranked.filter { it.type == "series" }.map { VeraSeriesMergeClient.Nearby(it.id, it.name, it.year?.take(4)?.toIntOrNull()) }
        c.lookUpForSearch(emptyList(), results, limits, onPass = { passes++ }, onError = { id, e -> throw AssertionError("lookup failed for $id", e) })
        return passes
    }

    private fun collapse(c: VeraSeriesMergeClient, ranked: List<Title>, exact: List<Title> = emptyList()) =
        searchMergeSeries(ranked, exact, { c.verdict(it) }, { c.parentName(it) })

    // ---------------------------------------------------------------------------------------------
    // Search collapse
    // ---------------------------------------------------------------------------------------------

    @Test
    fun lostGalaxySearchShowsOnePowerRangersCardLabelledSeasonSeven() = runBlocking {
        val c = client()
        val lg = series(lostGalaxy, "Power Rangers Lost Galaxy", "1999")
        val lostInSpace = series("tt0058824", "Lost in Space", "1965")
        val ranked = listOf(lg, lostInSpace)
        lookUp(c, ranked)

        val v = c.verdict(lostGalaxy)
        assertNotNull(v)
        assertEquals(mmpr, v!!.parentId)
        assertEquals(7, v.season)
        // the parent came from the shortened-name search, Lost in Space (an earlier "lost" show) was judged and refused
        assertEquals(listOf("Power Rangers Lost", "Power Rangers"), searches)
        assertTrue(c.cached("tt0058824") is VeraSeriesMergeClient.Known.NotSplit)

        val (shown, exact) = collapse(c, ranked, exact = listOf(lg))
        assertEquals(2, shown.size)
        val card = shown[0]
        assertEquals(mmpr, card.id)
        assertEquals("series", card.type)
        assertEquals("Power Rangers", card.name)
        // the label is the season only, never the split's name
        assertEquals("Season 7", card.veraLabel)
        assertFalse(card.veraLabel!!.contains("Lost", ignoreCase = true))
        // it opens on season 7
        assertTrue(card.veraOpenVideoId!!, card.veraOpenVideoId!!.startsWith("$mmpr:7:"))
        assertEquals(v.videoId, card.veraOpenVideoId)
        // the other result is the same object, untouched
        assertSame(lostInSpace, shown[1])
        // the top answer shows the merged card too
        assertEquals(listOf(card), exact)
    }

    @Test
    fun powerRangersSearchShowsOneEntry() = runBlocking {
        val c = client()
        val ranked = listOf(
            series(zeo, "Power Rangers Zeo", "1996"),
            series(mmpr, "Mighty Morphin Power Rangers", "1993"),
            series(lostGalaxy, "Power Rangers Lost Galaxy", "1999"),
            series(samurai, "Power Rangers Samurai", "2011"),
        )
        lookUp(c, ranked)
        // every split found its parent among the results, without any extra search
        for (id in listOf(zeo, lostGalaxy, samurai)) assertEquals(id, mmpr, c.verdict(id)?.parentId)
        assertTrue(searches.toString(), searches.none { it == "Power Rangers" })

        val (shown, exact) = collapse(c, ranked, exact = ranked.take(2))
        assertEquals(1, shown.size)
        // the parent shows as itself (no label), at the best rank among them, under the better name (rule 2)
        assertEquals(mmpr, shown[0].id)
        assertEquals("Power Rangers", shown[0].name)
        assertNull(shown[0].veraLabel)
        assertNull(shown[0].veraOpenVideoId)
        assertEquals(listOf(shown[0]), exact)
    }

    @Test
    fun powerRangersSearchFindsLaterSplitsThroughTheKnownShowMissingFromTheResults() = runBlocking {
        // (emulator, 2026-12-19: the "power rangers" results lead with other "Power Rangers" series from other addons,
        // already-known splits and shows that aren't split. Only the first 8 ids were looked up and candidates came only
        // from the results, so splits further down stayed separate entries. Here tt0106064 is left out of the results
        // on purpose: it must still be found through the split already known.)
        val disk = VeraDiskCache(tmp.newFolder(), maxEntries = 200)
        lookUp(client(disk), listOf(series(lostGalaxy, "Power Rangers Lost Galaxy", "1999")))
        assertEquals(mmpr, client(disk).load(lostGalaxy).let { (it as VeraSeriesMergeClient.Known.Split).verdict.parentId })
        metaCalls.clear(); searches.clear()

        val c = client(disk)
        val ranked = listOf(
            series("tt39134461", "Power Rangers", "2027"),
            series("tt43580342", "Power Rangers", "1993"),
            series(lostGalaxy, "Power Rangers Lost Galaxy", "1999"),
        ) + (1..8).map { series("tt9000%03d".format(it), "Power Rangers Filler $it", "${2000 + it}") } + listOf(
            series(zeo, "Power Rangers Zeo", "1996"),
            series(samurai, "Power Rangers Samurai", "2011"),
        )
        lookUp(c, ranked)
        for (id in listOf(zeo, samurai)) assertEquals(id, mmpr, c.verdict(id)?.parentId)
        // found through the known show first: no search, and the earlier "Power Rangers" (1993) was never judged as
        // their parent (its one meta call is its own check)
        assertEquals(emptyList<String>(), searches)
        assertEquals(metaCalls.toString(), 1, metaCalls.count { it == "tt43580342" })

        val (shown, _) = collapse(c, ranked)
        // one Power Rangers entry for the three splits, where the first of them ranked; the unrelated series stay
        val merged = shown.filter { it.id == mmpr }
        assertEquals(1, merged.size)
        assertEquals(2, shown.indexOf(merged[0]))
        assertTrue(shown.none { it.id in setOf(lostGalaxy, zeo, samurai) })
        assertEquals(ranked.size - 2, shown.size)
    }

    @Test
    fun aShowFoundByOneSearchIsReusedForTheOtherSplitsWithoutMoreSearches() = runBlocking {
        val c = client()
        val ranked = listOf(
            series(zeo, "Power Rangers Zeo", "1996"),
            series(lostGalaxy, "Power Rangers Lost Galaxy", "1999"),
            series(samurai, "Power Rangers Samurai", "2011"),
        )
        // (one title may search: the other two are left to the recheck after it)
        val passes = lookUp(c, ranked, VeraSeriesMergeClient.Limits(searchLookups = 1))
        for (id in listOf(zeo, lostGalaxy, samurai)) assertEquals(id, mmpr, c.verdict(id)?.parentId)
        assertEquals(listOf("Power Rangers"), searches)
        // cached read, nearby pass, search pass, recheck
        assertEquals(4, passes)
        val (shown, _) = collapse(c, ranked)
        assertEquals(listOf(mmpr), shown.map { it.id })
    }

    @Test
    fun mergedCardsStillMatchWhatWasTyped() = runBlocking {
        // (emulator, 2026-12-19: the merged card took the show's name, "lost galaxy" stopped matching it, the page said
        // "No titles called" and Search's best-match order sank it under unrelated "Galaxy" titles)
        val c = client()
        val lg = series(lostGalaxy, "Power Rangers Lost Galaxy", "1999")
        val quest = series("tt0177789", "Galaxy Quest", "1999")
        lookUp(c, listOf(lg, quest))
        val (alone, _) = collapse(c, listOf(lg, quest))
        val card = alone[0]
        assertEquals("Power Rangers", card.name)
        assertEquals("Power Rangers Lost Galaxy", card.searchName)
        assertTrue(searchMatch(card.searchName, "lost galaxy") < 4)
        // (what decides the "No titles called" line)
        assertFalse(alone.none { searchMatch(it.searchName, "lost galaxy") < 4 })
        assertTrue(searchBest(alone, "lost galaxy", emptyMap()).contains(card))

        // the parent among the results, shown where the split ranked, matches the split's name too
        val withParent = listOf(lg, series(mmpr, "Mighty Morphin Power Rangers", "1993"), quest)
        lookUp(c, withParent)
        val (shown, _) = collapse(c, withParent)
        assertEquals(listOf(mmpr, "tt0177789"), shown.map { it.id })
        assertNull(shown[0].veraLabel)
        assertEquals("Power Rangers Lost Galaxy", shown[0].searchName)
        assertTrue(searchMatch(shown[0].searchName, "lost galaxy") < 4)
        assertTrue(searchBest(shown, "lost galaxy", emptyMap()).contains(shown[0]))
        // titles nothing applies to match by their own name
        assertSame(quest, shown[1])
        assertEquals("Galaxy Quest", shown[1].searchName)
    }

    @Test
    fun pokemonBehavesTheSame() = runBlocking {
        val c = client()
        val h = series(horizons, "Pokémon Horizons", "2023")
        lookUp(c, listOf(h))
        val v = c.verdict(horizons)
        assertNotNull(v)
        assertEquals(pokemon, v!!.parentId)
        val (alone, _) = collapse(c, listOf(h))
        assertEquals(1, alone.size)
        assertEquals(pokemon, alone[0].id)
        assertEquals("Season 20", alone[0].veraLabel)
        // no other addon renames Pokémon: Cinemeta's name
        assertEquals("Pokémon", alone[0].name)

        // "pokemon": the parent and its split are one entry
        val both = listOf(series(pokemon, "Pokémon", "1997"), h)
        lookUp(c, both)
        val (shown, _) = collapse(c, both)
        assertEquals(1, shown.size)
        assertEquals(pokemon, shown[0].id)
        assertNull(shown[0].veraLabel)
    }

    @Test
    fun normalShowIsUnchanged() = runBlocking {
        val c = client()
        val bb = series(breakingBad, "Breaking Bad", "2008")
        val better = series("tt3032476", "Better Call Saul", "2015")
        val ranked = listOf(bb, better)
        val exact = listOf(bb)
        lookUp(c, ranked)
        assertTrue(c.cached(breakingBad) is VeraSeriesMergeClient.Known.NotSplit)
        assertNull(c.verdict(breakingBad))
        val (shown, shownExact) = collapse(c, ranked, exact)
        // nothing known: the very same lists come back
        assertSame(ranked, shown)
        assertSame(exact, shownExact)
    }

    @Test
    fun aFailedLookupRecordsNothingAndTheNextLookTriesAgain() = runBlocking {
        val disk = VeraDiskCache(tmp.newFolder(), maxEntries = 200)
        val failing = client(disk, failMeta = setOf(mmpr))
        val ranked = listOf(series(lostGalaxy, "Power Rangers Lost Galaxy", "1999"))
        lookUp(failing, ranked)
        assertNull(failing.cached(lostGalaxy))
        assertSame(ranked, collapse(failing, ranked).first)

        val working = client(disk)
        lookUp(working, ranked)
        assertEquals(mmpr, working.verdict(lostGalaxy)?.parentId)
    }

    // ---------------------------------------------------------------------------------------------
    // Library: opening a split id (Continue Watching resumes it as saved)
    // ---------------------------------------------------------------------------------------------

    @Test
    fun aSplitOpenedFromLibraryOpensTheMergedShowOnItsSavedEpisode() = runBlocking {
        // Search learned Lost Galaxy earlier; the app restarted (a new client over the same disk cache)
        val disk = VeraDiskCache(tmp.newFolder(), maxEntries = 200)
        lookUp(client(disk), listOf(series(lostGalaxy, "Power Rangers Lost Galaxy", "1999")))
        val fresh = client(disk)
        metaCalls.clear()

        // Library's open, a Collection shelf, a link and More Info check for a split; Play and Continue Watching's
        // resume are never redirected: they resume the split's own library item as saved (no second item)
        assertTrue(veraSplitRedirects("series", lostGalaxy, play = false, resumeToken = 0))
        assertFalse(veraSplitRedirects("series", lostGalaxy, play = true, resumeToken = 0))
        assertFalse(veraSplitRedirects("series", lostGalaxy, play = false, resumeToken = 3))
        assertFalse(veraSplitRedirects("movie", "tt0133093", play = false, resumeToken = 0))
        assertFalse(veraSplitRedirects("series", "kitsu:1", play = false, resumeToken = 0))

        val known = fresh.resolve(emptyList(), lostGalaxy)
        assertTrue(known is VeraSeriesMergeClient.Known.Split)
        // from disk: no addon was asked
        assertTrue(metaCalls.toString(), metaCalls.isEmpty())
        val v = (known as VeraSeriesMergeClient.Known.Split).verdict
        assertEquals("Power Rangers", fresh.parentName(mmpr))

        // a Library item with nothing saved opens where the split starts: season 7, episode 1
        assertEquals("$mmpr:7:1", veraSplitTarget(v, resumeVideoId = null, savedVideoId = null))
        // the Library item's saved state.video_id, episode 5 of Lost Galaxy (numbered by year), is season 7 episode 5
        assertEquals("$mmpr:7:5", veraSplitTarget(v, resumeVideoId = null, savedVideoId = "$lostGalaxy:1999:5"))
        // a saved episode the split doesn't have opens where the split starts
        assertEquals("$mmpr:7:1", veraSplitTarget(v, resumeVideoId = null, savedVideoId = "$lostGalaxy:1999:99"))
        // a split episode asked for by the route wins over the saved one
        assertEquals("$mmpr:7:3", veraSplitTarget(v, resumeVideoId = "$lostGalaxy:1999:3", savedVideoId = "$lostGalaxy:1999:5"))

        // the merged show itself is never redirected again (one level only)
        assertTrue(fresh.isParent(mmpr))
        assertTrue(fresh.resolve(emptyList(), mmpr) is VeraSeriesMergeClient.Known.NotSplit)
    }

    // ---------------------------------------------------------------------------------------------
    // Opening a title: never held back for the network
    // ---------------------------------------------------------------------------------------------

    @Test
    fun theRedirectDecisionNeverWaitsForTheNetwork() {
        // a cached split: redirected at once
        assertEquals(VeraSplitOpen.Redirect, veraSplitOpen("series", lostGalaxy, false, 0, cached = true, knownParent = false))
        // known not split, or a merged show itself: opened as it is
        assertEquals(VeraSplitOpen.Open, veraSplitOpen("series", breakingBad, false, 0, cached = false, knownParent = false))
        assertEquals(VeraSplitOpen.Open, veraSplitOpen("series", mmpr, false, 0, cached = null, knownParent = true))
        // nothing known: the split's own page opens now, judged in the background
        assertEquals(VeraSplitOpen.OpenAndJudge, veraSplitOpen("series", lostGalaxy, false, 0, cached = null, knownParent = false))
        // Play and Continue Watching's resume: never redirected, even when cached as a split
        assertEquals(VeraSplitOpen.Open, veraSplitOpen("series", lostGalaxy, true, 0, cached = true, knownParent = false))
        assertEquals(VeraSplitOpen.Open, veraSplitOpen("series", lostGalaxy, false, 2, cached = true, knownParent = false))
        // not an IMDb series
        assertEquals(VeraSplitOpen.Open, veraSplitOpen("movie", "tt0133093", false, 0, cached = null, knownParent = false))
        assertEquals(VeraSplitOpen.Open, veraSplitOpen("series", "kitsu:1", false, 0, cached = null, knownParent = false))
    }

    @Test
    fun aLateVerdictReplacesOnlyThePageInFrontWithNothingPlaying() {
        assertTrue(veraSplitMayReplace(onTop = true, left = false, resumed = true, starting = false, playerBlocks = false))
        // another page on top (the viewer went on), the player's activity in front, a Play starting, a player in the way
        assertFalse(veraSplitMayReplace(onTop = false, left = false, resumed = true, starting = false, playerBlocks = false))
        assertFalse(veraSplitMayReplace(onTop = true, left = false, resumed = false, starting = false, playerBlocks = false))
        assertFalse(veraSplitMayReplace(onTop = true, left = false, resumed = true, starting = true, playerBlocks = false))
        assertFalse(veraSplitMayReplace(onTop = true, left = false, resumed = true, starting = false, playerBlocks = true))
        // REV 207: covered by another page while it waited, then Back before the page left the screen: on top and
        // resumed again, but left, so it stays
        assertFalse(veraSplitMayReplace(onTop = true, left = true, resumed = true, starting = false, playerBlocks = false))
    }

    @Test
    fun onlyAPlayerInTheWayBlocksALateVerdict() {
        // REV 206 (SeriesMergeSpec.lean playerBlocks): no player, or another title's small window: not in the way
        assertFalse(veraSplitPlayerBlocks(open = false, pip = false, playing = null, playingParent = null, splitId = lostGalaxy, parentId = mmpr))
        assertFalse(veraSplitPlayerBlocks(open = true, pip = true, playing = breakingBad, playingParent = null, splitId = lostGalaxy, parentId = mmpr))
        // full screen, this split or its show in the small window, or a title not known: in the way
        assertTrue(veraSplitPlayerBlocks(open = true, pip = false, playing = breakingBad, playingParent = null, splitId = lostGalaxy, parentId = mmpr))
        assertTrue(veraSplitPlayerBlocks(open = true, pip = true, playing = lostGalaxy, playingParent = mmpr, splitId = lostGalaxy, parentId = mmpr))
        assertTrue(veraSplitPlayerBlocks(open = true, pip = true, playing = mmpr, playingParent = null, splitId = lostGalaxy, parentId = mmpr))
        assertTrue(veraSplitPlayerBlocks(open = true, pip = true, playing = null, playingParent = null, splitId = lostGalaxy, parentId = mmpr))
        // REV 207: another split of the same show in the small window (Zeo while Lost Galaxy opens) is in the way;
        // a split of another show isn't
        assertTrue(veraSplitPlayerBlocks(open = true, pip = true, playing = zeo, playingParent = mmpr, splitId = lostGalaxy, parentId = mmpr))
        assertFalse(veraSplitPlayerBlocks(open = true, pip = true, playing = zeo, playingParent = "tt0000001", splitId = lostGalaxy, parentId = mmpr))
    }

    @Test
    fun aLateVerdictIsJudgedOncePerPageAndAgainOnlyWhenThePageIsRecreated() {
        // REV 206 (SeriesMergeSpec.lean judgeRuns / leftOnCancel): cancelled while still on top (the activity
        // destroyed while the app was away): not left, and the recreated page judges again
        assertFalse(veraSplitLeftOnCancel(onTopAtCancel = true))
        assertTrue(veraSplitJudgeRuns(VeraSplitJudge.Pending, left = false, onTop = true))
        // cancelled with another page on top: left, and coming back never judges
        assertTrue(veraSplitLeftOnCancel(onTopAtCancel = false))
        assertFalse(veraSplitJudgeRuns(VeraSplitJudge.Pending, left = true, onTop = true))
        // decided, or not the page on top: never
        assertFalse(veraSplitJudgeRuns(VeraSplitJudge.Done, left = false, onTop = true))
        assertFalse(veraSplitJudgeRuns(VeraSplitJudge.Pending, left = false, onTop = false))
        // REV 207 (leftOnStart): started with another page on top marks it left; on top doesn't
        assertTrue(veraSplitLeftOnStart(onTop = false))
        assertFalse(veraSplitLeftOnStart(onTop = true))
        // "left" is kept on the entry's saved state: an entry restored after the process ended still reads it
        val restored = androidx.lifecycle.SavedStateHandle(mapOf(VERA_SPLIT_LEFT_KEY to true))
        assertTrue(restored.get<Boolean>(VERA_SPLIT_LEFT_KEY) == true)
        assertFalse(androidx.lifecycle.SavedStateHandle().get<Boolean>(VERA_SPLIT_LEFT_KEY) == true)
    }

    @Test
    fun theRestWaitScalesWithSlowedAnimations() {
        // REV 206 (SeriesMergeSpec.lean restWait): 1 s at normal speed or with animations off, at most 8 s
        assertEquals(1_000L, veraSplitRestWaitMs(10))
        assertEquals(1_000L, veraSplitRestWaitMs(0))
        assertEquals(1_000L, veraSplitRestWaitMs(-5))
        assertEquals(1_500L, veraSplitRestWaitMs(15))
        assertEquals(3_000L, veraSplitRestWaitMs(30))
        assertEquals(5_000L, veraSplitRestWaitMs(50))
        assertEquals(8_000L, veraSplitRestWaitMs(100))
        // (restWait_covers_enter: it outlasts the page's way in at every scale up to 10x)
        for (t in 0..100) assertTrue("scale $t", 720L * t / 10 < veraSplitRestWaitMs(t))
    }

    @Test
    fun playOnASeasonCardStartsThatSeason() = runBlocking {
        val c = client()
        val lg = series(lostGalaxy, "Power Rangers Lost Galaxy", "1999")
        lookUp(c, listOf(lg))
        val card = collapse(c, listOf(lg)).first.single()
        assertEquals("$mmpr:7:1", card.veraOpenVideoId)
        // hero Play (no episode of its own) carries the season's start: the page's Play starts that episode
        assertEquals("$mmpr:7:1", veraOpenEpisode(resumeVideoId = null, openVideoId = card.veraOpenVideoId))
        // Continue Watching's own episode wins
        assertEquals("$mmpr:7:4", veraOpenEpisode(resumeVideoId = "$mmpr:7:4", openVideoId = card.veraOpenVideoId))
        // an ordinary card: no episode
        assertNull(veraOpenEpisode(resumeVideoId = null, openVideoId = null))
    }

    @Test
    fun aSeasonCardsHoldMenuHasNoMarkAsWatched() = runBlocking {
        val c = client()
        val lg = series(lostGalaxy, "Power Rangers Lost Galaxy", "1999")
        lookUp(c, listOf(lg))
        val card = collapse(c, listOf(lg)).first.single()
        // the card stands for the whole show: marking it would mark every season watched
        assertFalse(veraHoldShowsWatched(card.veraOpenVideoId))
        assertFalse(veraHoldShowsWatched(veraHoldItem(card).optString("veraOpenVideoId").ifEmpty { null }))
        // My List still adds the show itself
        assertEquals(mmpr, veraHoldItem(card).getString("id"))
        // any other card keeps it
        val bb = series(breakingBad, "Breaking Bad", "2008")
        assertTrue(veraHoldShowsWatched(bb.veraOpenVideoId))
        assertTrue(veraHoldShowsWatched(veraHoldItem(bb).optString("veraOpenVideoId").ifEmpty { null }))
    }

    @Test
    fun withoutTheShowsNameTheCardKeepsTheSplitsNameAndNoSeasonLabel() {
        val c = client()
        val lg = series(lostGalaxy, "Power Rangers Lost Galaxy", "1999")
        val v = VeraSeriesMerge.judge(VeraSeriesMerge.showOf(meta(lostGalaxy), lostGalaxy), VeraSeriesMerge.showOf(meta(mmpr), mmpr))!!
        c.record(lostGalaxy, VeraSeriesMergeClient.Known.Split(v))
        assertNull(c.parentName(mmpr))
        val card = collapse(c, listOf(lg)).first.single()
        assertEquals("Power Rangers Lost Galaxy", card.name)
        assertNull(card.veraLabel)
        // still the show's season card underneath
        assertEquals(mmpr, card.id)
        assertFalse(veraHoldShowsWatched(card.veraOpenVideoId))
    }

    @Test
    fun aSplitFallbackAsksStreamsWithTheShowsEpisodeAsAlias() {
        val parentEp = "$mmpr:7:1"
        val splitEp = "$lostGalaxy:1999:1"
        // the plugin rewrites the list's links to the show's episode (vera/phone/streams-bridge.js)
        val alias = veraStreamsAlias(OpenTarget("series", mmpr, splitEp, streamAlias = splitEp to parentEp))
        assertNotNull(alias)
        assertEquals(mmpr, alias!!.getString("id"))
        assertEquals(splitEp, alias.getString("from"))
        assertEquals(parentEp, alias.getString("to"))
        // no fallback, or another episode asked since: nothing to alias
        assertNull(veraStreamsAlias(OpenTarget("series", mmpr, parentEp)))
        assertNull(veraStreamsAlias(OpenTarget("series", mmpr, "$mmpr:7:2", streamAlias = splitEp to parentEp)))
        assertNull(veraStreamsAlias(null))
    }

    @Test
    fun theEpisodeListsTodayIsReadWithoutJavaTime() {
        assertEquals("1970-01-01", veraUtcDate(0))
        assertEquals("2000-02-29", veraUtcDate(11016))
        assertEquals("2026-12-19", veraUtcDate(20806))
        assertEquals("1969-12-31", veraUtcDate(-1))
    }

    // ---------------------------------------------------------------------------------------------
    // What a look records
    // ---------------------------------------------------------------------------------------------

    @Test
    fun aLookStoppedAtTheCandidateCapRecordsNotSplitForAShorterTime() = runBlocking {
        val folder = tmp.newFolder()
        val c = client(VeraDiskCache(folder, maxEntries = 200))
        // three earlier "Power Rangers" series that hold nothing of Lost Galaxy: the look stops at the cap
        val nearby = listOf(
            VeraSeriesMergeClient.Nearby("tt0000001", "Power Rangers Alpha", 1990),
            VeraSeriesMergeClient.Nearby("tt0000002", "Power Rangers Beta", 1991),
            VeraSeriesMergeClient.Nearby("tt0000003", "Power Rangers Gamma", 1992),
        )
        assertTrue(VeraSeriesMergeClient.MAX_PARENTS_JUDGED < nearby.size)
        val before = System.currentTimeMillis()
        val k = c.resolve(emptyList(), lostGalaxy, nearby, allowSearch = false)
        assertEquals(VeraSeriesMergeClient.Known.NotSplit, k)
        assertEquals(VeraSeriesMergeClient.Known.NotSplit, c.cached(lostGalaxy))
        // the third candidate was never read
        assertFalse(metaCalls.toString(), "tt0000003" in metaCalls)
        // on disk for CAPPED_TTL_MS (the file name carries its expiry), not the usual 14 days
        val expiries = folder.listFiles()!!.mapNotNull { it.name.split('.').getOrNull(1)?.toLongOrNull() }
        assertEquals(expiries.toString(), 1, expiries.size)
        val ttl = expiries.single() - before
        assertTrue("ttl $ttl", ttl in (VeraSeriesMergeClient.CAPPED_TTL_MS - 60_000)..(VeraSeriesMergeClient.CAPPED_TTL_MS + 60_000))
    }

    @Test
    fun aSearchThatOnlyPartlyAnsweredRecordsNothing() = runBlocking {
        val c = client(partialSearch = setOf("*"))
        assertNull(c.resolve(emptyList(), breakingBad))
        assertTrue(searches.toString(), searches.isNotEmpty())
        assertNull(c.cached(breakingBad))
        // the same look with every catalog answering records "not split"
        searches.clear()
        val full = client()
        assertEquals(VeraSeriesMergeClient.Known.NotSplit, full.resolve(emptyList(), breakingBad))
        assertTrue(searches.toString(), searches.isNotEmpty())
    }

    @Test
    fun theVerdictIsRecordedBeforeTheOtherAddonsNameIsAsked() = runBlocking {
        val disk = VeraDiskCache(tmp.newFolder(), maxEntries = 200)
        val c = client(disk, altName = { _, _, _ -> throw java.io.IOException("addon down") })
        try {
            c.resolve(emptyList(), lostGalaxy)
            fail("the name lookup's failure reaches the caller")
        } catch (e: java.io.IOException) {
            assertEquals("addon down", e.message)
        }
        // the verdict stays, with Cinemeta's name, in memory and on disk
        assertEquals(mmpr, c.verdict(lostGalaxy)?.parentId)
        assertEquals("Mighty Morphin Power Rangers", c.parentName(mmpr))
        val fresh = client(disk)
        assertEquals(mmpr, (fresh.load(lostGalaxy) as? VeraSeriesMergeClient.Known.Split)?.verdict?.parentId)
    }

    @Test
    fun concurrentLooksReadTheShowOnce() = runBlocking {
        val c = client()
        metaCalls.clear()
        val ks = listOf(lostGalaxy, zeo, samurai).map { id -> async(Dispatchers.Default) { c.resolve(emptyList(), id) } }.awaitAll()
        for (k in ks) assertEquals(mmpr, (k as VeraSeriesMergeClient.Known.Split).verdict.parentId)
        assertEquals(metaCalls.toString(), 1, metaCalls.count { it == mmpr })
    }

    @Test
    fun twoLooksRacingForOneIdJudgeItOnce() = runBlocking {
        val c = client()
        metaCalls.clear()
        val ks = List(2) { async(Dispatchers.Default) { c.resolve(emptyList(), lostGalaxy) } }.awaitAll()
        for (k in ks) assertEquals(mmpr, (k as VeraSeriesMergeClient.Known.Split).verdict.parentId)
        assertEquals(metaCalls.toString(), 1, metaCalls.count { it == lostGalaxy })
        assertEquals(0, c.locksKept())
    }

    @Test
    fun looksAtOneIdNeverJudgeItTwiceAtOnce() = runBlocking {
        // REV 206: every look here fails (records nothing), so each one judges, one at a time. A lock pruned while a
        // look had taken it but not yet locked it let a second lock in, and two judgements ran at once.
        val inside = java.util.concurrent.atomic.AtomicInteger()
        val most = java.util.concurrent.atomic.AtomicInteger()
        val calls = java.util.concurrent.atomic.AtomicInteger()
        val c = VeraSeriesMergeClient(
            diskCache = null,
            fetchMeta = { _, _ ->
                val n = inside.incrementAndGet()
                most.accumulateAndGet(n) { a, b -> maxOf(a, b) }
                calls.incrementAndGet()
                kotlinx.coroutines.yield()
                inside.decrementAndGet()
                null
            },
            search = { _, _ -> null },
        )
        repeat(400) {
            List(6) { async(Dispatchers.Default) { c.resolve(emptyList(), lostGalaxy) } }.awaitAll()
        }
        assertEquals(1, most.get())
        assertEquals(400 * 6, calls.get())
        assertEquals("every lock is dropped once its looks finish", 0, c.locksKept())
    }

    // ---------------------------------------------------------------------------------------------
    // Stream fallback
    // ---------------------------------------------------------------------------------------------

    @Test
    fun anEpisodeWithNoStreamsIsAskedOnceMoreWithTheSplitsOwnId() = runBlocking {
        val disk = VeraDiskCache(tmp.newFolder(), maxEntries = 200)
        lookUp(client(disk), listOf(series(lostGalaxy, "Power Rangers Lost Galaxy", "1999")))
        // after a restart, only the merged show's page was opened: its splits' maps come from disk
        val c = client(disk)
        assertTrue(c.isParent(mmpr))
        val parentEp = "$mmpr:7:1"
        assertEquals(lostGalaxy to "$lostGalaxy:1999:1", c.splitEpisodeFor(mmpr, parentEp))

        // first answer for the parent episode was empty: ask with the split's episode id
        val opened = OpenTarget("series", mmpr, parentEp)
        assertEquals("$lostGalaxy:1999:1", splitStreamsRetry(opened, "series", mmpr, parentEp, c::splitEpisodeFor))
        // that retry is on screen and came back empty too: no loop
        val retry = OpenTarget("series", mmpr, "$lostGalaxy:1999:1", streamAlias = "$lostGalaxy:1999:1" to parentEp)
        assertNull(splitStreamsRetry(retry, "series", mmpr, parentEp, c::splitEpisodeFor))
        // an episode no split covers has no fallback
        assertNull(splitStreamsRetry(opened, "series", mmpr, "$mmpr:1:1", c::splitEpisodeFor))
        assertNull(c.splitEpisodeFor(mmpr, "$mmpr:1:1"))

        // the page keeps showing the parent's episode while streams come for the split's
        assertEquals(parentEp, aliasedVideoId(retry, "$lostGalaxy:1999:1"))
        assertEquals("$mmpr:7:2", aliasedVideoId(retry, "$mmpr:7:2"))
        assertNull(aliasedVideoId(retry, null))
        assertEquals("$lostGalaxy:1999:1", aliasedVideoId(opened, "$lostGalaxy:1999:1"))

        val coreJson = JSONObject()
            .put("state", "Ready")
            .put(
                "selected",
                JSONObject()
                    .put("metaPath", JSONObject().put("type", "series").put("id", mmpr))
                    .put("streamPath", JSONObject().put("type", "series").put("id", "$lostGalaxy:1999:1")),
            )
            .put("meta", JSONObject().put("id", mmpr).put("type", "series").put("name", "Mighty Morphin Power Rangers"))
            .put("vera", JSONObject().put("block", "no").put("viewer", "Alex"))
        val details = mergeDetails(
            coreJson = coreJson,
            nativeMeta = null,
            rules = null,
            target = retry,
            activeViewerId = null,
            continueList = emptyList(),
            libraryIds = null,
            knownAge = { _, _ -> com.notdxbi.dxbi.tv.phone.net.AgeState.Unknown },
            knownGenres = { _, _ -> null },
        )
        assertEquals(parentEp, details!!.videoId)
    }

    // ---------------------------------------------------------------------------------------------
    // Title page: meta with the most episodes, gaps filled
    // ---------------------------------------------------------------------------------------------

    /** A local HTTP/1.1 server, one thread a connection, that closes each connection after its answer */
    private class Server(private val answer: (path: String) -> Pair<Int, String>) : AutoCloseable {
        val asked = CopyOnWriteArrayList<String>()
        private val socket = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"))
        init {
            Thread({
                while (!socket.isClosed) {
                    val client = try { socket.accept() } catch (_: Throwable) { break }
                    Thread({
                        try {
                            client.soTimeout = 10_000
                            val reader = client.getInputStream().bufferedReader()
                            val path = reader.readLine()?.split(" ")?.getOrNull(1) ?: return@Thread
                            while (true) {
                                val line = reader.readLine() ?: break
                                if (line.isEmpty()) break
                            }
                            asked.add(path)
                            val (code, body) = try { answer(path) } catch (_: Throwable) { 500 to "{}" }
                            val bytes = body.toByteArray()
                            val out = client.getOutputStream()
                            out.write(("HTTP/1.1 $code X\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n").toByteArray())
                            out.write(bytes)
                            out.flush()
                        } catch (_: Throwable) {
                        } finally {
                            runCatching { client.close() }
                        }
                    }, "vera-merge-conn").apply { isDaemon = true }.start()
                }
            }, "vera-merge-srv").apply { isDaemon = true }.start()
        }
        val base get() = "http://127.0.0.1:${socket.localPort}"
        override fun close() { runCatching { socket.close() } }
    }

    private fun ep(id: String, s: Int, e: Int, overview: String? = null, thumb: String? = null, released: String? = null) =
        JSONObject().put("id", "$id:$s:$e").put("season", s).put("episode", e).put("name", "Ep $s.$e")
            .apply { overview?.let { put("overview", it) }; thumb?.let { put("thumbnail", it) }; released?.let { put("released", it) } }

    private fun addon(base: String, path: String, id: String, name: String) = AddonDescriptor(
        "$base/$path/manifest.json", id, name, listOf("series", "movie"), listOf("tt"),
        listOf(AddonResource("meta", null, null)), emptyList(),
    )

    @Test
    fun titlePageKeepsTheAnswerWithMostEpisodesAndFillsOnlyEqualSeasons() = runBlocking {
        val show = "tt5550001"
        // Cinemeta (installed first): 4 episodes, with overviews and pictures in season 1
        val cinemeta = JSONObject().put("meta", JSONObject().put("id", show).put("type", "series").put("name", "Mighty Morphin Power Rangers")
            .put("videos", JSONArray()
                .put(ep(show, 1, 1, overview = "cine 1.1", thumb = "https://img.example/c11.jpg"))
                .put(ep(show, 1, 2, overview = "cine 1.2", thumb = "https://img.example/c12.jpg", released = "1993-08-29T00:00:00.000Z"))
                .put(ep(show, 2, 1, overview = "cine 2.1", thumb = "https://img.example/c21.jpg"))
                .put(ep(show, 2, 2, overview = "cine 2.2", thumb = "https://img.example/c22.jpg"))))
        // AIOMetadata: 6 episodes (season 2 has 3, season 3 exists), overviews mostly blank
        val aio = JSONObject().put("meta", JSONObject().put("id", show).put("type", "series").put("name", "Power Rangers")
            .put("videos", JSONArray()
                .put(ep(show, 1, 1, overview = "aio 1.1"))
                .put(ep(show, 1, 2))
                .put(ep(show, 2, 1))
                .put(ep(show, 2, 2))
                .put(ep(show, 2, 3))
                .put(ep(show, 3, 1))))
        // a movie: the first answer still wins, nothing waits
        val film = "tt5550009"
        Server { path ->
            when {
                path == "/cinemeta/meta/series/$show.json" -> 200 to cinemeta.toString()
                path == "/aio/meta/series/$show.json" -> 200 to aio.toString()
                path == "/cinemeta/meta/movie/$film.json" -> 200 to """{"meta":{"id":"$film","type":"movie","name":"Cine Film"}}"""
                path == "/aio/meta/movie/$film.json" -> { Thread.sleep(1_500); 200 to """{"meta":{"id":"$film","type":"movie","name":"AIO Film"}}""" }
                else -> 404 to "{}"
            }
        }.use { srv ->
            val ageLookup = VeraAgeLookup(
                diskCache = null,
                tmdbAgeLookup = { _, _ -> null },
                wikidataUrl = "${srv.base}/sparql",
                kitsuBase = "${srv.base}/kitsu",
                cinemetaBase = "${srv.base}/cinemeta-age",
            )
            val client = VeraAddonClient(ageLookup, clientOverride = OkHttpClient())
            val addons = listOf(
                addon(srv.base, "cinemeta", "com.linvo.cinemeta", "Cinemeta"),
                addon(srv.base, "aio", "aio.meta", "AIOMetadata"),
            )

            val res = client.fetchMeta(addons, "series", show, forceNetwork = true, mergedParent = true)
            assertEquals(Load.Ready, res.state)
            // most episodes wins, whichever answered first
            assertEquals("aio.meta", res.sourceAddonId)
            val meta = res.metaJson!!
            assertEquals(6, meta.getJSONArray("videos").length())
            // merged show: the other addon's name (display only), flagged for the title page
            assertEquals("Power Rangers", meta.getString("name"))
            assertTrue(meta.optBoolean(VeraAddonClient.MERGED_NAME_KEY, false))

            val d = Details.from(metaJsonToDetailsJson(meta))!!
            val byId = d.videos.associateBy { it.id }
            // season 1: 2 episodes in both, blanks filled, nothing overwritten
            assertEquals("aio 1.1", byId["$show:1:1"]!!.overview)
            assertEquals("https://img.example/c11.jpg", byId["$show:1:1"]!!.thumbnail)
            assertEquals("cine 1.2", byId["$show:1:2"]!!.overview)
            assertEquals("https://img.example/c12.jpg", byId["$show:1:2"]!!.thumbnail)
            assertTrue(byId["$show:1:2"]!!.released!!.startsWith("1993-08-29"))
            // season 2: 3 episodes against 2, left untouched
            for (e in 1..3) {
                assertNull("2.$e overview", byId["$show:2:$e"]!!.overview)
                assertNull("2.$e thumbnail", byId["$show:2:$e"]!!.thumbnail)
            }
            assertNull(byId["$show:3:1"]!!.overview)

            // not a merged show: the kept answer's own name, no flag
            client.clearMemory()
            val plain = client.fetchMeta(addons, "series", show, forceNetwork = true)
            assertEquals("Power Rangers", plain.metaJson!!.getString("name"))
            assertFalse(plain.metaJson!!.optBoolean(VeraAddonClient.MERGED_NAME_KEY, false))

            // movies take the first answer
            val began = System.nanoTime()
            val movie = client.fetchMeta(addons, "movie", film, forceNetwork = true)
            assertEquals("com.linvo.cinemeta", movie.sourceAddonId)
            assertEquals("Cine Film", movie.metaJson!!.getString("name"))
            assertTrue("movie waited", (System.nanoTime() - began) / 1_000_000 < 1_400)
        }
    }

    @Test
    fun mergedNameRuleKeepsCinemetaWhenNoOtherAddonDiffers() {
        fun m(name: String) = JSONObject().put("name", name).put("videos", JSONArray())
        val kept = m("Mighty Morphin Power Rangers")
        VeraAddonClient.mergeSeriesAnswers("com.linvo.cinemeta", kept, listOf("aio.meta" to m("Power Rangers")), mergedParent = true)
        assertEquals("Power Rangers", kept.getString("name"))
        assertTrue(kept.optBoolean(VeraAddonClient.MERGED_NAME_KEY))

        val same = m("Pokémon")
        VeraAddonClient.mergeSeriesAnswers("com.linvo.cinemeta", same, listOf("aio.meta" to m("pokémon")), mergedParent = true)
        assertEquals("Pokémon", same.getString("name"))
        assertFalse(same.has(VeraAddonClient.MERGED_NAME_KEY))

        val notMerged = m("Mighty Morphin Power Rangers")
        VeraAddonClient.mergeSeriesAnswers("com.linvo.cinemeta", notMerged, listOf("aio.meta" to m("Power Rangers")), mergedParent = false)
        assertEquals("Mighty Morphin Power Rangers", notMerged.getString("name"))
    }

    @Test
    fun coreReadyPageTakesTheLongerListKeepingWatchedMarksAndFillsOnlyEqualSeasons() {
        fun v(id: String, s: Int, e: Int, overview: String? = null, watched: Boolean = false, released: String? = null) =
            Video(id, "Ep", s, e, null, released, overview, watched, null, false)
        val core = listOf(v("tt1:1:1", 1, 1, watched = true), v("tt1:1:2", 1, 2))
        val native = listOf(
            v("tt1:1:1", 1, 1, overview = "n11"), v("tt1:1:2", 1, 2, overview = "n12"),
            v("tt1:2:1", 2, 1, released = "2099-01-01T00:00:00.000Z"),
        )
        val longer = seriesVideos("tt1", core, native, today = "2026-12-19")
        assertEquals(3, longer.size)
        assertTrue(longer[0].watched)
        assertEquals("n11", longer[0].overview)
        assertTrue(longer[2].upcoming)

        // same length: the core's list, blanks filled only where the season counts agree
        val core2 = listOf(v("tt1:1:1", 1, 1, overview = "core"), v("tt1:1:2", 1, 2), v("tt1:2:1", 2, 1))
        val native2 = listOf(v("tt1:1:1", 1, 1, overview = "n11"), v("tt1:1:2", 1, 2, overview = "n12"), v("tt1:2:1", 2, 1, overview = "x"))
        val native2Mismatch = listOf(v("tt1:1:1", 1, 1, overview = "n11"), v("tt1:2:1", 2, 1, overview = "n21"), v("tt1:2:2", 2, 2, overview = "n22"))
        val filled = seriesVideos("tt1", core2, native2, today = "2026-12-19")
        assertEquals(listOf("core", "n12", "x"), filled.map { it.overview })
        val mismatch = seriesVideos("tt1", core2, native2Mismatch, today = "2026-12-19")
        // season 1: 2 vs 1, season 2: 1 vs 2 — nothing filled
        assertEquals(listOf("core", null, null), mismatch.map { it.overview })
    }

}
