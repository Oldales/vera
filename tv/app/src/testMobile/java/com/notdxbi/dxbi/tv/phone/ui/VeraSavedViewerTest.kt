package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.shared.veraSavedViewer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class VeraSavedViewerTest {
    @Test fun noProfileYetAtFirstLaunch() {
        assertNull(veraSavedViewer(null, null))
    }

    @Test fun theProfileOnIsTheKey() {
        assertEquals("a", veraSavedViewer(null, "a"))
        assertEquals("a", veraSavedViewer("a", "a"))
    }

    @Test fun rebuiltWithNoProfileYetKeepsTheSavedOne() {
        // (a font-size change: the Activity comes back before the profile does; its state must not reset)
        assertEquals("a", veraSavedViewer("a", null))
    }

    @Test fun anotherProfileStartsOver() {
        assertEquals("b", veraSavedViewer("a", "b"))
    }

    @Test fun keyStaysPutThroughTheRebuild() {
        // saved "a" -> rebuilt (none yet) -> "a" arrives: the key never changes, so nothing resets
        var saved: String? = "a"
        val keys = listOf(null, "a").map { now -> veraSavedViewer(saved, now).also { saved = it } }
        assertEquals(listOf("a", "a"), keys)
    }
}
