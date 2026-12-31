package com.notdxbi.dxbi.tv.phone.ui.story

import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import com.notdxbi.dxbi.tv.phone.ui.StorySlide
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.min

class StoryColoursTest {
    private val grounds = listOf(
        StoryInk(0xFFF3E7D3.toInt(), 0xFF1A1510.toInt(), 0xFFB8370F.toInt(), 0xFFE2571E.toInt()),
        StoryInk(0xFFFF8FB8.toInt(), 0xFF2A0716.toInt(), 0xFFC4003F.toInt(), 0xFFC4003F.toInt()),
        StoryInk(0xFF1B4DFF.toInt(), 0xFFFFF4E2.toInt(), 0xFFFFD84A.toInt(), 0xFFFFD84A.toInt()),
        StoryInk(0xFF17324F.toInt(), 0xFFFFF4E2.toInt(), 0xFFFFB52E.toInt(), 0xFFE9543A.toInt()),
        StoryInk(0xFFFFB52E.toInt(), 0xFF1D1505.toInt(), 0xFFA3260A.toInt(), 0xFFE9543A.toInt()),
        StoryInk(0xFFC9E265.toInt(), 0xFF17200A.toInt(), 0xFFB3123F.toInt(), 0xFFE8892B.toInt()),
        StoryInk(0xFF08605E.toInt(), 0xFFFFF4E2.toInt(), 0xFFFFC530.toInt(), 0xFFFFC530.toInt()),
        StoryInk(0xFF4A1D8C.toInt(), 0xFFF7EEFF.toInt(), 0xFFFFB3E6.toInt(), 0xFFFFB3E6.toInt()),
    )

    @Test
    fun `whatever the artwork's colours are, every slide can be read`() {
        for (own in grounds) for (main in 0 until 360 step 10) for (second in 0 until 360 step 30) for (light in listOf(true, false)) {
            val ink = own.hued(StoryHues(main.toFloat(), second.toFloat()), light)
            val where = "${Integer.toHexString(own.ground)} in $main and $second, light $light"
            assertTrue("$where: the words", storyContrast(ink.text, ink.ground) >= 4.5)
            assertTrue("$where: the headline's colour", storyContrast(ink.key, ink.ground) >= 3.0)
        }
    }

    @Test
    fun `a colour survives the way there and back`() {
        for (color in listOf(0xFF000000, 0xFFFFFFFF, 0xFF808080, 0xFFD42D10, 0xFF1B4DFF, 0xFFC9E265, 0xFF123456).map { it.toInt() }) {
            val back = Oklch.of(color).color()
            for (shift in listOf(0, 8, 16)) assertEquals(Integer.toHexString(color), (color shr shift and 255).toFloat(), (back shr shift and 255).toFloat(), 1f)
        }
    }

    @Test
    fun `a picture's hues are its strongest colours, not the ones there is most of`() {
        val skin = 0xFFC9A28C.toInt()
        val blue = 0xFF1B4DFF.toInt()
        val red = 0xFFD42D10.toInt()
        val hues = pictureHues(IntArray(1000) { if (it % 10 < 7) skin else if (it % 10 < 9) blue else red })!!
        assertTrue("$hues", far(hues.main, Oklch.of(blue).h) < 12 && far(hues.second, Oklch.of(red).h) < 12)
        assertNull("black and white", pictureHues(IntArray(1000) { val v = it % 256; 0xFF000000.toInt() or (v shl 16) or (v shl 8) or v }))
        assertNull("nothing there", pictureHues(IntArray(0)))
        assertNull("all clear", pictureHues(IntArray(100)))
        pictureHues(IntArray(500) { blue })!!.let { assertEquals("one colour is both", it.main, it.second, 0f) }
    }

    private val a = StatsTitle("a", "series", "A")
    private val b = StatsTitle("b", "movie", "B")

    @Test
    fun `two slides in a row never look the same`() {
        fun looks(slides: List<StorySlide>, vararg of: Pair<StatsTitle, StoryHues>) = storyLooks(slides) { of.toMap()[it] }
        val top = StorySlide.Top(a, 5, 100)
        val oldest = StorySlide.Oldest(b, 1990)
        val changed = StorySlide.Changed(b, true)
        val both = looks(listOf(top, oldest), a to StoryHues(20f, 200f), b to StoryHues(25f, 140f))
        assertEquals("the artwork's other colour", StoryHues(140f, 25f), both[oldest]!!.hues)
        val one = looks(listOf(oldest, changed), b to StoryHues(20f, 20f))
        assertTrue("only one colour: light beside dark", !one[oldest]!!.light && one[changed]!!.light)
        val blue = looks(listOf(top, StorySlide.Genres(emptyList())), a to StoryHues(240f, 240f))
        assertTrue("the light blue genres come next", !blue[top]!!.light)
        assertTrue("a yellow is never dark", looks(listOf(oldest), b to StoryHues(95f, 95f))[oldest]!!.light)
        val people = StorySlide.Director("D", 3, listOf(a, b))
        assertEquals("another of their films", 200f, looks(listOf(oldest, people), a to StoryHues(200f, 90f), b to StoryHues(20f, 20f))[people]!!.hues.main)
        assertTrue("no artwork: the slide's own", looks(listOf(top, oldest)).isEmpty())
    }

    private fun far(x: Float, y: Float) = abs(x - y).let { min(it, 360 - it) }
}
