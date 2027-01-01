package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.ranking.VeraAiringNow
import com.notdxbi.dxbi.tv.ranking.VeraSkipNumbers
import com.notdxbi.dxbi.tv.ranking.VeraSkipNumbers.Count
import com.notdxbi.dxbi.tv.ranking.VeraSkipNumbers.Entry
import com.notdxbi.dxbi.tv.ranking.VeraSkipNumbers.Episode
import com.notdxbi.dxbi.tv.ranking.VeraSkipNumbers.Target
import com.notdxbi.dxbi.tv.ranking.VeraTitleIdentity
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The anime rules on what the addons, Cinemeta, ARM and AniList answered on 2027-01-01 */
class VeraAnimeRulesTest {

    // ---- TitleIdentitySpec.lean ----

    private fun meta(id: String, type: String = "series", video: String? = null, vararg fields: Pair<String, Any>) = JSONObject()
        .put("id", id).put("type", type).apply {
            for ((k, v) in fields) put(k, v)
            if (video != null) put("videos", JSONArray().put(JSONObject().put("id", "$video:1")).put(JSONObject().put("id", "$video:2")))
        }

    private val onePiece = meta("mal:57557", video = "kitsu:48322", fields = arrayOf("_kitsuId" to 48322))
    private val beyblade = meta("kitsu:13510", video = "kitsu:13510", fields = arrayOf("imdb_id" to "tt6348126"))

    @Test
    fun anAnswerForAnotherTitleIsNeverUsedNextToTheRightOne() {
        assertFalse(VeraTitleIdentity.same(onePiece, beyblade))
        assertEquals(listOf(0), VeraTitleIdentity.usable(listOf(onePiece, beyblade), "mal:57557"))
        assertEquals(listOf(1), VeraTitleIdentity.usable(listOf(beyblade, onePiece), "mal:57557"))
        assertEquals(emptyList<Int>(), VeraTitleIdentity.usable(emptyList(), "mal:57557"))

        // ARM's answer of 2027-01-01 (arm.haglund.dev/api/v2/ids?source=myanimelist&id=57557)
        assertEquals("myanimelist" to "57557", VeraTitleIdentity.listPlace("mal:57557"))
        assertEquals(null, VeraTitleIdentity.listPlace("tt0388629"))
        val arm = JSONObject("""{"anidb":18325,"anilist":171630,"imdb":null,"kitsu":48322,"myanimelist":57557,"media":"ONA","themoviedb":null}""")
        val list = VeraTitleIdentity.list(arm, "mal:57557")
        assertEquals(mapOf("mal" to "57557", "kitsu" to "48322", "anilist" to "171630", "anidb" to "18325"), list)
        assertEquals("another title's answer says nothing", null, VeraTitleIdentity.list(arm, "mal:34901"))
        assertEquals("nothing to compare by", null, VeraTitleIdentity.list(JSONObject("""{"myanimelist":65302,"kitsu":null}"""), "mal:65302"))
        val kitsuPiece = meta("kitsu:48322", video = "kitsu:48322")
        assertTrue(VeraTitleIdentity.listed(kitsuPiece, list, "mal:57557"))
        assertFalse(VeraTitleIdentity.listed(beyblade, list, "mal:57557"))
        assertFalse(VeraTitleIdentity.listed(kitsuPiece, null, "mal:57557"))
        assertFalse("only the number that was asked for", VeraTitleIdentity.listed(meta("tmdb:67667", fields = arrayOf("mal_id" to 57557)), list, "mal:57557"))
        assertEquals("both translated: the one ARM has under this id", listOf(1), VeraTitleIdentity.usable(listOf(beyblade, kitsuPiece), "mal:57557", list))
        val sharesImdb = listOf(meta("kitsu:48322", fields = arrayOf("imdb_id" to "tt30476502")), meta("anilist:999", fields = arrayOf("imdb_id" to "tt30476502")))
        assertEquals("a wrong number next to the right IMDb id", listOf(0), VeraTitleIdentity.usable(sharesImdb, "mal:57557", list))
        assertFalse("ARM still has to say which", VeraTitleIdentity.agreed(sharesImdb, "mal:57557"))
        assertTrue(VeraTitleIdentity.agreed(listOf(sharesImdb[0], kitsuPiece), "mal:57557"))
        assertTrue(VeraTitleIdentity.agreed(listOf(beyblade, onePiece), "mal:57557"))
        val imdbOnly = meta("tt30476502")
        assertEquals("ARM says Beyblade is another show", listOf(1), VeraTitleIdentity.usable(listOf(beyblade, imdbOnly), "mal:57557", list))
        assertEquals("all there is", listOf(0), VeraTitleIdentity.usable(listOf(beyblade), "mal:57557", list))
        assertFalse(VeraTitleIdentity.agreed(listOf(beyblade, imdbOnly), "mal:57557"))
        val mixed = listOf(meta("anilist:171630"), meta("kitsu:13510", fields = arrayOf("_anilistId" to 171630)))
        assertFalse("one number in common, and another show's", VeraTitleIdentity.agreed(mixed, "mal:57557"))
        assertEquals(listOf(0), VeraTitleIdentity.usable(mixed, "mal:57557", list))
        assertTrue("nothing for ARM to compare", VeraTitleIdentity.agreed(listOf(imdbOnly, meta("tt30476502")), "mal:57557"))
        assertFalse("half of it is broken", VeraTitleIdentity.about(JSONObject("""{"myanimelist":57557,"kitsu":13510.8}"""), "mal:57557"))
        assertEquals("no whole numbers", null, VeraTitleIdentity.list(JSONObject("""{"myanimelist":57557.9,"kitsu":13510.8}"""), "mal:57557"))
        assertFalse("a fault", VeraTitleIdentity.about(JSONObject("{}"), "mal:57557"))
        assertTrue("known, with no other number", VeraTitleIdentity.about(JSONObject("""{"myanimelist":65302,"kitsu":null}"""), "mal:65302"))
        assertEquals("the first one, when ARM can't say", listOf(0), VeraTitleIdentity.usable(listOf(beyblade, kitsuPiece), "mal:57557"))
        assertEquals("a direct answer decides", listOf(1), VeraTitleIdentity.usable(listOf(beyblade, onePiece), "mal:57557", list))
    }

