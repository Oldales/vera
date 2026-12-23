package com.notdxbi.dxbi.tv.playback

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Everyone in a watch party plays at normal speed, and the viewer's saved speed is as it was after it */
class VeraPlaySpeedTest {
    private var saved: Float? = 1.5f
    private var playing = 0f

    private fun speed(party: Boolean) = VeraPlaySpeed(party, { saved }, { saved = it }, { playing = it })

    @Test
    fun `a title plays at its saved speed, or at normal speed with none`() {
        speed(party = false)
        assertEquals(1.5f, playing, 0f)
        saved = null
        speed(party = false)
        assertEquals(1f, playing, 0f)
    }

    @Test
    fun `a player opened for a party neither uses nor changes the saved speed`() {
        val s = speed(party = true)
        assertEquals(1f, playing, 0f)
        assertFalse(s.pick(2f))
        assertFalse(s.hold(2f))
        assertEquals(1f, playing, 0f)
        assertEquals(1.5f, saved)
    }

    @Test
    fun `a party starting in an open player brings normal speed, and its end the saved one`() {
        val s = speed(party = false)
        s.party(true)
        assertEquals(1f, playing, 0f)
        s.party(false)
        assertEquals(1.5f, playing, 0f)
        assertEquals(1.5f, saved)
    }

    @Test
    fun `news of who is in the party leaves the party's own small nudge alone`() {
        val s = speed(party = true)
        playing = 1.03f
        s.party(true)
        assertEquals(1.03f, playing, 0f)
    }

    @Test
    fun `outside a party a pick plays and is saved, a hold only plays`() {
        val s = speed(party = false)
        assertTrue(s.pick(1.25f))
        assertEquals(1.25f, playing, 0f)
        assertEquals(1.25f, saved)
        assertTrue(s.hold(2f))
        assertEquals(2f, playing, 0f)
        s.release(1.25f)
        assertEquals(1.25f, playing, 0f)
        assertEquals(1.25f, saved)
    }

    @Test
    fun `lifting the finger after a party started stays at normal speed`() {
        val s = speed(party = false)
        s.hold(2f)
        s.party(true)
        s.release(1.5f)
        assertEquals(1f, playing, 0f)
    }
}
