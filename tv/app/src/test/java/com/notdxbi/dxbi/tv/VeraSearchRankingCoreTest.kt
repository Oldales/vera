package com.notdxbi.dxbi.tv

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.ranking.RankRow
import com.notdxbi.dxbi.tv.ranking.RankTitle
import com.notdxbi.dxbi.tv.ranking.VeraSearchRankingCore
import com.notdxbi.dxbi.tv.ranking.searchBest
import com.notdxbi.dxbi.tv.ranking.searchMatch
import com.notdxbi.dxbi.tv.ranking.searchRanked
import com.notdxbi.dxbi.tv.ranking.searchTops
import com.notdxbi.dxbi.tv.ranking.searchYear
import com.notdxbi.dxbi.tv.ranking.veraAiCatalog

class VeraSearchRankingCoreTest {

    private fun itemObj(
        id: String,
        name: String,
        type: String = "movie",
        year: String? = null,
        poster: String? = null,
    ): JSONObject = JSONObject().apply {
        put("id", id)
        put("type", type)
        put("name", name)
        if (year != null) put("year", year)
        if (poster != null) put("poster", poster)
    }

    private fun rowObj(
        key: String,
        name: String,
        state: String = "Ready",
        items: List<JSONObject> = emptyList(),
        late: Boolean = false,
    ): JSONObject = JSONObject().apply {
        put("key", key)
        put("name", name)
        put("state", state)
        put("late", late)
        put("items", JSONArray(items))
    }

    @Test
    fun malformedJsonReturnsSafeEmptyResult() {
        for (bad in listOf("", "   ", "{broken", "123", "\"hello\"", """{"rows":"nope"}""", """{"rows":[],"details":"bad"}""")) {
            val out = JSONObject(VeraSearchRankingCore.rankSearchJson("dune", bad))
            assertTrue("expected null top for $bad", out.isNull("top"))
            assertEquals(0, out.getJSONArray("rows").length())
            assertFalse(out.getBoolean("noneMatch"))
            assertFalse(out.getBoolean("waiting"))
            assertFalse(out.getBoolean("latePending"))
            assertFalse(out.getBoolean("aiPending"))
            assertEquals(0, out.getInt("notices"))
        }
    }

    @Test
    fun acceptsBareArrayAndPreservesItemMetadata() {
        val rows = JSONArray(
            listOf(
                rowObj(
                    key = "cinemeta/movie/top",
                    name = "Movies",
                    items = listOf(
                        itemObj("tt2", "Dune: Part Two", year = "2024", poster = "https://img/p2.jpg"),
                        itemObj("tt1", "Dune", year = "2021", poster = "https://img/p1.jpg"),
                    ),
                ),
            ),
        )
        val out = JSONObject(VeraSearchRankingCore.rankSearchJson("dune", rows.toString()))
        assertFalse(out.isNull("top"))
        val top = out.getJSONObject("top")
        assertEquals("tt1", top.getString("id"))
        assertEquals("https://img/p1.jpg", top.getString("poster"))
        val ranked = out.getJSONArray("rows")
        assertEquals(2, ranked.length())
        assertEquals("tt1", ranked.getJSONObject(0).getString("id"))
        assertEquals("tt2", ranked.getJSONObject(1).getString("id"))
        assertFalse(out.getBoolean("noneMatch"))
        assertFalse(out.getBoolean("waiting"))
    }

    @Test
    fun noTopResultWhenNoExactMatchExists() {
        val payload = JSONObject().put(
            "rows",
            JSONArray(
                listOf(
                    rowObj(
                        key = "cinemeta/movie/top",
                        name = "Movies",
                        items = listOf(
                            itemObj("tt2", "Dune: Part Two"),
                            itemObj("tt3", "Dune: Prophecy", type = "series"),
                        ),
                    ),
                ),
            ),
        )
        val out = JSONObject(VeraSearchRankingCore.rankSearchJson("dune", payload.toString()))
        assertTrue("non-exact query must not invent a Top Result", out.isNull("top"))
        assertEquals(2, out.getJSONArray("rows").length())
        assertFalse(out.getBoolean("noneMatch"))
    }