    @Test
    fun theSameTitleUnderAnotherDatabasesIdStillFillsIn() {
        val asked = meta("mal:60253", fields = arrayOf("_kitsuId" to "49923"))
        val kitsu = meta("kitsu:49923", video = "kitsu:49923", fields = arrayOf("imdb_id" to "tt37038572"))
        assertEquals(listOf(0, 1), VeraTitleIdentity.usable(listOf(asked, kitsu), "mal:60253"))
        // (alone it's all there is; a second one counts when it's the same)
        assertEquals(listOf(0), VeraTitleIdentity.usable(listOf(kitsu, beyblade), "mal:60253"))
        // two seasons share an IMDb id and are still two titles
        val second = meta("kitsu:50001", fields = arrayOf("imdb_id" to "tt37038572"))
        assertFalse(VeraTitleIdentity.same(kitsu, second))
        // a show put together from several entries has no one number
        val mixed = meta("x").put("videos", JSONArray().put(JSONObject().put("id", "kitsu:1:1")).put(JSONObject().put("id", "kitsu:2:1")))
        assertTrue(VeraTitleIdentity.ids(mixed).isEmpty())
    }

    @Test
    fun imdbIdsAreLeftAlone() {
        assertTrue(VeraTitleIdentity.direct(meta("tmdb:5"), "tt0388629"))
        assertEquals(listOf(0, 1), VeraTitleIdentity.usable(listOf(meta("tt0388629"), meta("tmdb:5")), "tt0388629"))
    }

    @Test
    fun aSeriesIsntTheFilmThatWasAskedFor() {
        // Bocchi the Rock! Movie came back as the series Magical Explorer
        val explorer = meta("kitsu:47985", type = "series")
        assertTrue(VeraTitleIdentity.otherKind(explorer, "movie", "mal:65302"))
        assertFalse(VeraTitleIdentity.otherKind(explorer, "series", "mal:65302"))
        assertFalse(VeraTitleIdentity.otherKind(meta("mal:65302", type = "series"), "movie", "mal:65302"))
        assertFalse(VeraTitleIdentity.otherKind(meta("kitsu:1", type = "anime"), "movie", "mal:65302"))
    }

