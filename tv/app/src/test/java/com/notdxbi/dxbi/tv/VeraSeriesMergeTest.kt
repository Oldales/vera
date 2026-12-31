package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The series merge rule (`vera/proofs/SeriesMergeSpec.lean`) on Cinemeta answers recorded 2026-12-18
 * (`vera/test/fixtures/series-merge/`).
 */
class VeraSeriesMergeTest {

    private fun fixturesDir(): File {
        System.getProperty("vera.fixturesDir")?.let { return File(it) }
        val candidates = listOf(File("../../vera/test/fixtures"), File("../vera/test/fixtures"), File("vera/test/fixtures"))
        return candidates.firstOrNull { it.isDirectory } ?: candidates.first()
    }

    private fun meta(id: String): JSONObject =
        JSONObject(File(fixturesDir(), "series-merge/cinemeta-$id.json").readText(Charsets.UTF_8)).getJSONObject("meta")

    private fun show(id: String) = VeraSeriesMerge.showOf(meta(id), id)

    private val mmpr by lazy { show("tt0106064") }
    private val pokemon by lazy { show("tt0168366") }

    @Test
    fun lostGalaxyIsSeasonSevenOfPowerRangers() {
        val v = VeraSeriesMerge.judge(show("tt0175059"), mmpr)
        assertNotNull(v)
        v!!
        assertEquals("tt0106064", v.parentId)
        assertEquals(7, v.season)
        assertEquals(11, v.map.size)
        assertTrue(v.videoId.startsWith("tt0106064:7:"))
        // every Lost Galaxy episode lands in season 7, each on its own parent episode
        assertTrue(v.map.values.all { it.startsWith("tt0106064:7:") })
        assertEquals(v.map.size, v.map.values.toSet().size)
    }

    @Test
    fun zeoAndSamuraiMapOntoTheirSeasons() {
        val zeo = VeraSeriesMerge.judge(show("tt0115319"), mmpr)
        assertNotNull(zeo)
        assertEquals(4, zeo!!.season)
        assertEquals(50, zeo.map.size)

        val samurai = VeraSeriesMerge.judge(show("tt1704503"), mmpr)
        assertNotNull(samurai)
        assertEquals(18, samurai!!.season)
        assertTrue("matched ${samurai.map.size}", samurai.map.size >= 44)
        assertEquals(samurai.map.size, samurai.map.values.toSet().size)
    }

    @Test
    fun pokemonHorizonsIsSeasonTwentyOfPokemon() {
        val v = VeraSeriesMerge.judge(show("tt26692417"), pokemon)
        assertNotNull(v)
        assertEquals(20, v!!.season)
        assertEquals("tt0168366", v.parentId)
        assertTrue("matched ${v.map.size}", v.map.size >= 160)
        assertEquals(v.map.size, v.map.values.toSet().size)
    }

    /** `vera/stats/series-merge.js` has the same rule for the watch diary, and its test reads the same answers. */
    @Test
    fun answersWhatThePluginAnswers() {
        val both = JSONObject(File(fixturesDir(), "series-merge/verdicts.json").readText(Charsets.UTF_8))
        fun rows(key: String) = both.getJSONArray(key).let { a -> (0 until a.length()).map { a.getJSONObject(it) } }
        fun words(o: JSONObject, key: String) = if (o.isNull(key)) null else o.getJSONArray(key).let { a -> (0 until a.length()).map { a.getString(it) } }
        val ids = both.getJSONArray("shows").let { a -> (0 until a.length()).map { a.getString(it) } }
        val shows = ids.map { show(it) }
        val found = shows.flatMap { split -> shows.mapNotNull { VeraSeriesMerge.judge(split, it) } }
        assertEquals(rows("verdicts").map { VeraSeriesMerge.Verdict.fromJson(it) }, found)
        for (o in rows("titles")) assertEquals(o.getString("raw"), words(o, "words"), VeraSeriesMerge.normTitle(o.getString("raw")))
        for (o in rows("queries")) assertEquals(o.getString("name"), words(o, "short"), VeraSeriesMerge.shortQueries(o.getString("name")))
        for (o in rows("days")) assertEquals(o.getString("raw"), if (o.isNull("day")) null else o.getLong("day"), VeraSeriesMerge.dayOf(o.getString("raw")))
    }

