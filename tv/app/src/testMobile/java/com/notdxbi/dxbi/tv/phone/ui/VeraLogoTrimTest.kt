package com.notdxbi.dxbi.tv.phone.ui

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertNull
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.ui.detail.veraInkBounds

class VeraLogoTrimTest {
    private fun canvas(w: Int, h: Int, ink: (Int, Int) -> Int): IntArray =
        IntArray(w * h) { i -> ink(i % w, i / w) }

    @Test
    fun trimsCinemetaStyleCanvas() {
        // An 800 × 310 canvas with the logo in rows 81..228 and columns 3..796, as The Matrix's
        val px = canvas(800, 310) { x, y -> if (x in 3..796 && y in 81..228) 0xFFFFFFFF.toInt() else 0 }
        assertArrayEquals(intArrayOf(3, 81, 797, 229), veraInkBounds(px, 800, 310))
    }

    @Test
    fun ignoresFaintNoise() {
        val px = canvas(100, 100) { x, y ->
            when {
                x in 20..79 && y in 40..59 -> 0xFF000000.toInt()
                else -> 0x05FFFFFF // (alpha 5: noise)
            }
        }
        assertArrayEquals(intArrayOf(20, 40, 80, 60), veraInkBounds(px, 100, 100))
    }

    @Test
    fun leavesTightLogosAlone() {
        // One pixel clear all round on a 200 × 100 logo: not worth a copy
        val px = canvas(200, 100) { x, y -> if (x in 1..198 && y in 1..98) 0xFF808080.toInt() else 0 }
        assertNull(veraInkBounds(px, 200, 100))
    }

    @Test
    fun emptyPictureIsLeftAlone() {
        assertNull(veraInkBounds(IntArray(50 * 20), 50, 20))
    }
}