    @Test
    fun whatTheCoreShowsWaitsForTheRightAnswer() {
        fun core(own: JSONObject?, settled: Boolean, core: JSONObject = beyblade) = VeraTitleIdentity.core(core, own, settled, "mal:57557")
        assertEquals(VeraTitleIdentity.Core.WAIT, core(null, false))
        assertEquals(VeraTitleIdentity.Core.OTHER, core(onePiece, true))
        assertEquals(VeraTitleIdentity.Core.RIGHT, core(null, true))
        assertEquals(VeraTitleIdentity.Core.RIGHT, core(null, false, onePiece))
        assertEquals(VeraTitleIdentity.Core.RIGHT, core(onePiece, true, meta("kitsu:48322")))
    }

    @Test
    fun anotherTitlesAnswerFillsNothingInOnTheRightPage() {
        val core = meta("mal:57557", video = "kitsu:48322")
        assertFalse(VeraTitleIdentity.fills(core, beyblade, "mal:57557"))
        assertTrue(VeraTitleIdentity.fills(core, onePiece, "mal:57557"))
        assertTrue("the same title elsewhere", VeraTitleIdentity.fills(core, meta("kitsu:48322"), "mal:57557"))
        // (a wrong translation that says elsewhere on it which id it was asked for is still another title, once noted too)
        val claims = meta("kitsu:13510", video = "kitsu:13510", fields = arrayOf("mal_id" to 57557)).also { VeraTitleIdentity.note(it, "mal:57557") }
        assertFalse(VeraTitleIdentity.direct(claims, "mal:57557"))
        assertFalse(VeraTitleIdentity.fills(core, claims, "mal:57557"))
        val answer = meta("mal:57557").also { VeraTitleIdentity.note(it, "mal:57557") }
        assertTrue("its own answer stays one", VeraTitleIdentity.direct(answer.put("id", "kitsu:48322"), "mal:57557"))
        assertTrue("IMDb ids as before", VeraTitleIdentity.fills(meta("tt0388629"), meta("tmdb:5"), "tt0388629"))
    }

    // ---- AiringNowSpec.lean ----

    @Test
    fun airingNowLeavesOutWhatIsntOut() {
        assertTrue(VeraAiringNow.isRow("mal.airing", "MAL Airing Now"))
        assertTrue(VeraAiringNow.isRow("mal.airing", null))
        assertTrue(VeraAiringNow.isRow("x", "Currently Airing"))
        for (name in listOf("Upcoming Airing", "Airing Soon", "Not Yet Airing", "MAL Top Anime", "Fairing")) assertFalse(name, VeraAiringNow.isRow("x", name))
        fun out(status: String?, released: String?) =
            VeraAiringNow.isOut(JSONObject().put("status", status ?: JSONObject.NULL).put("released", released ?: JSONObject.NULL), "2027-01-01")
        assertFalse("Kaiju No. 8: The Final Mission", out("Not yet aired", "2027-01-01T00:00:00.000Z"))
        assertFalse("The Guy She Was Interested In", out("Upcoming", "2027-01-08T14:00:00.000Z"))
        assertTrue("SAKAMOTO DAYS", out("Continuing", "2025-01-10T15:00:00.000Z"))
        assertTrue("Spirit Circle", out("Currently Airing", "2026-12-27T00:00:00.000Z"))
        assertFalse(out(null, "2027-01-02T00:00:00.000Z"))
        assertTrue(out(null, "2027-01-01T00:00:00.000Z"))
        assertTrue(out(null, null))
    }

    // ---- SkipNumberSpec.lean ----

    private fun shown(vararg seasons: Int, aired: Int = Int.MAX_VALUE): List<Episode> {
        var n = 0
        return seasons.flatMapIndexed { i, size -> (1..size).map { e -> Episode(i + 1, e, ++n <= aired) } }
    }

