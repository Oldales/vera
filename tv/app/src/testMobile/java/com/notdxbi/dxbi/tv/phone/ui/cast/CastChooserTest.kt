package com.notdxbi.dxbi.tv.phone.ui.cast

import com.notdxbi.dxbi.tv.phone.StreamChoices
import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.phone.ui.cast.CastChooser.Turn
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which quality goes to the TV: the theorems of CastSessionSpec.lean's `Chooser`, and what its rows say */
class CastChooserTest {
    private val yesNo = listOf(false, true)

    private fun stream(res: Int, gb: Double = 0.0, hdr: Boolean = false, dv: Boolean = false, castable: Boolean = true) =
        JSONObject().put("res", res).put("size", gb * 1e9).put("hdr", hdr).put("dv", dv).put("castable", castable)

    private fun choices(vararg items: JSONObject, pick: Int = -1, qualities: List<Int> = emptyList(), settled: Boolean = true) = StreamChoices.from(
        JSONObject().put("settled", settled).put("items", JSONArray(items.toList())).put("castPick", pick).put("castQualities", JSONArray(qualities)),
    )

    private val film = choices(stream(2160, 6.9, hdr = true), stream(1080, 2.1), stream(1080, 9.0), pick = 0, qualities = listOf(0, 1))

    private fun rows(c: StreamChoices?, picked: Int? = null, all: Boolean = c?.allIn == true, late: Boolean = false, tooLong: Boolean = false, own: Boolean = false) =
        CastChooser.qualities(c, picked, all, late, tooLong, own)

    @Test fun `nothing is sent before a tap, however sure Vera is`() {
        for (all in yesNo) for (late in yesNo) for (pick in yesNo) assertEquals(Turn.WAIT, CastChooser.turn(false, all, late, tooLong = late, pick = pick))
    }

    @Test fun `the quality tapped is sent once every addon answered, or the slow ones took too long`() {
        assertEquals(Turn.WAIT, CastChooser.turn(true, all = false, late = false, tooLong = false, pick = true))
        assertEquals(Turn.CAST, CastChooser.turn(true, all = true, late = false, tooLong = false, pick = true))
        assertEquals(Turn.CAST, CastChooser.turn(true, all = false, late = true, tooLong = false, pick = true))
    }

    @Test fun `Vera's own pick needn't wait when nothing can beat it, the other qualities still do`() {
        assertEquals(Turn.CAST, CastChooser.turn(true, all = false, late = false, tooLong = false, pick = true, sure = true))
        val early = StreamChoices.from(
            JSONObject().put("settled", true).put("allIn", false).put("pick", 0).put("castPick", 0).put("castQualities", JSONArray(listOf(0, 1)))
                .put("items", JSONArray(listOf(stream(2160, 6.9), stream(1080, 9.0)))),
        )
        assertFalse(early.allIn)
        assertEquals(0, CastChooser.surePick(early)?.index)
        assertEquals(listOf("6.9 GB", "Looking…", "Looking…"), rows(early).map { it.detail })
        assertTrue(rows(early).all { it.can })
        assertNull("the phone's pick is another one", CastChooser.surePick(early.copy(pick = 1)))
        assertNull(CastChooser.surePick(early.copy(settled = false)))
    }

    @Test fun `with nothing in it the question is back, once every addon answered or it took too long`() {
        assertEquals(Turn.WAIT, CastChooser.turn(true, all = false, late = true, tooLong = false, pick = false))
        assertEquals(Turn.AGAIN, CastChooser.turn(true, all = false, late = true, tooLong = true, pick = false))
        for (late in yesNo) assertEquals(Turn.AGAIN, CastChooser.turn(true, all = true, late = late, tooLong = false, pick = false))
    }

    @Test fun `it ends once, and the next Play asks again`() {
        val ask = CastChooser()
        ask.pick(2160)
        assertNull(ask.picked)
        ask.ask()
        ask.pick(2160)
        ask.pick(1080)
        assertEquals("another one can be tapped meanwhile", 1080, ask.picked)
        ask.again()
        assertTrue(ask.open)
        assertNull(ask.picked)
        ask.pick(720)
        assertTrue(ask.end())
        assertFalse(ask.end())
        ask.pick(1080)
        assertNull(ask.picked)
        val before = ask.number
        ask.ask()
        assertTrue(ask.open)
        assertNull(ask.picked)
        assertEquals(before + 1, ask.number)
    }

    @Test fun `ticked, nothing is looked for, and each Play asks unticked`() {
        val ask = CastChooser()
        ask.choose(true)
        assertFalse("nothing is asked", ask.own)
        ask.ask()
        assertFalse(ask.own)
        ask.pick(2160)
        ask.choose(true)
        assertNull("the stream Vera was looking for is called off", ask.picked)
        assertTrue(ask.open && ask.own)
        ask.pick(1080)
        assertNull(ask.picked)
        ask.choose(false)
        ask.pick(1080)
        assertEquals(1080, ask.picked)
        ask.choose(true)
        ask.end()
        ask.ask()
        assertFalse(ask.own)
    }

