package com.notdxbi.dxbi.tv.tvui

import org.junit.Assert.assertEquals
import org.junit.Test

/** Text takes the height the design gives its lines. */
class TvLookTest {

    @Test
    fun `a heading is as high as its line, not as the font`() {
        // (what a 68 px and a 60 px heading came out as, on a 1920 x 1080 screen)
        assertEquals(75, tvLinesHeight(81, 74.8f))
        assertEquals(66, tvLinesHeight(72, 66f))
    }

    @Test
    fun `each further line counts whole`() {
        assertEquals(150, tvLinesHeight(156, 74.8f))
        assertEquals(224, tvLinesHeight(231, 74.8f))
    }

    @Test
    fun `text that already fits its lines stays as it is`() {
        assertEquals(37, tvLinesHeight(37, 36.4f))
        assertEquals(82, tvLinesHeight(82, 40.5f))
        assertEquals(34, tvLinesHeight(34, 35f))
    }
}
