package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.VeraDrawings
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** `step` in vera/proofs/SubtitleStageSpec.lean */
class VeraDrawingsTest {
    private val drawings = VeraDrawings<String>(4)

    @Test
    fun aDrawingShowsWithItsFrame() {
        drawings.put("a", 40)
        drawings.put("b", 80)
        assertNull(drawings.at(39))
        assertEquals("a", drawings.at(40))
        assertTrue(drawings.more)
        assertEquals("a", drawings.at(79))
        assertEquals("b", drawings.at(200))
        assertFalse(drawings.more)
        assertEquals("b", drawings.at(300))
        drawings.put(null, 400)
        assertEquals("b", drawings.at(399))
        assertNull(drawings.at(400))
    }

    @Test
    fun aFrameDrawnAnewTakesTheOldOnesPlace() {
        drawings.put("a", 40)
        drawings.put("early", 80)
        drawings.put("late", 120)
        drawings.put("again", 80)
        assertEquals("a", drawings.at(50))
        assertEquals("again", drawings.at(500))
    }

    @Test
    fun oneIsUsedAgainOnlyWhenTheScreenIsDoneWithIt() {
        drawings.put("a", 1)
        drawings.at(1)
        drawings.put("b", 2)
        drawings.at(2)
        // (the screen may still be reading a)
        assertNull(drawings.spare())
        drawings.put("c", 3)
        drawings.put("d", 4)
        assertFalse(drawings.room(0))
        // c is never on screen
        assertEquals("d", drawings.at(4))
        assertTrue(drawings.room(0))
        assertEquals(setOf("a", "c"), setOf(drawings.spare(), drawings.spare()))
        assertNull(drawings.spare())
    }

    @Test
    fun withNobodyLookingThereIsStillRoom() {
        for (at in 1L..50L) {
            assertTrue(drawings.room(at))
            drawings.put(drawings.spare() ?: "$at", at)
        }
        drawings.put("last", 60)
        assertEquals("last", drawings.at(60))
    }

    @Test
    fun atTheEndAllOfThemComeBack() {
        drawings.put("a", 1)
        drawings.at(1)
        drawings.put("b", 2)
        drawings.at(2)
        drawings.put("c", 3)
        assertEquals(setOf("a", "b", "c"), drawings.end().toSet())
        assertNull(drawings.at(9))
        // (one that was still being made)
        assertFalse(drawings.put("d", 4))
        assertNull(drawings.at(9))
        assertNull(drawings.spare())
    }

    @Test
    fun nothingToSeeTakesNoRoom() {
        for (at in 1L..20L) drawings.put(null, at)
        assertTrue(drawings.room(0))
        assertNull(drawings.at(20))
        assertTrue(drawings.room(0))
    }
}