    @Test fun `ticked, the rows say how many streams there are to choose from`() {
        assertEquals(listOf("1 stream", "2 streams", "None found"), rows(film, own = true).map { it.detail })
        assertEquals(listOf(true, true, false), rows(film, own = true).map { it.can })
        // (one that Vera wouldn't pick can still be chosen)
        val some = choices(stream(2160, castable = false), stream(1080), stream(720), pick = 2, qualities = listOf(2))
        assertTrue(rows(some, own = true).all { it.can })
        assertEquals("what no TV can play says so", listOf("1 stream · phone only", "1 stream", "1 stream"), rows(some, own = true).map { it.detail })
        for (c in listOf(null, choices(settled = false))) assertTrue(rows(c, own = true).all { it.detail == "Looking…" && it.can })
        assertTrue(rows(null, own = true, tooLong = true).none { it.can })
    }

    @Test fun `the tick never adds a row or takes one away`() {
        for (c in listOf(null, film, choices(), choices(stream(480), stream(1440)), choices(stream(480), stream(360), pick = 1)))
            for (all in yesNo) for (tooLong in yesNo)
                assertEquals(rows(c, all = all, tooLong = tooLong).map { it.res }, rows(c, all = all, tooLong = tooLong, own = true).map { it.res })
    }

    @Test fun `with the usual qualities empty, what there is has a row`() {
        val old = choices(stream(480), stream(576), stream(0))
        assertEquals(listOf("4K", "1080p", "720p", "SD", "Unknown quality"), rows(old).map { it.name })
        assertTrue(rows(old).none { it.can })
        assertEquals(listOf(false, false, false, true, true), rows(old, own = true).map { it.can })
        assertEquals("2 streams", rows(old, own = true)[3].detail)
        assertEquals("not before every answer is in", 3, rows(old, all = false).size)
    }

    @Test fun `a list in one quality starts with Vera's pick there`() {
        assertEquals(0, film.castBest { true }?.index)
        assertEquals(1, film.castBest { it.quality == StreamOption.qualityOf(1080) }?.index)
        assertNull(film.castBest { it.quality == StreamOption.qualityOf(720) })
    }

    @Test fun `each quality plays its own best stream, Vera's pick among them`() {
        assertEquals(0, CastChooser.best(film, 2160)?.index)
        assertEquals(1, CastChooser.best(film, 1080)?.index)
        assertNull(CastChooser.best(film, 720))
        assertNull(CastChooser.best(null, 2160))
    }

    @Test fun `the rows say what plays, and which one Vera would take`() {
        assertEquals(
            listOf("4K" to "HDR · 6.9 GB", "1080p" to "2.1 GB", "720p" to "None found"),
            rows(film).map { it.name to it.detail },
        )
        assertEquals(listOf(true, false, false), rows(film).map { it.best })
        assertEquals(listOf(true, true, false), rows(film).map { it.can })
        assertEquals("Dolby Vision", rows(choices(stream(2160, dv = true, hdr = true), pick = 0)).first().detail)
        assertEquals("Ready to play", rows(choices(stream(2160), pick = 0)).first().detail)
    }

    @Test fun `the rows are the same three while streams come in, and say nothing they'd take back`() {
        val coming = film.copy(settled = false, allIn = false)
        for (c in listOf(null, coming)) {
            assertEquals(listOf("4K", "1080p", "720p"), rows(c).map { it.name })
            assertTrue(rows(c).all { it.detail == "Looking…" && it.can && !it.best })
        }
        assertEquals("Finding the best stream…", rows(null, picked = 1080)[1].detail)
        assertEquals(listOf(false, true, false), rows(null, picked = 1080).map { it.busy })
        assertEquals("HDR · 6.9 GB", rows(coming, late = true)[0].detail)
        assertEquals("Looking…", rows(coming, late = true)[2].detail)
        assertFalse(rows(coming, late = true, tooLong = true)[2].can)
    }

    @Test fun `an empty quality says why`() {
        val some = choices(stream(2160, castable = false), stream(1080), stream(720), pick = 2, qualities = listOf(2))
        assertEquals(listOf("None that play on a TV", "None that Vera would pick", "Ready to play"), rows(some).map { it.detail })
    }

    @Test fun `Vera's pick always has a row`() {
        assertEquals(listOf("4K", "1440p", "1080p", "720p"), rows(choices(stream(1440), pick = 0)).map { it.name })
        assertEquals(listOf("4K", "1080p", "720p", "SD"), rows(choices(stream(480), pick = 0)).map { it.name })
        val unknown = rows(choices(stream(0, 1.4), pick = 0)).last()
        assertEquals("Unknown quality" to "1.4 GB", unknown.name to unknown.detail)
        assertTrue(unknown.best && unknown.can)
    }
}
