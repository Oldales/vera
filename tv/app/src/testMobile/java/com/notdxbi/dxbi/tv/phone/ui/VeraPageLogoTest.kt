package com.notdxbi.dxbi.tv.phone.ui

import android.content.ContextWrapper
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoChoice
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoLook
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraPageLogo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The logo a title's page holds, from the picture loading to its falling back */
class VeraPageLogoTest {
    private val own = "https://x/dark.png"
    private val white = "https://x/white.png"
    private val context = ContextWrapper(null)

    private fun page(choice: VeraLogoChoice?, logo: String? = own) =
        VeraPageLogo(Title(id = "tt1", type = "movie", name = "A"), logo, choice)

    @Test
    fun aReadableLogoShowsOnceLoaded() {
        val p = page(null)
        assertFalse(p.ready)
        p.onLoaded(own, null)
        assertTrue(p.ready)
        assertEquals(own, p.url)
        assertFalse(p.painted)
    }

    @Test
    fun aHeroBuiltAgainFindsTheLogoReady() {
        val p = page(VeraLogoChoice(VeraLogoLook.Painted, white))
        p.onLoaded(white, null)
        assertTrue(p.ready)
        // (the new hero loads it again)
        p.onLoaded(white, null)
        assertTrue(p.ready)
        assertEquals(white, p.url)
    }

    @Test
    fun aWhiteLogoThatDoesNotLoadIsPaintedInstead() {
        val p = page(VeraLogoChoice(VeraLogoLook.Painted, white))
        assertTrue(p.onFailed(context, java.io.IOException("offline")))
        assertEquals(own, p.url)
        assertTrue(p.painted)
        assertFalse(p.ready)
        p.onLoaded(own, null)
        assertTrue(p.ready)
        // (and the page is told when that one fails too)
        assertFalse(p.onFailed(context, java.io.IOException("offline")))
    }

    @Test
    fun aLogoWithASecondColourKeepsItsColours() {
        val p = page(VeraLogoChoice(VeraLogoLook.AsIs))
        p.onLoaded(own, null)
        assertTrue(p.ready)
        assertEquals(own, p.url)
        assertFalse(p.painted)
    }

    @Test
    fun withNothingToShowTheTitleStaysInWords() {
        val p = page(VeraLogoChoice(VeraLogoLook.Written, white))
        assertTrue(p.onFailed(context, java.io.IOException("offline")))
        assertNull(p.url)
        assertFalse(p.ready)
        assertFalse(page(null, null).ready)
    }
}
