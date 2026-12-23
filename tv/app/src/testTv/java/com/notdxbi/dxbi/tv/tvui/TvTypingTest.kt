package com.notdxbi.dxbi.tv.tvui

import com.notdxbi.dxbi.tv.tvui.screens.TvKeys
import com.notdxbi.dxbi.tv.tvui.screens.TvTyping
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TvTypingTest {
    @Test
    fun `every sign a password can have is on a key`() {
        // (space and capitals have keys of their own)
        val keys = TvKeys.entries.joinToString("") { it.signs } + ('A'..'Z').joinToString("") + " "
        assertEquals(emptyList<Char>(), (' '..'~').filter { it !in keys })
    }

    @Test
    fun `letters go to the line that is being typed`() {
        val typing = TvTyping()
        typing.type("a@b.co")
        typing.onPassword = true
        typing.type("X 1")
        typing.delete()
        assertEquals("a@b.co", typing.email)
        assertEquals("X ", typing.password)
    }

    @Test
    fun `an email never gets a space`() {
        val typing = TvTyping()
        typing.type("a ")
        typing.type("b")
        assertEquals("ab", typing.email)
    }

    @Test
    fun `clearing empties one line only`() {
        val typing = TvTyping()
        typing.type("a")
        typing.onPassword = true
        typing.type("b")
        typing.clear()
        typing.delete()
        assertEquals("a", typing.email)
        assertEquals("", typing.password)
    }

    @Test
    fun `shift is capitals on letters and the other signs on signs`() {
        val typing = TvTyping()
        typing.shift()
        assertTrue(typing.capitals)
        typing.shift()
        assertFalse(typing.capitals)
        typing.turn()
        assertEquals(TvKeys.SIGNS, typing.keys)
        typing.shift()
        assertEquals(TvKeys.MORE, typing.keys)
        typing.shift()
        assertEquals(TvKeys.SIGNS, typing.keys)
        typing.turn()
        assertEquals(TvKeys.LETTERS, typing.keys)
    }
}
