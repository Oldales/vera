package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.HomeLayout
import com.notdxbi.dxbi.tv.phone.ListRow
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Row
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.home.VeraHomeWarm
import com.notdxbi.dxbi.tv.phone.ui.home.veraHomeRows
import org.junit.Assert.assertEquals
import org.junit.Test

/** Home's rows in order, and the posters made ready before it opens */
class VeraHomeRowsTest {
    private fun titles(tag: String, n: Int, type: String = "movie") = (1..n).map { Title("$tag$it", type, "$tag$it", poster = "https://example.com/$tag$it.jpg") }
    private fun row(key: String, n: Int, state: Load = Load.Ready) = Row(0, key, key, "movie", "addon", null, state, titles(key, n))
    private val mine = "me" to ListRow("For you", titles("f", 5) + titles("s", 5, "series"))

    @Test fun veraRowsComeFirstUntilMoved() {
        val rows = veraHomeRows("me", mine, null, null, listOf(row("a", 3), row("b", 3)), HomeLayout.NONE)
        assertEquals(listOf("foryou:movie", "foryou:series", "row:a:0", "row:b:0"), rows.map { it.itemKey })
        val moved = veraHomeRows("me", mine, null, null, listOf(row("a", 3), row("b", 3)), HomeLayout(listOf("b", "vera:forYou:series", "vera:forYou:movie"), setOf("a"), emptyMap()))
        assertEquals(listOf("row:b:0", "foryou:series", "foryou:movie"), moved.map { it.itemKey })
    }

    @Test fun anotherViewersRowsNeverShow() {
        assertEquals(listOf("row:a:0"), veraHomeRows("kid", mine, null, null, listOf(row("a", 3)), HomeLayout.NONE).map { it.itemKey })
    }

    @Test fun anEmptyAnswerLeavesAndALoadingRowStays() {
        assertEquals(listOf("row:c:0"), veraHomeRows("me", null, null, null, listOf(row("a", 0), row("c", 0, Load.Loading)), HomeLayout.NONE).map { it.itemKey })
    }

    @Test fun onlyTheFirstPostersOfTheFirstRowsAreMadeReady() {
        val rows = veraHomeRows("me", mine, null, null, listOf(row("a", 9), row("b", 9)), HomeLayout.NONE)
        val got = VeraHomeWarm.pictures(titles("c", 9), rows, 4).map { it.substringAfterLast('/').removeSuffix(".jpg") }
        assertEquals(listOf("c", "f", "s", "a").flatMap { r -> (1..4).map { "$r$it" } }, got)
    }

    @Test fun aSharperPosterOnlyWhereTheCardHasThePixels() {
        assertEquals("w342", veraTmdbPosterSize(310f))
        assertEquals("w342", veraTmdbPosterSize(376f))
        assertEquals("w500", veraTmdbPosterSize(414f))
    }
}