    @Test
    fun detailsWithExplicitNullDemotesLittleKnownExactMatchBehindWellKnownMatch() {
        val payload = JSONObject()
            .put(
                "rows",
                JSONArray(
                    listOf(
                        rowObj(
                            key = "addon/series/search",
                            name = "Series",
                            items = listOf(
                                itemObj("tt31076325", "Frieren", type = "series"),
                                itemObj("tt22248376", "Frieren: Beyond Journey's End", type = "series"),
                            ),
                        ),
                    ),
                ),
            )
            .put(
                "details",
                JSONObject()
                    .put("tt31076325", JSONObject.NULL)
                    .put("tt22248376", JSONObject().put("votes", 1034).put("popularity", 59.14)),
            )

        val out = JSONObject(VeraSearchRankingCore.rankSearchJson("frieren", payload.toString()))
        assertTrue("little-known exact match should not take Top Result when well-known match exists", out.isNull("top"))
        val ranked = out.getJSONArray("rows")
        assertEquals("tt22248376", ranked.getJSONObject(0).getString("id"))
        assertEquals("tt31076325", ranked.getJSONObject(1).getString("id"))
    }

    @Test
    fun waitingLatePendingAiPendingNoticesAndNoneMatchFlags() {
        val notice = itemObj("err:1", "⚠ Search unavailable")
        val unrelated = itemObj("tt99", "Star Wars")
        val aiPick = itemObj("tt88", "The Matrix")

        // Ordinary row ready with unrelated item + notice, AI row loading, late ordinary row loading
        val payload = JSONObject().put(
            "rows",
            JSONArray(
                listOf(
                    rowObj("a/movie/search", "Movies", "Ready", listOf(notice, unrelated)),
                    rowObj("b/movie/search", "Slow Movies", "Loading", emptyList(), late = true),
                    rowObj("aiometadata/other/gemini.search", "AI Search", "Loading", emptyList()),
                ),
            ),
        )
        val out = JSONObject(VeraSearchRankingCore.rankSearchJson("inception", payload.toString()))
        assertFalse("late & AI pending should not block once another row found a title", out.getBoolean("waiting"))
        assertTrue(out.getBoolean("latePending"))
        assertTrue(out.getBoolean("aiPending"))
        assertEquals(1, out.getInt("notices"))
        assertFalse("noneMatch stays false while latePending", out.getBoolean("noneMatch"))
        assertEquals(1, out.getJSONArray("rows").length())
        assertEquals("tt99", out.getJSONArray("rows").getJSONObject(0).getString("id"))

        // Once late row resolves and AI row resolves with an AI pick, AI pick ranks ahead of unrelated miss
        val settled = JSONObject().put(
            "rows",
            JSONArray(
                listOf(
                    rowObj("a/movie/search", "Movies", "Ready", listOf(unrelated)),
                    rowObj("aiometadata/other/gemini.search", "AI Search", "Ready", listOf(aiPick)),
                ),
            ),
        )
        val out2 = JSONObject(VeraSearchRankingCore.rankSearchJson("movies like inception", settled.toString()))
        assertFalse(out2.getBoolean("waiting"))
        assertFalse(out2.getBoolean("latePending"))
        assertFalse(out2.getBoolean("aiPending"))
        assertTrue(out2.getBoolean("noneMatch"))
        val r2 = out2.getJSONArray("rows")
        assertEquals("tt88", r2.getJSONObject(0).getString("id"))
        assertEquals("tt99", r2.getJSONObject(1).getString("id"))
    }

    @Test
    fun coreRulesMatchExpectedRankingBehavior() {
        assertEquals(0, searchMatch("A Knight of the Seven Kingdoms", "knight of the seven kingdoms"))
        assertEquals(0, searchMatch("Tanuki to Kitsune", "tanuki and kitsune"))
        assertEquals(0, searchMatch("Ocean's Eleven", "oceans 11"))
        assertEquals(0, searchMatch("Interstellar", "interstelar"))
        assertTrue(veraAiCatalog("gemini.search", "AI Search"))
        assertFalse(veraAiCatalog("search.movie", "Movies Search"))
        assertEquals(2024, searchYear(RankTitle("tt1", "movie", "Dune", year = "2024-03-01")))
        val rows = listOf(
            RankRow("a/movie/search", "Movies", "Ready", listOf(RankTitle("tt1", "movie", "Men"), RankTitle("tt2", "movie", "X-Men"))),
        )
        val ranked = searchRanked(rows, "x-men")
        assertNotNull(ranked.firstOrNull())
        assertEquals("X-Men", ranked[0].name)
    }

