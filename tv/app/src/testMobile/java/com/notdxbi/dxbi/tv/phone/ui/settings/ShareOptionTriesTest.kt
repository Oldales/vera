package com.notdxbi.dxbi.tv.phone.ui.settings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ShareOptionTriesTest {

    @Test
    fun aFailedChoiceGoesBackAndASavedOneStays() {
        val tries = ShareOptionTries()
        assertEquals(false, tries.end("keep", tries.begin("keep", shown = false), saved = null))
        assertEquals(true, tries.end("keep", tries.begin("keep", shown = false), saved = true))
    }

    @Test
    fun twoQuickChoicesThatBothFailGoBackToWhatTheServiceHas() {
        val tries = ShareOptionTries()
        val on = tries.begin("keep", shown = false)
        val off = tries.begin("keep", shown = true) // (the switch says on, the service never heard it)
        assertNull("the newer choice decides", tries.end("keep", on, saved = null))
        assertEquals(false, tries.end("keep", off, saved = null))
    }

    @Test
    fun aSavedChoiceIsWhatALaterFailedOneGoesBackTo() {
        val tries = ShareOptionTries()
        val on = tries.begin("keep", shown = false)
        val off = tries.begin("keep", shown = true)
        assertNull(tries.end("keep", on, saved = true))
        assertEquals(true, tries.end("keep", off, saved = null))
    }

    @Test
    fun eachOptionIsItsOwn() {
        val tries = ShareOptionTries()
        val keep = tries.begin("keep", shown = false)
        val home = tries.begin("home", shown = true)
        assertEquals(true, tries.end("home", home, saved = null))
        assertEquals(true, tries.end("keep", keep, saved = true))
    }
}