    @Test
    fun unrelatedShowsAreNotSplits() {
        // two franchises that aired in the same years
        assertNull(VeraSeriesMerge.judge(show("tt0175059"), pokemon))
        assertNull(VeraSeriesMerge.judge(show("tt0115319"), pokemon))
        assertNull(VeraSeriesMerge.judge(show("tt26692417"), mmpr))
        // the parent is never a split of its split, nor of itself
        assertNull(VeraSeriesMerge.judge(mmpr, show("tt0175059")))
        assertNull(VeraSeriesMerge.judge(mmpr, mmpr))
    }

    @Test
    fun splitWithTooFewDatedEpisodesIsRejected() {
        val lg = meta("tt0175059")
        val videos = lg.getJSONArray("videos")
        // keep the dates of only 3 of the 11 episodes
        for (i in 3 until videos.length()) videos.getJSONObject(i).apply { remove("released"); remove("firstAired") }
        assertNull(VeraSeriesMerge.judge(VeraSeriesMerge.showOf(lg, "tt0175059"), mmpr))
        // and 4 of 11: still fewer than half dated
        val lg2 = meta("tt0175059")
        val v2 = lg2.getJSONArray("videos")
        for (i in 4 until v2.length()) v2.getJSONObject(i).apply { remove("released"); remove("firstAired") }
        assertNull(VeraSeriesMerge.judge(VeraSeriesMerge.showOf(lg2, "tt0175059"), mmpr))
    }

    @Test
    fun sameDayDropWithoutTitlesIsRejected() {
        // two shows dropping all their episodes on one day, with generic names: dates alone prove nothing
        fun drop(id: String, n: Int) = VeraSeriesMerge.Show(id, id, 2020, (1..n).map {
            VeraSeriesMerge.Ep("$id:1:$it", 1, it, VeraSeriesMerge.dayOf("2020-01-01"), VeraSeriesMerge.normTitle("Episode $it"))
        })
        assertNull(VeraSeriesMerge.judge(drop("tt1", 8), drop("tt2", 20)))
    }

    @Test
    fun episodeMapIsInjective() {
        val d = VeraSeriesMerge.dayOf("2001-01-01")
        val split = (1..3).map { VeraSeriesMerge.Ep("s:1:$it", 1, it, d, null) }
        val parent = (1..2).map { VeraSeriesMerge.Ep("p:1:$it", 1, it, d, null) }
        val pairs = VeraSeriesMerge.matchEpisodes(split, parent)
        assertEquals(2, pairs.size)
        assertEquals(pairs.size, pairs.map { it.first }.toSet().size)
        assertEquals(pairs.size, pairs.map { it.second }.toSet().size)
    }