    @Test
    fun emitsExactRowAndItemSourceIndicesForRoundRobinDedup() {
        val payload = JSONObject().put(
            "rows",
            JSONArray(
                listOf(
                    rowObj(
                        "a1/movie/m",
                        "A1",
                        "Ready",
                        listOf(
                            itemObj("tt100", "Other Film"),
                            itemObj("tt200", "Wrong Copy"),
                        ),
                    ),
                    rowObj(
                        "a2/movie/m2",
                        "A2",
                        "Ready",
                        listOf(
                            itemObj("tt200", "The Constructor"),
                        ),
                    ),
                ),
            ),
        )
        val out = JSONObject(VeraSearchRankingCore.rankSearchJson("the constructor", payload.toString()))
        val top = out.getJSONObject("top")
        assertEquals("The Constructor", top.getString("name"))
        assertEquals(1, top.getInt("rowIndex"))
        assertEquals(0, top.getInt("itemIndex"))
        val first = out.getJSONArray("rows").getJSONObject(0)
        assertEquals(1, first.getInt("rowIndex"))
        assertEquals(0, first.getInt("itemIndex"))
    }

    @Test
    fun searchWordFoldingSlipsNumbersJoiningAndPopularityRules() {
        // Variant spellings, accents, hyphens, Roman numerals, and number words
        assertEquals(0, searchMatch("A Knight of the Seven Kingdoms", "a knight of the seven kingdoms"))
        assertEquals(0, searchMatch("Spider-Man", "spiderman"))
        assertEquals(0, searchMatch("Spider-Man: No Way Home", "spider man no way home"))
        assertEquals(0, searchMatch("Ocean's Eleven", "oceans eleven"))
        assertEquals(0, searchMatch("Ocean's Thirteen", "ocean's 13"))
        assertEquals(0, searchMatch("Apollo 13", "apollo thirteen"))
        assertEquals(0, searchMatch("Final Fantasy XV", "final fantasy 15"))
        assertEquals(0, searchMatch("Malcolm X", "malcolm")) // "x" stays a joining word, not 10
        assertEquals(0, searchMatch("Pokémon", "pokemon"))
        assertEquals(0, searchMatch("Dune: Part Two", "dune part 2"))
        assertEquals(0, searchMatch("Dune: Part Two", "dune part ii"))
        assertEquals(0, searchMatch("Romeo + Juliet", "romeo and juliet"))
        assertEquals(0, searchMatch("The Office", "office"))
        assertEquals(0, searchMatch("Back to the Future", "back to the future"))
        assertEquals(0, searchMatch("Spy x Family", "spy family"))

        // Slips in long words forgiven; short words and differing numbers are not
        assertEquals(0, searchMatch("Interstellar", "intrestellar"))
        assertEquals(0, searchMatch("A Knight of the Seven Kingdoms", "knight of the seven kingdons"))
        assertEquals(4, searchMatch("Dune", "dube"))
        assertEquals(4, searchMatch("Toy Story 3", "toy story 2"))

        // Prefix, words between, reordered, misses, and joined-word matching
        assertEquals(1, searchMatch("Dune: Part Two", "dune"))
        assertEquals(1, searchMatch("Dune: Part Two", "dune par"))
        assertEquals(2, searchMatch("Harry Potter and the Deathly Hallows: Part 2", "harry potter hallows"))
        assertEquals(3, searchMatch("Shin kitsune to tanuki", "tanuki and kitsune"))
        assertEquals(4, searchMatch("Star Wars", "dune"))
        assertEquals(4, searchMatch("Me and You", "and"))
        assertEquals(4, searchMatch("Inception", "movies like inception"))
        assertEquals(4, searchMatch("The Witch: Revenge", "the witchr", slips = false))
        assertEquals(3, searchMatch("Spider-Man: No Way Home", "spiderman", slips = false))
        assertEquals(3, searchMatch("Into the Spiderverse", "spider verse", slips = false))
        assertEquals(4, searchMatch("The New Spider-Man", "piderman", slips = false))

        fun rankNames(names: List<String>, query: String): List<String> =
            searchRanked(
                listOf(RankRow("a/movie/s", "Movies", "Ready", names.mapIndexed { i, n -> RankTitle("tt$i", "movie", n) })),
                query,
            ).map { it.name }

        // Word-overlap fallback ranks partial matches ahead of unrelated misses
        assertEquals(listOf("Toy Story 3", "Star Wars"), rankNames(listOf("Star Wars", "Toy Story 3"), "toy story 2"))
        assertEquals(listOf("Inception", "Star Wars"), rankNames(listOf("Star Wars", "Inception"), "movies like inception"))
        assertEquals(listOf("Interstellar", "Interstellar Wars"), rankNames(listOf("Interstellar Wars", "Interstellar"), "interstelar"))

        // Joining word kept breaks ties (X-Men > Men, X-Files > Files, Y: The Last Man > The Last Man)
        assertEquals(listOf("X-Men", "Men"), rankNames(listOf("Men", "X-Men"), "x-men"))
        assertEquals("X-Men: Apocalypse", rankNames(listOf("Men in Black", "X-Men: Apocalypse"), "x-men").first())
        assertEquals(listOf("The X-Files", "Files"), rankNames(listOf("Files", "The X-Files"), "x files"))
        assertEquals(listOf("Y: The Last Man", "The Last Man"), rankNames(listOf("The Last Man", "Y: The Last Man"), "y the last man"))
        assertEquals(listOf("The Witcher", "The Witch: Revenge"), rankNames(listOf("The Witch: Revenge", "The Witcher"), "the witchr"))

        // Tanuki to Kitsune ordering vs Pom Poko
        val tanuki = rankNames(
            listOf("Kitsune Peach and the Old Immortal", "Tanuki to Kitsune", "Shin kitsune to tanuki", "Ghost Stories: Fox and Tanuki", "Pom Poko"),
            "tanuki and kitsune",
        )
        assertEquals(listOf("Tanuki to Kitsune", "Shin kitsune to tanuki"), tanuki.take(2))
        assertEquals("Pom Poko", tanuki.last())

        // Exact words beat 1-edit slips; slips never steal Top result when typed words match
        val creed = rankNames(listOf("Creep", "Creed III", "Creed II", "Creed"), "creed")
        assertEquals("Creed", creed.first())
        assertEquals("Creep", creed.last())
        assertEquals("Stream", rankNames(listOf("Stream", "Scream 2", "Scream VI", "Screamers"), "scream").last())
        val screamNoExact = listOf("Stream", "Scream 2", "Scream VI").mapIndexed { i, n -> RankTitle("tt$i", "movie", n) }
        assertTrue(searchTops(screamNoExact, "scream").isEmpty())
        val screamWithExact = listOf("Stream", "Scream", "Scream 2").mapIndexed { i, n -> RankTitle("tt$i", "movie", n) }
        assertEquals(listOf("Scream"), searchTops(screamWithExact, "scream").map { it.name })
        val slipTop = listOf("Interstellar", "Interstellar Wars").mapIndexed { i, n -> RankTitle("tt$i", "movie", n) }
        assertEquals(listOf("Interstellar"), searchTops(slipTop, "interstelar").map { it.name })

        // Prefix tie-breaking with popularity and little-known exact match demotion
        val mandala = RankTitle("tmdb:1286594", "movie", "The Mandala")
        val mandalorian = RankTitle("tt8111088", "series", "The Mandalorian")
        val mandalDetails = mapOf<String, JSONObject?>(
            "tt8111088" to JSONObject().put("votes", 11417.0).put("popularity", 41.3443),
        )
        assertEquals(listOf(mandalorian, mandala), searchBest(listOf(mandala, mandalorian), "the mandal", mandalDetails))

        val short = RankTitle("tt31076325", "movie", "Frieren")
        val series = RankTitle("tt22248376", "series", "Frieren: Beyond Journey's End")
        val frierenDetails = mapOf<String, JSONObject?>(
            "tt31076325" to null,
            "tt22248376" to JSONObject().put("votes", 1034.0).put("popularity", 59.1462),
        )
        val frierenOrdered = searchBest(listOf(short, series), "frieren", frierenDetails)
        assertEquals(listOf(series, short), frierenOrdered)
        assertTrue(searchTops(frierenOrdered, "frieren", frierenDetails).isEmpty())
        assertEquals(listOf(short), searchTops(listOf(short), "frieren", frierenDetails))
    }