    private fun find(entries: List<Entry>, shown: List<Episode>, counts: Map<Int, Count>, season: Int, number: Int): Target? =
        VeraSkipNumbers.runs(entries, season).firstNotNullOfOrNull { VeraSkipNumbers.place(it, shown, counts, season, number) }

    @Test
    fun narutoIsOneEntryRightThrough() {
        val entries = listOf(Entry(20, null, true), Entry(7367, 0, false), Entry(1074, 0, false))
        val episodes = shown(35, 48, 48, 48, 41)
        val counts = mapOf(20 to Count(220, null))
        assertEquals(Target(20, 1), find(entries, episodes, counts, 1, 1))
        assertEquals(Target(20, 36), find(entries, episodes, counts, 2, 1))
        assertEquals(Target(20, 220), find(entries, episodes, counts, 5, 41))
        assertNull("no such episode", find(entries, episodes, counts, 5, 42))
        assertNull("one episode more than the entry has", find(entries, shown(35, 48, 48, 48, 42), counts, 2, 1))
        assertNull("AniList doesn't know it", find(entries, episodes, emptyMap(), 2, 1))
    }

    @Test
    fun aRunOfSeveralEntriesAndOneUpToTheNextFiledSeason() {
        // Fairy Tail: 175 + 102 + 51
        val fairy = listOf(Entry(6702, null, true), Entry(22043, null, true), Entry(35972, null, true))
        val counts = mapOf(6702 to Count(175, null), 22043 to Count(102, null), 35972 to Count(51, null))
        assertEquals(Target(22043, 5), find(fairy, shown(48, 48, 54, 25, 102, 51), counts, 5, 5))
        assertNull("one in the middle without a count", find(fairy, shown(48, 48, 54, 25, 102, 51), counts + (22043 to Count(null, null)), 5, 5))
        // Bleach: 366 up to season 17, which has entries of its own
        val bleach = listOf(Entry(269, null, true), Entry(41467, 17, true))
        val sizes = intArrayOf(20, 21, 22, 28, 18, 22, 20, 16, 22, 16, 7, 17, 36, 51, 26, 24, 13)
        assertEquals(Target(269, 64), find(bleach, shown(*sizes), mapOf(269 to Count(366, null)), 4, 1))
        assertTrue(VeraSkipNumbers.runs(bleach, 17).isEmpty())
        // a first season that runs on into the next ones
        val first = listOf(Entry(5, 1, true))
        assertEquals(Target(5, 15), find(first, shown(12, 12), mapOf(5 to Count(24, null)), 2, 3))
        assertNull("Tower of God's first entry isn't the rest too", find(first, shown(13, 26), mapOf(5 to Count(13, null)), 2, 1))
    }

    @Test
    fun whileAShowIsAiringThisWeeksEpisodeHasANumber() {
        val one = listOf(Entry(21, null, true))
        val counts = mapOf(21 to Count(null, 1180))
        assertEquals(Target(21, 1178), find(one, shown(1154, 30, aired = 1179), counts, 2, 24))
        assertEquals(Target(21, 1182), find(one, shown(1154, 30, aired = 1179), counts, 2, 28))
        assertNull("too far ahead", find(one, shown(1154, 30, aired = 1179), counts, 2, 29))
        assertNull("the two count differently", find(one, shown(1154, 30, aired = 1170), counts, 2, 24))
        // (24 planned on both sides, and 14 out here against 10 there: its planned total says nothing)
        val planned = mapOf(21 to Count(24, 10))
        assertNull(find(one, shown(12, 12, aired = 14), planned, 2, 1))
        assertEquals(Target(21, 12), find(one, shown(11, 13, aired = 11), planned, 2, 1))
    }

    @Test
    fun specialsAndFilmsHoldNoSeason() {
        assertTrue(VeraSkipNumbers.runs(listOf(Entry(1, null, false), Entry(2, 0, true)), 1).isEmpty())
        assertTrue(VeraSkipNumbers.runs(emptyList(), 2).isEmpty())
    }
}