    @Test
    fun thresholdsMirrorTheSpec() {
        // SeriesMergeSpec examples: Lost Galaxy, Zeo, Samurai, Horizons accepted; Megaforce and a placeholder show not
        val ok = VeraSeriesMerge.Counts(11, 11, 11, 11, 10, 1019, false)
        assertTrue(VeraSeriesMerge.accepts(ok))
        assertTrue(VeraSeriesMerge.accepts(VeraSeriesMerge.Counts(50, 50, 50, 50, 50, 1019, false)))
        assertTrue(VeraSeriesMerge.accepts(VeraSeriesMerge.Counts(46, 46, 45, 44, 44, 1019, false)))
        assertTrue(VeraSeriesMerge.accepts(VeraSeriesMerge.Counts(166, 166, 162, 162, 147, 1464, false)))
        assertFalse(VeraSeriesMerge.accepts(VeraSeriesMerge.Counts(42, 42, 33, 33, 33, 1019, false)))
        assertFalse(VeraSeriesMerge.accepts(VeraSeriesMerge.Counts(250, 250, 250, 0, 0, 20000, false)))
        assertFalse(VeraSeriesMerge.accepts(VeraSeriesMerge.Counts(250, 250, 250, 3, 3, 20000, false)))

        assertFalse(VeraSeriesMerge.accepts(ok.copy(matched = 3, splitEps = 3, dated = 3)))
        assertFalse(VeraSeriesMerge.accepts(ok.copy(matched = 8))) // 8 of 11 < 80%
        assertTrue(VeraSeriesMerge.accepts(ok.copy(matched = 9, bothTitled = 9, confirmed = 9))) // 9 of 11 ≥ 80%
        assertFalse(VeraSeriesMerge.accepts(ok.copy(confirmed = 5))) // 5 of 11 titled pairs
        assertFalse(VeraSeriesMerge.accepts(ok.copy(sameId = true)))
        assertFalse(VeraSeriesMerge.accepts(ok.copy(parentEps = 11)))
        // titles must confirm MIN_CONFIRMED pairs (no titles at all: never, on any number of days)
        assertFalse(VeraSeriesMerge.accepts(ok.copy(bothTitled = 0, confirmed = 0)))
        assertFalse(VeraSeriesMerge.accepts(ok.copy(bothTitled = 3, confirmed = 3)))
        // ...and at least half of all matched pairs, not only of the titled ones
        assertFalse(VeraSeriesMerge.accepts(ok.copy(bothTitled = 5, confirmed = 5)))
        assertTrue(VeraSeriesMerge.accepts(ok.copy(matched = 10, bothTitled = 5, confirmed = 5)))
    }

    @Test
    fun placeholderTitlesAreNoTitle() {
        for (t in listOf(
            "Episode dated 4 March 2021", "Episode #31.10", "Episode 12", "Ep. 3", "Chapter 7", "Chapter Twelve",
            "2021-03-04", "March 4, 2021", "Monday, March 4th, 2021", "Day 12", "Folge 8", "Episodio 3", "", "  ",
        )) assertNull(t, VeraSeriesMerge.normTitle(t))
        for (t in listOf("Mega Mission", "Episode 12: The Return", "The Sunday Show Must Go On", "Chapter 3: Lost")) {
            assertNotNull(t, VeraSeriesMerge.normTitle(t))
        }
        assertTrue(VeraSeriesMerge.isPlaceholderWord("21st"))
        assertFalse(VeraSeriesMerge.isPlaceholderWord("return"))
    }

    /** A daily show and its companion (Today vs Today with Hoda & Jenna; Raw vs Raw Talk): every day shared. */
    private fun daily(id: String, name: String, from: String, n: Int, title: (Int, String) -> String?) =
        VeraSeriesMerge.Show(id, name, 2000, (0 until n).map { k ->
            val day = VeraSeriesMerge.dayOf(from)!! + k
            VeraSeriesMerge.Ep("$id:1:${k + 1}", 1, k + 1, day, VeraSeriesMerge.normTitle(title(k, "dated $day")))
        })

    @Test
    fun dailyCompanionShowWithPlaceholderTitlesIsNotASplit() {
        val today = daily("tt0044298", "Today", "2021-01-01", 400) { _, d -> "Episode $d" }
        val hoda = daily("tt1234567", "Today with Hoda & Jenna", "2021-01-01", 300) { _, d -> "Episode $d" }
        val pairs = VeraSeriesMerge.matchEpisodes(hoda.eps, today.eps)
        assertEquals(300, pairs.size) // every day lines up...
        assertNull(VeraSeriesMerge.judge(hoda, today)) // ...and titles confirm none of them
        // real titles on the companion only, the parent's are placeholders: nothing to compare, still separate
        val raw = daily("tt0185103", "WWE Raw", "2021-01-04", 200) { _, _ -> "Episode dated 4 January 2021" }
        val talk = daily("tt5000000", "Raw Talk", "2021-01-04", 120) { k, _ -> "Guest night with wrestler number $k" }
        assertNull(VeraSeriesMerge.judge(talk, raw))
        // three real shared titles among placeholders are not enough
        val days = daily("tt0058796", "Days of Our Lives", "2021-01-01", 300) { k, d -> if (k < 3) "Shared night $k zz" else "Episode $d" }
        val salem = daily("tt9000000", "Beyond Salem", "2021-01-01", 60) { k, d -> if (k < 3) "Shared night $k zz" else "Episode $d" }
        assertNull(VeraSeriesMerge.judge(salem, days))
    }

