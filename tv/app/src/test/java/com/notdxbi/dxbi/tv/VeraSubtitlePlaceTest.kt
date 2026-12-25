package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.VeraSubtitlePlace.Sign
import com.notdxbi.dxbi.tv.playback.VeraSubtitlePlace.clear
import com.notdxbi.dxbi.tv.playback.VeraSubtitlePlace.place
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** `vera/proofs/SubtitleSignSpec.lean`: its examples, and its rules on many pictures */
class VeraSubtitlePlaceTest {
    private fun new(vararg signs: Sign) = place(null, 54, 150, 10, 1080, signs.toList())

    @Test
    fun theProofsExamples() {
        assertEquals(130, new(Sign(60, 120)))
        assertEquals(54, new(Sign(400, 460)))
        assertEquals(270, new(Sign(60, 120), Sign(200, 260)))
        assertEquals(270, new(Sign(200, 260), Sign(60, 120)))
        assertEquals(130, place(130, 54, 150, 10, 1080, emptyList()))
        assertEquals(270, place(130, 54, 150, 10, 1080, listOf(Sign(200, 260))))
        assertEquals(54, new(Sign(0, 1080)))
        assertEquals(54, new())
    }

    @Test
    fun itsRulesHoldOnManyPictures() {
        val random = java.util.Random(303)
        repeat(20_000) {
            val signs = List(random.nextInt(6)) { random.nextInt(60).let { lo -> Sign(lo, lo + random.nextInt(14)) } }
            val base = random.nextInt(5)
            val height = 1 + random.nextInt(12)
            val gap = random.nextInt(3)
            val prev = if (random.nextBoolean()) random.nextInt(60) else null
            val y = place(prev, base, height, gap, 60, signs)
            val free = (base..60 - height).filter { clear(height, gap, it, signs) }
            val expected = if (prev != null && prev in free) prev else free.firstOrNull() ?: base
            assertEquals("$signs base=$base height=$height gap=$gap prev=$prev", expected, y)
            assertTrue(y >= base && y + height <= 60)
        }
    }
}
