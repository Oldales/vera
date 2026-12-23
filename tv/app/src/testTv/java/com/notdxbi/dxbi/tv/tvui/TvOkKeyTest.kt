package com.notdxbi.dxbi.tv.tvui

import com.notdxbi.dxbi.tv.tvui.focus.TvOkKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** OK: a press on release, a hold after 480 ms, never both (vera/proofs/TvNavSpec.lean, one_push_one_act). */
class TvOkKeyTest {

    @Test
    fun `let go is a press`() {
        val (after, act) = TvOkKey().push("a").up()
        assertEquals(TvOkKey.Act.Press("a"), act)
        assertNull(after.up().second)
    }

    @Test
    fun `kept down is one hold and no press`() {
        val (held, act) = TvOkKey().push("a").time(holds = true)
        assertEquals(TvOkKey.Act.Hold("a"), act)
        assertNull(held.time(holds = true).second)
        assertNull(held.up().second)
    }

    @Test
    fun `kept down on a control without a hold is a press when let go`() {
        val (held, act) = TvOkKey().push("a").time(holds = false)
        assertNull(act)
        assertEquals(TvOkKey.Act.Press("a"), held.up().second)
    }

    @Test
    fun `letting go of something not pushed here does nothing`() {
        assertNull(TvOkKey().up().second)
        assertNull(TvOkKey().time(holds = true).second)
    }
}