    @Test
    fun megaforceStaysSeparate() {
        // recorded 2026-12-19: the parent lists Megaforce as season 20 but only 33 of 42 dates line up
        assertNull(VeraSeriesMerge.judge(show("tt2236126"), mmpr))
    }

    @Test
    fun sameDayTiesGoToTheExactTitleThenTheSameKind() {
        val d = VeraSeriesMerge.dayOf("2010-05-01")
        fun ep(id: String, s: Int, e: Int, title: String?) = VeraSeriesMerge.Ep(id, s, e, d, VeraSeriesMerge.normTitle(title))
        // an agreeing but longer special listed before the premiere with the very same title
        val split = listOf(ep("s:1:1", 1, 1, "Big Day Out at Sea"))
        val parent = listOf(ep("p:0:5", 0, 5, "Big Day Out at the Sea Special"), ep("p:7:1", 7, 1, "Big Day Out at Sea"))
        assertEquals(listOf(0 to 1), VeraSeriesMerge.matchEpisodes(split, parent))
        // no titles: a regular episode goes to the regular one, a special to the special, whatever the list order
        val split2 = listOf(ep("s:1:1", 1, 1, null), ep("s:0:1", 0, 1, null))
        val parent2 = listOf(ep("p:0:5", 0, 5, null), ep("p:7:1", 7, 1, null))
        assertEquals(setOf(0 to 1, 1 to 0), VeraSeriesMerge.matchEpisodes(split2, parent2).toSet())
    }

    @Test
    fun daysAreReadWithoutJavaTime() {
        assertEquals(0L, VeraSeriesMerge.dayOf("1970-01-01"))
        assertEquals(11017L, VeraSeriesMerge.dayOf("2000-03-01T00:00:00.000Z"))
        assertEquals(19782L, VeraSeriesMerge.dayOf("2024-02-29"))
        assertNull(VeraSeriesMerge.dayOf("2023-02-29"))
        assertNull(VeraSeriesMerge.dayOf("2023-13-01"))
        assertNull(VeraSeriesMerge.dayOf("soon"))
        assertEquals(1999, VeraSeriesMerge.yearOfDay(VeraSeriesMerge.dayOf("1999-12-31")!!))
        assertEquals(2000, VeraSeriesMerge.yearOfDay(VeraSeriesMerge.dayOf("2000-01-01")!!))
        assertEquals(1969, VeraSeriesMerge.yearOfDay(-1))
        assertEquals(19782L, VeraSeriesMerge.todayEpochDay(19782L * 86_400_000L + 5))
    }

    @Test
    fun daysAreWrittenWithoutJavaTimeAndReadBack() {
        assertEquals("1970-01-01", VeraSeriesMerge.isoOfDay(0))
        assertEquals("1969-12-31", VeraSeriesMerge.isoOfDay(-1))
        assertEquals("2024-02-29", VeraSeriesMerge.isoOfDay(19782))
        for (day in -40_000L..60_000L) {
            val iso = VeraSeriesMerge.isoOfDay(day)
            assertEquals(java.time.LocalDate.ofEpochDay(day).toString(), iso)
            assertEquals(day, VeraSeriesMerge.dayOf(iso))
        }
    }