    @Test
    fun industryStandardPrefixYearLeetPhoneticSubseqAndAcronymSearch() {
        fun rankWithYear(items: List<RankTitle>, query: String, details: Map<String, JSONObject?> = emptyMap()): List<RankTitle> {
            val ranked = searchRanked(listOf(RankRow("a/m/s", "Search", "Ready", items)), query)
            return searchBest(ranked, query, details)
        }

        // 1. Word-level prefix matching ("break bad" beats "Bad Break", "adv time" -> "Adventure Time")
        val breakBad = rankWithYear(
            listOf(
                RankTitle("tt8080674", "movie", "Bad Break", "2018"),
                RankTitle("tt0903747", "series", "Breaking Bad", "2008"),
            ),
            "break bad",
        )
        assertEquals("Breaking Bad", breakBad.first().name)
        assertTrue(searchMatch("Adventure Time", "adv time") < 4)
        assertTrue(searchMatch("Game of Thrones", "game thr") < 4)

        // 2. Year-qualified query beats newer higher-vote remake
        val dune = rankWithYear(
            listOf(
                RankTitle("tt1160419", "movie", "Dune", "2021"),
                RankTitle("tt0087182", "movie", "Dune", "1984"),
            ),
            "dune 1984",
            mapOf(
                "tt1160419" to JSONObject().put("votes", 15000).put("popularity", 90.0),
                "tt0087182" to JSONObject().put("votes", 3000).put("popularity", 30.0),
            ),
        )
        assertEquals("tt0087182", dune.first().id)

        // 3. Interior leetspeak ("se7en" <-> "Seven", "m3gan" <-> "Megan") WITHOUT breaking joined digits ("area51", "oceans11", "apollo13", "fantastic4", "21jumpstreet")
        assertEquals(0, searchMatch("Seven", "se7en"))
        assertEquals(0, searchMatch("Se7en", "seven"))
        assertEquals(0, searchMatch("M3GAN", "megan"))
        assertEquals(0, searchMatch("Area 51", "area51"))
        assertEquals(0, searchMatch("Ocean's Eleven", "oceans11"))
        assertEquals(0, searchMatch("Apollo 13", "apollo13"))
        assertEquals(0, searchMatch("Fantastic 4", "fantastic4"))
        assertEquals(0, searchMatch("21 Jump Street", "21jumpstreet"))

        // 4. Phonetic spelling and interior vowel-drop skeletons WITHOUT short-word false collisions
        assertEquals(0, searchMatch("Joker", "jokr"))
        assertEquals(0, searchMatch("Jurassic Park", "jurasic prk"))
        assertEquals(0, searchMatch("Peaky Blinders", "peaky blindrs"))
        assertEquals(0, searchMatch("Schindler's List", "shindlers list"))
        assertEquals(0, searchMatch("GoodFellas", "goodfelas"))
        assertEquals(0, searchMatch("The Dark Knight", "darkknigt"))
        assertTrue(searchMatch("Avengers: Endgame", "avngrs") < 4)
        assertTrue(searchMatch("The Shawshank Redemption", "shwshank") < 4)
        assertTrue(searchMatch("Star Wars: Episode I - The Phantom Menace", "fantom menace") < 4)

        // Short-word precision guards (Round 1 review: never false-match unrelated short words)
        assertEquals(4, searchMatch("Summer", "super"))
        assertEquals(4, searchMatch("Lower", "looper"))
        assertEquals(4, searchMatch("Matter", "maker"))
        assertEquals(4, searchMatch("Hell", "hello"))
        assertEquals(4, searchMatch("Home", "homer"))
        assertEquals(4, searchMatch("Form", "from"))

        // 5. Acronyms & trailing acronyms ("lotr", "law and order svu")
        val lotr = rankWithYear(
            listOf(
                RankTitle("tt9999999", "movie", "Unrelated Film", "2020"),
                RankTitle("tt0120737", "movie", "The Lord of the Rings: The Fellowship of the Ring", "2001"),
            ),
            "lotr",
        )
        assertEquals("tt0120737", lotr.first().id)
        assertEquals(1, searchMatch("Law & Order: Special Victims Unit", "law and order svu"))
    }
}
