package com.notdxbi.dxbi.tv.phone.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** StatsHeldSpec.lean, on the phone's own code */
class VeraStatsHeldTest {
    private fun delete(vararg lines: String) = StatsEdit.Delete(lines.toSet())
    private val hide = StatsEdit.Hide(StatsTitle("tt1", "movie", "A"))

    @Test
    fun `gone from the page at once, sent when its message goes`() {
        val (held, now) = StatsHeld().add(delete("a", "b"))
        assertEquals(setOf("a", "b"), held.lines)
        assertTrue(now.isEmpty())
        val n = held.all.last().n
        val (sending, send) = held.push(n)
        assertEquals(listOf(delete("a", "b")), send.map { it.edit })
        assertEquals("still gone while it's asked", setOf("a", "b"), sending.lines)
        assertTrue("and sent once", sending.push(n).send.isEmpty() && sending.push().send.isEmpty())
    }

    @Test
    fun `Undo brings it back, and it's never sent`() {
        val held = StatsHeld().add(delete("a")).held
        val back = held.undo(held.all.last().n)
        assertTrue(back.all.isEmpty() && back.push().send.isEmpty())
        val sending = held.push().held
        assertEquals("too late once it's sent", sending, sending.undo(sending.all.last().n))
    }

    @Test
    fun `the next one sends the one before`() {
        val first = StatsHeld().add(delete("a")).held
        val (held, send) = first.add(hide)
        assertEquals(listOf(delete("a")), send.map { it.edit })
        assertEquals(setOf("a") to setOf("tt1"), held.lines to held.titles)
        assertEquals("only the new one is left to send", listOf(hide), held.push().send.map { it.edit })
        assertEquals("numbers aren't used again", listOf(1, 2), held.all.map { it.n })
        val undone = held.undo(2)
        assertEquals(setOf("a") to emptySet<String>(), undone.lines to undone.titles)
        assertEquals(3, undone.add(hide).held.all.last().n)
    }

    @Test
    fun `refused comes back, saved stays gone until newer rows are there`() {
        val held = StatsHeld().add(delete("a")).held.push().held
        assertTrue(held.answered(1, ok = false).all.isEmpty())
        val early = held.saved()
        val saved = held.answered(1, ok = true)
        assertEquals("rows asked for before it was saved can still have it", setOf("a"), saved.rows(early).lines)
        assertTrue(saved.rows(saved.saved()).all.isEmpty())
        assertEquals("a second answer changes nothing", saved, saved.answered(1, ok = false))
    }
}