    @Test
    fun pickMostTakesMostEpisodesFirstOnTies() {
        assertEquals(1, VeraSeriesMerge.pickMost(listOf(1019, 1023, 1023)))
        assertEquals(0, VeraSeriesMerge.pickMost(listOf(50, 50)))
        assertEquals(0, VeraSeriesMerge.pickMost(listOf(7)))
        assertEquals(0, VeraSeriesMerge.pickMost(emptyList()))
    }

    @Test
    fun fillGapsOnlyFillsBlanksInEqualSeasons() {
        fun ep(s: Int, e: Int, overview: String?, thumb: String?) = JSONObject()
            .put("id", "tt1:$s:$e").put("season", s).put("episode", e)
            .apply { overview?.let { put("overview", it) }; thumb?.let { put("thumbnail", it) } }
        val mine = JSONArray()
            .put(ep(1, 1, "mine", null)).put(ep(1, 2, null, null))
            .put(ep(2, 1, null, null))
        val theirs = JSONArray()
            .put(ep(1, 1, "theirs", "t11")).put(JSONObject().put("id", "x").put("season", 1).put("episode", 2).put("description", "d12").put("firstAired", "2000-01-02"))
            .put(ep(2, 1, "s21", "t21")).put(ep(2, 2, "s22", "t22"))
        val n = VeraSeriesMerge.fillGaps(mine, theirs)
        assertEquals("mine", mine.getJSONObject(0).getString("overview")) // never overwritten
        assertEquals("t11", mine.getJSONObject(0).getString("thumbnail"))
        assertEquals("d12", mine.getJSONObject(1).getString("overview"))
        assertEquals("2000-01-02", mine.getJSONObject(1).getString("released"))
        assertFalse(mine.getJSONObject(2).has("overview")) // season 2: 1 episode vs 2, left alone
        assertEquals(3, n)
    }

    @Test
    fun fillGapsReadsTheFirstEntryForAnEpisode() {
        // SeriesMergeSpec.lookup_first: two answers for one episode number, the first fills
        val mine = JSONArray()
            .put(JSONObject().put("id", "tt1:1:1").put("season", 1).put("episode", 1))
            .put(JSONObject().put("id", "tt1:1:2").put("season", 1).put("episode", 2))
        val theirs = JSONArray()
            .put(JSONObject().put("id", "a").put("season", 1).put("episode", 1).put("overview", "first"))
            .put(JSONObject().put("id", "b").put("season", 1).put("episode", 1).put("overview", "second"))
        VeraSeriesMerge.fillGaps(mine, theirs)
        assertEquals("first", mine.getJSONObject(0).getString("overview"))
        assertFalse(mine.getJSONObject(1).has("overview"))
    }

    @Test
    fun titleNormalizationToleratesNumeralsAndPunctuation() {
        assertEquals(VeraSeriesMerge.normTitle("Journey's End (Part II)"), VeraSeriesMerge.normTitle("Journeys End, Pt. 2"))
        assertNull(VeraSeriesMerge.normTitle("Episode 12"))
        assertNull(VeraSeriesMerge.normTitle("  "))
        assertTrue(VeraSeriesMerge.titlesAgree(VeraSeriesMerge.normTitle("The Pokémon Café")!!, VeraSeriesMerge.normTitle("Pokemon Cafe")!!))
        assertFalse(VeraSeriesMerge.titlesAgree(VeraSeriesMerge.normTitle("Silent Sleep")!!, VeraSeriesMerge.normTitle("The Sunflower Search")!!))
    }

    @Test
    fun candidatesAndShortQueries() {
        assertTrue(VeraSeriesMerge.isParentCandidate("Power Rangers Lost Galaxy", 1999, "Mighty Morphin Power Rangers", 1993))
        assertFalse(VeraSeriesMerge.isParentCandidate("Power Rangers Lost Galaxy", 1999, "Power Rangers Lightspeed Rescue", 2000))
        assertFalse(VeraSeriesMerge.isParentCandidate("Lost Galaxy", 1999, "Pokémon", 1997))

        assertEquals(listOf("Power Rangers Lost", "Power Rangers"), VeraSeriesMerge.shortQueries("Power Rangers Lost Galaxy"))
        assertEquals(listOf("Pokémon Horizons", "Pokémon"), VeraSeriesMerge.shortQueries("Pokémon Horizons: The Series"))
        assertEquals(emptyList<String>(), VeraSeriesMerge.shortQueries("Zeo"))
    }

