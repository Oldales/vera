package com.notdxbi.dxbi.tv.phone.ui.cast

import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.phone.ui.cast.CastChooser.Step
import com.notdxbi.dxbi.tv.phone.ui.cast.CastChooser.Turn
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Who picks the stream for the TV: the theorems of CastSessionSpec.lean's `Chooser` */
class CastChooserTest {
    private val yesNo = listOf(false, true)

    @Test fun `nothing is sent before a tap, however sure Vera is`() {
        for (step in listOf(Step.OFF, Step.ASKING)) for (all in yesNo) for (late in yesNo) for (pick in yesNo) {
            assertEquals(Turn.WAIT, CastChooser.turn(step, all, late, tooLong = late, pick = pick))
        }
    }

    @Test fun `Vera sends its pick once every addon answered, or the slow ones took too long`() {
        assertEquals(Turn.WAIT, CastChooser.turn(Step.VERA, all = false, late = false, tooLong = false, pick = true))
        assertEquals(Turn.CAST, CastChooser.turn(Step.VERA, all = true, late = false, tooLong = false, pick = true))
        assertEquals(Turn.CAST, CastChooser.turn(Step.VERA, all = false, late = true, tooLong = false, pick = true))
    }

    @Test fun `with nothing for the TV the list opens, once every addon answered or it took too long`() {
        assertEquals(Turn.WAIT, CastChooser.turn(Step.VERA, all = false, late = true, tooLong = false, pick = false))
        assertEquals(Turn.LIST, CastChooser.turn(Step.VERA, all = false, late = true, tooLong = true, pick = false))
        for (late in yesNo) assertEquals(Turn.LIST, CastChooser.turn(Step.VERA, all = true, late = late, tooLong = false, pick = false))
    }

    @Test fun `it ends once, and the next Play asks again`() {
        val ask = CastChooser()
        ask.letVera()
        assertFalse(ask.open)
        ask.ask()
        ask.letVera()
        assertEquals(Step.VERA, ask.step)
        assertTrue(ask.end())
        assertFalse(ask.end())
        ask.letVera()
        assertEquals(Step.OFF, ask.step)
        val before = ask.number
        ask.ask()
        assertEquals(Step.ASKING, ask.step)
        assertEquals(before + 1, ask.number)
    }

    @Test fun `it says what Vera would play once that's sure`() {
        val pick = StreamOption.from(0, JSONObject().put("label", "4K HDR").put("size", 8.4e9))
        assertEquals("4K HDR · 8.4 GB", CastChooser.words(Step.ASKING, true, pick))
        assertEquals("The best stream for your TV", CastChooser.words(Step.ASKING, false, null))
        assertEquals("Finding the best stream…", CastChooser.words(Step.VERA, false, null))
        assertEquals("None of these streams play on a TV", CastChooser.words(Step.ASKING, true, null))
    }
}
