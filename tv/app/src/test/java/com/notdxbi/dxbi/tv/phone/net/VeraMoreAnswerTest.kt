package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.search.searchGridName
import com.notdxbi.dxbi.tv.phone.ui.search.searchGridTabs
import com.notdxbi.dxbi.tv.phone.ui.search.typedHero
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Rules that were inside Android's screens and are now shared with the iPhone */
class VeraMoreAnswerTest {
    private fun title(id: String, vararg genres: String) = VeraMoreLikeEngine.MoreLikeCandidate(id, "movie", id, null, "", genres.toList())
    private fun ids(list: List<VeraMoreLikeEngine.MoreLikeCandidate>) = list.map { it.id }

    @Test
    fun `four of a genre at most come first then the rest then the watched ones`() {
        val list = listOf(title("w", "28")) + (1..6).map { title("a$it", "28") } + title("b1", "35") + title("both", "28", "35") + title("none")
        assertEquals(
            listOf("a1", "a2", "a3", "a4", "b1", "none", "a5", "a6", "both", "w"),
            ids(VeraMoreAnswer.inOrder(list) { it == "w" }),
        )
    }

    @Test
    fun `twenty at most`() {
        val list = (1..30).map { title("t$it") }
        assertEquals((2..21).map { "t$it" }, ids(VeraMoreAnswer.inOrder(list) { it == "t1" }))
    }

    @Test
    fun `until the best match is known the top result is the exact one that is still in`() {
        fun t(id: String, type: String = "movie") = Title(id = id, type = type, name = id, poster = null)
        val exact = listOf(t("one"), t("two", "series"), t("two"))
        assertEquals("movie", typedHero(listOf(t("three"), t("two")), exact, false, "two", emptyMap())?.type)
        assertNull(typedHero(listOf(t("three")), exact, false, "two", emptyMap()))
    }

    @Test
    fun `a grid goes by its person its catalog or its only genre`() {
        val config = JSONObject("""{"catalogs":[{"key":"k","name":"Popular"}],"genres":[{"id":"28","name":"Action"},{"id":"35","name":"Comedy"}]}""")
        fun name(f: String) = searchGridName(JSONObject(f), config)
        assertEquals("Ann", name("""{"type":"movie","person":{"name":"Ann"},"catalog":"k"}"""))
        assertEquals("Popular", name("""{"type":"movie","catalog":"k","genres":{"28":1}}"""))
        assertEquals("Action", name("""{"type":"movie","catalog":null,"genres":{"28":1,"35":-1}}"""))
        assertNull(name("""{"type":"movie","genres":{"28":1,"35":1}}"""))
    }

    @Test
    fun `a grid has the tabs of what can be in it`() {
        fun tabs(f: String?, row: List<String>? = null) = searchGridTabs(f?.let(::JSONObject), row).map { it.first }
        assertEquals(listOf("all", "movie", "series"), tabs(null))
        assertEquals(emptyList<String>(), tabs("""{"base":{"network":1}}"""))
        assertEquals(3, tabs("""{"base":{"network":1,"company":2}}""").size)
        assertEquals(emptyList<String>(), tabs(null, listOf("movie")))
        assertEquals(listOf("all", "movie"), tabs(null, listOf("movie", "all")))
    }
}