    @Test
    fun verdictSurvivesJson() {
        val v = VeraSeriesMerge.judge(show("tt0175059"), mmpr)!!
        assertEquals(v, VeraSeriesMerge.Verdict.fromJson(JSONObject(v.toJson().toString())))
    }

    @Test
    fun samuraiSpansTwoParentSeasons() {
        // Samurai (one IMDb id) is Power Rangers seasons 18 (Samurai) and 19 (Super Samurai)
        val v = VeraSeriesMerge.judge(show("tt1704503"), mmpr)!!
        val seasons = v.map.values.map { it.split(":")[1].toInt() }.toSet()
        assertTrue("seasons $seasons", 18 in seasons && 19 in seasons)
        // specials (season 0) may map onto the parent's specials; regular episodes only onto 18 and 19
        assertTrue("seasons $seasons", seasons.all { it == 0 || it == 18 || it == 19 })
        // a split episode from the second half opens in season 19
        val late = v.map.entries.first { it.value.startsWith("tt0106064:19:") }
        assertEquals(late.value, VeraSeriesMerge.parentVideoFor(v, late.key))
        // the show itself opens where it starts
        assertEquals(v.videoId, VeraSeriesMerge.parentVideoFor(v, null))
        assertEquals(v.videoId, VeraSeriesMerge.parentVideoFor(v, "tt1704503:99:99"))
    }

    private fun verdict(split: String, parent: String, season: Int) =
        VeraSeriesMerge.Verdict(split, parent, season, "$parent:$season:1", emptyMap())

    @Test
    fun collapseKeepsOneEntryPerShowAtItsBestRank() {
        val known = mapOf(
            "zeo" to verdict("zeo", "mmpr", 4),
            "lg" to verdict("lg", "mmpr", 7),
        )
        // parent ranked below its splits: it moves up to the best split's rank, shown as itself
        val withParent = VeraSeriesMerge.collapse(listOf("lg", "other", "zeo", "mmpr")) { known[it] }
        assertEquals(listOf(VeraSeriesMerge.Entry(3, null), VeraSeriesMerge.Entry(1, null)), withParent)

        // parent missing: the best split carries it, labelled with its season only (no split name)
        val noParent = VeraSeriesMerge.collapse(listOf("other", "lg", "zeo")) { known[it] }
        assertEquals(listOf(VeraSeriesMerge.Entry(0, null), VeraSeriesMerge.Entry(1, known["lg"])), noParent)
        assertEquals("Season 7", VeraSeriesMerge.searchLabel(noParent[1].via!!))

        // nothing known: unchanged
        val plain = VeraSeriesMerge.collapse(listOf("a", "b", "c")) { null }
        assertEquals(listOf(0, 1, 2), plain.map { it.index })
        assertTrue(plain.all { it.via == null })

        // a verdict that isn't for this id (or points at itself) is ignored
        val odd = VeraSeriesMerge.collapse(listOf("a", "b")) { id -> verdict("x", "b", 2).takeIf { id == "a" } }
        assertEquals(listOf(0, 1), odd.map { it.index })
    }

    @Test
    fun collapseMatchesTheSpecExample() {
        // SeriesMergeSpec: collapse [2, 5, 3, 1] with 2 and 3 split from 1 = [1, 5]
        val par = mapOf("2" to verdict("2", "1", 2), "3" to verdict("3", "1", 3))
        val ids = listOf("2", "5", "3", "1")
        val shown = VeraSeriesMerge.collapse(ids) { par[it] }.map { ids[it.index] }
        assertEquals(listOf("1", "5"), shown)
    }
}
