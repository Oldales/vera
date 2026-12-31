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
    @Test
    fun `whatever the artwork's colours are, every slide can be read and none is loud`() {
        for (ground in 0 until 360 step 5) for (accent in 0 until 360 step 15) for (light in listOf(true, false)) {
            val ink = StoryLook(StoryHues(ground.toFloat(), accent.toFloat()), light).ink
            val where = "$ground and $accent, light $light"
            assertTrue("$where: the words", storyContrast(ink.text, ink.ground) >= 9)
            assertTrue("$where: the headline's colour", storyContrast(ink.key, ink.ground) >= 4)
            assertTrue("$where: the ground is calm", Oklch.of(ink.ground).c < .055f)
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
    fun `a picture gives its strongest colour and the one there is most of beside it`() {
        val skin = 0xFFC9A28C.toInt()
        val teal = 0xFF123A44.toInt()
        val red = 0xFFD42D10.toInt()
        val hues = pictureHues(IntArray(1000) { if (it % 10 < 2) skin else if (it % 10 < 9) teal else red })!!
        assertTrue("the cool one is the ground: $hues", far(hues.ground, Oklch.of(teal).h) < 12 && far(hues.accent, Oklch.of(red).h) < 20)
        assertNull("black and white", pictureHues(IntArray(1000) { val v = it % 256; 0xFF000000.toInt() or (v shl 16) or (v shl 8) or v }))
        assertNull("nothing there", pictureHues(IntArray(0)))
        assertNull("all clear", pictureHues(IntArray(100)))
        pictureHues(IntArray(500) { red })!!.let { assertEquals("one colour is both", it.ground, it.accent, 0f) }
    }

    private val a = StatsTitle("a", "series", "A")
    private val b = StatsTitle("b", "movie", "B")
    private val c = StatsTitle("c", "movie", "C")

    private fun looks(slides: List<StorySlide>, vararg of: Pair<StatsTitle, StoryHues>) = storyLooks(slides) { of.toMap()[it] }

    @Test
    fun `light and dark take turns`() {
        val slides = listOf(StorySlide.Top(a, 5, 100), StorySlide.Oldest(b, 1990), StorySlide.Changed(c, true), StorySlide.Actor("A", 2, 10, listOf(a, b)))
        for (x in 0 until 360 step 30) for (y in 0 until 360 step 30) {
            val all = looks(slides, a to StoryHues(x.toFloat(), y.toFloat()), b to StoryHues(220f, 60f), c to StoryHues(y.toFloat(), y.toFloat()))
            assertEquals("$x and $y", listOf(true, false, true, false), slides.map { all[it]!!.light })
        }
    }

    @Test
    fun `slides beside each other differ, and a dark one isn't brown`() {
        val top = StorySlide.Top(a, 5, 100)
        val oldest = StorySlide.Oldest(b, 1990)
        val two = looks(listOf(top, oldest), a to StoryHues(220f, 60f), b to StoryHues(200f, 40f))
        assertEquals("the cool one, though the one before could be it too", 200f, two[oldest]!!.hues.ground)
        assertEquals("a light slide before the light blue genres takes the warm one", 60f, looks(listOf(oldest, top, StorySlide.Genres(emptyList())), a to StoryHues(240f, 60f), b to StoryHues(200f, 200f))[top]!!.hues.ground)
        val people = StorySlide.Director("D", 3, listOf(a, b))
        assertEquals("another of their films", 300f, looks(listOf(oldest, people), a to StoryHues(300f, 300f), b to StoryHues(200f, 200f))[people]!!.hues.ground)
        assertTrue("no artwork: the slide's own", looks(listOf(top, oldest)).isEmpty())
    }

    private fun far(x: Float, y: Float) = abs(x - y).let { min(it, 360 - it) }
}
