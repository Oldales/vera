package com.notdxbi.dxbi.tv.tvui

import org.junit.Assert.assertEquals
import org.junit.Test

/** Whose pages these are (vera/proofs/TvNavSpec.lean, `hear` and `pick`). Each entry: did what they did go too? */
class TvWhoseTest {
    private val begun = mutableListOf<Boolean>()
    private val whose = TvWhose { begun += it }

    @Test
    fun `the first word of who is watching moves nothing`() {
        whose.seen("main")
        whose.seen("main")
        assertEquals(emptyList<Boolean>(), begun)
    }

    @Test
    fun `a pick begins anew once, whoever is first with the news`() {
        whose.seen("main")
        val early = whose.now()
        whose.seen("kid")
        whose.picked("kid", early)
        assertEquals(listOf(true), begun)

        val late = whose.now()
        whose.picked("main", late)
        whose.seen("main")
        assertEquals(listOf(true, true), begun)
    }

    @Test
    fun `a pick before anybody was known begins anew too`() {
        val at = whose.now()
        whose.seen("kid")
        whose.picked("kid", at)
        assertEquals(listOf(true), begun)
    }

    @Test
    fun `picking yourself keeps what you did`() {
        whose.seen("main")
        whose.picked("main", whose.now())
        assertEquals(listOf(false), begun)
    }

    @Test
    fun `another account clears, also with the same viewer id`() {
        whose.seen("main")
        val at = whose.now()
        whose.left(null)
        whose.seen("main")
        whose.picked("main", at)
        assertEquals(listOf(true), begun)
    }
}
