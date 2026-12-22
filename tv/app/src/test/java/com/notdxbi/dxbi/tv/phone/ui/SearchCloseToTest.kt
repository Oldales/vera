package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.search.SearchCloseTo
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** "Close to “x”" under typed Search's "Nothing called “x”." (main quest phase 2, frame 4b) */
class SearchCloseToTest {
    private fun row(id: String, title: String, year: Int = 2021, type: String = "movie", orig: String? = null) =
        JSONObject().put("id", id).put("title", title).put("year", year).put("type", type).put("posterPath", "/p.jpg")
            .apply { if (orig != null) put("origTitle", orig) }

    @Test
    fun `a swapped pair of letters is one step`() {
        assertEquals(1, SearchCloseTo.distance("duen", "dune"))
        assertEquals(0, SearchCloseTo.distance("dune", "dune"))
        assertEquals(3, SearchCloseTo.distance("kitten", "sitting"))
    }

    @Test
    fun `a slip finds the title, most alike first, three at most`() {
        val items = listOf(
            row("tt5", "Dunkirk", 2017),
            row("tt1", "Dune", 2021),
            row("tt2", "Dune: Part Two", 2024),
            row("tt3", "Dien", 2019),
            row("tt4", "The Matrix", 1999),
        )
        val near = SearchCloseTo.pick("duen", items)
        assertEquals(listOf("tt1", "tt2", "tt3"), near.map { it.id })
        assertEquals("2021", near[0].year)
        assertEquals("https://image.tmdb.org/t/p/w185/p.jpg", near[0].poster)
    }

    @Test
    fun `nothing close hides the section`() {
        val items = listOf(row("tt4", "The Matrix", 1999), row("tt6", "Heat", 1995))
        assertTrue(SearchCloseTo.pick("duen", items).isEmpty())
        assertTrue(SearchCloseTo.pick("d", listOf(row("tt1", "Dune"))).isEmpty())
    }

    @Test
    fun `the exact name and non-IMDb ids are left out`() {
        val items = listOf(row("tt1", "Dune"), row("tmdb:9", "Dunes"), row("tt2", "Dume"))
        assertEquals(listOf("tt2"), SearchCloseTo.pick("dune", items).map { it.id })
    }

    @Test
    fun `an original title counts, accents and case don't`() {
        val items = listOf(row("tt7", "Spirited Away", 2001, orig = "Sen to Chihiro no Kamikakushi"), row("tt8", "Amélie", 2001))
        assertEquals(listOf("tt8"), SearchCloseTo.pick("AMELIA", items).map { it.id })
        assertEquals(listOf("tt7"), SearchCloseTo.pick("sen to chihiro", items).map { it.id })
        assertEquals("series", SearchCloseTo.pick("breaking bat", listOf(row("tt9", "Breaking Bad", 2008, "series")))[0].type)
    }

    @Test
    fun `a typed word's slips cover a swap, a wrong or missing vowel, a missing h, a letter too many`() {
        assertTrue("dune" in SearchCloseTo.variants("duen"))
        assertTrue("interstellar" in SearchCloseTo.variants("intersteller"))
        assertTrue("breaking" in SearchCloseTo.variants("breking"))
        assertTrue("oppenheimer" in SearchCloseTo.variants("oppenhimer"))
        assertTrue("godfather" in SearchCloseTo.variants("godfater"))
        assertTrue("gladiator" in SearchCloseTo.variants("gladiatr"))
        assertTrue("jurassic" in SearchCloseTo.variants("jurasic"))
        assertTrue("inception" in SearchCloseTo.variants("inceptoin"))
        assertTrue(SearchCloseTo.variants("shawshank").size <= SearchCloseTo.MAX_VARIANTS)
        assertTrue("duen" !in SearchCloseTo.variants("duen"))
    }

    @Test
    fun `the nearest indexed word is the spelling, unless the word is already there`() {
        assertEquals("dune", SearchCloseTo.correction("duen", mapOf("den" to 9, "dune" to 3, "the" to 40)))
        assertEquals("breaking", SearchCloseTo.correction("breking", mapOf("breaking" to 2, "bad" to 8)))
        assertNull(SearchCloseTo.correction("bad", mapOf("breaking" to 2, "bad" to 8)))
        assertNull(SearchCloseTo.correction("xqzvbn", mapOf("dune" to 3)))
    }

    @Test
    fun `a leading The the query left out doesn't count against the name`() {
        assertTrue(SearchCloseTo.likeness("mandalorain", "The Mandalorian") > .85)
        assertEquals(listOf("tt10"), SearchCloseTo.pick("mandalorain", listOf(row("tt10", "The Mandalorian", 2019, "series"))).map { it.id })
    }

    @Test
    fun `rows far less alike than the closest one stay out`() {
        val items = listOf(row("tt11", "Breaking Bad", 2008, "series"), row("tt12", "Big Bad Wolf", 2006))
        assertEquals(listOf("tt11"), SearchCloseTo.pick("breking bad", items).map { it.id })
    }

    @Test
    fun `find asks for the slips, fixes the word, and asks again`() = runBlocking {
        val asked = mutableListOf<String>()
        val dune = row("tt1160419", "Dune", 2021)
        val den = row("tt0101", "Den of Thieves", 2018)
        val near = SearchCloseTo.find("duen") { q ->
            synchronized(asked) { asked += q }
            val words = q.split(' ')
            when {
                q == "dune" -> listOf(dune, row("tt15239678", "Dune: Part Two", 2024))
                "dune" in words -> listOf(dune)
                "den" in words -> listOf(den)
                else -> emptyList()
            }
        }
        assertEquals("duen", asked.first())
        assertTrue(asked.drop(1).all { it.split(' ').size <= SearchCloseTo.PER_ASK })
        assertEquals("dune", asked.last())
        assertEquals(listOf("tt1160419", "tt15239678"), near.map { it.id })
    }

    @Test
    fun `find hides the section when nothing is near`() = runBlocking {
        assertTrue(SearchCloseTo.find("xqzvbn") { emptyList() }.isEmpty())
        assertTrue(SearchCloseTo.find("x") { error("not asked") }.isEmpty())
    }
}
