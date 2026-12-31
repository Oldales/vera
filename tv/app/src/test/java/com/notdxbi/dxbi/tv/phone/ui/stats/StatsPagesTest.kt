package com.notdxbi.dxbi.tv.phone.ui.stats

import com.notdxbi.dxbi.tv.phone.ui.StatsFlags
import com.notdxbi.dxbi.tv.phone.ui.StatsHistory
import com.notdxbi.dxbi.tv.phone.ui.StatsRow
import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** History page by page, while the page is looked at anew and answers stay away */
class StatsPagesTest {
    private val asked = ArrayList<String>()
    private var fails = 0
    private var slow: CompletableDeferred<Unit>? = null

    private fun answer(name: String, next: String) = StatsHistory(
        flags = StatsFlags(false, false, false),
        rows = listOf(StatsRow(StatsTitle(name, "movie", name, null), if (name == "c") "2026-10-05" else "2026-12-01", 0, null, null, emptyList())),
        days = emptyMap(), next = next, watches = 0, since = "", imported = emptyList(), hidden = emptyList(),
    )

    /** (everything runs at once, up to where it waits for an answer) */
    private val now = CoroutineScope(Dispatchers.Unconfined)
    private fun pages() = StatsPages(now, ::ask, pause = {})

    private suspend fun ask(from: String): StatsHistory? {
        asked += from
        slow?.await()
        if (from.isNotEmpty() && fails-- > 0) return null
        return when (from) { "" -> answer("a", "b"); "b" -> answer("b", "c"); else -> answer("c", "") }
    }

    private fun StatsPages.names() = all?.rows?.map { it.title.id }.orEmpty()

    @Test
    fun `the end reached while it is looked at anew still brings the next rows`() = runBlocking<Unit> {
        val pages = pages()
        assertTrue(pages.again())
        slow = CompletableDeferred()
        now.launch { pages.again() }
        pages.more() // (the list says it once)
        assertEquals(listOf("a"), pages.names())
        slow!!.complete(Unit)
        assertEquals(listOf("a", "b"), pages.names())
    }

    @Test
    fun `an older page without an answer is asked again`() = runBlocking<Unit> {
        val pages = pages()
        pages.again()
        fails = 2
        pages.more()
        assertEquals(listOf("a", "b"), pages.names())
        assertEquals(listOf("", "b", "b", "b"), asked)
    }

    @Test
    fun `it gives up in the end and the next time asks again`() = runBlocking<Unit> {
        val pages = pages()
        pages.again()
        fails = 4
        pages.more()
        assertEquals(listOf("a"), pages.names())
        pages.more()
        assertEquals(listOf("a", "b"), pages.names())
    }

    @Test
    fun `a look that stops halfway keeps the rows there were`() = runBlocking<Unit> {
        val pages = pages()
        pages.again()
        pages.more()
        fails = 1
        assertFalse(pages.again())
        assertEquals(listOf("a", "b"), pages.names())
        assertTrue(pages.again())
        assertEquals(listOf("a", "b"), pages.names())
    }

    @Test
    fun `one question at a time and none past the end`() = runBlocking<Unit> {
        val pages = pages()
        pages.again()
        repeat(3) { pages.more() }
        pages.more()
        pages.more()
        assertEquals(listOf("a", "b", "c"), pages.names())
        assertEquals(listOf("", "b", "c"), asked)
    }

    @Test
    fun `as far back as a day or a month asks for`() = runBlocking<Unit> {
        val pages = pages()
        pages.again()
        pages.reach("2026-12-05")
        assertEquals(listOf("a"), pages.names())
        pages.reach("2026-11")
        assertEquals(listOf("a", "b", "c"), pages.names())
        pages.reach("2020-01")
        assertEquals(listOf("", "b", "c"), asked)
    }
}
