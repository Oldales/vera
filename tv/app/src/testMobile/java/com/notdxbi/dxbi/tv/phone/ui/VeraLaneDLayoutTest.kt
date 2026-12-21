package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.Details
import com.notdxbi.dxbi.tv.phone.Load
import com.notdxbi.dxbi.tv.phone.Video
import com.notdxbi.dxbi.tv.phone.ui.detail.veraSeriesCastWaits
import com.notdxbi.dxbi.tv.phone.ui.search.searchHeaderLineExtra
import com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchEntry
import com.notdxbi.dxbi.tv.phone.ui.search.searchHeaderOpenExtra
import com.notdxbi.dxbi.tv.phone.ui.settings.veraStartupLoaderShown
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Wave 2 Lane D: large text, launch handoff, Search tabs and the series page's first load. */
class VeraLaneDLayoutTest {
    @Test
    fun posterCaptionsWrapAtLargeText() {
        assertEquals(1, veraCaptionLines(1f))
        assertEquals(1, veraCaptionLines(1.15f))
        assertEquals(2, veraCaptionLines(1.3f))
        assertEquals(2, veraCaptionLines(1.5f))
        assertEquals(3, veraCaptionLines(2f))
    }

    /**
     * Search/Library header's context line (a mood's subtitle under "Korean Drama", bodySmall 12/16 sp under a 2 dp
     * pad) and the open title block (displaySmall 28/33 sp over that line) keep room for their text up to 2.0x.
     * Linear sp scaling is the worst case (Android 14 scales large text less).
     */
    @Test
    fun headerContextLineFitsUpTo2x() {
        var s = 1f
        while (s <= 2.0001f) {
            val lineBox = 20f + searchHeaderLineExtra(s).value
            assertTrue("line at $s: $lineBox", lineBox >= 2f + 16f * s)
            val openBox = 58f + searchHeaderOpenExtra(s).value
            assertTrue("open title at $s: $openBox", openBox >= 33f * s + lineBox)
            s += 0.05f
        }
    }

    @Test
    fun startupLoaderStaysUntilPickerDrew() {
        assertTrue(veraStartupLoaderShown(showPicker = false, pickerDrawn = false))
        assertTrue(veraStartupLoaderShown(showPicker = true, pickerDrawn = false))
        assertFalse(veraStartupLoaderShown(showPicker = true, pickerDrawn = true))
        assertTrue(veraStartupLoaderShown(showPicker = false, pickerDrawn = true))
    }

    /** Search's first TalkBack stop is the box, whichever screen came before (Home's was the "Series" tab) */
    @Test
    fun searchOpensWithTalkBackOnTheBox() {
        // (from the bar, with or without words to search: the box; without TalkBack nothing moves)
        assertTrue(VeraSearchEntry.wanted(screenReader = true, focus = false, initial = ""))
        assertTrue(VeraSearchEntry.wanted(screenReader = true, focus = false, initial = "dune"))
        assertTrue(VeraSearchEntry.wanted(screenReader = true, focus = true, initial = "dune"))
        assertFalse(VeraSearchEntry.wanted(screenReader = false, focus = false, initial = ""))
        // (the box takes the keyboard focus itself: TalkBack already follows it)
        assertFalse(VeraSearchEntry.wanted(screenReader = true, focus = true, initial = ""))

        val tabs = listOf(
            VeraSearchEntry.Node(7, null, editable = false), // All
            VeraSearchEntry.Node(8, null, editable = false), // Films
            VeraSearchEntry.Node(9, null, editable = false), // Series
        )
        assertEquals(3, VeraSearchEntry.pick(tabs + VeraSearchEntry.Node(3, VeraSearchEntry.TAG, editable = true)))
        // (the text field over any other tagged node)
        assertEquals(4, VeraSearchEntry.pick(listOf(VeraSearchEntry.Node(2, VeraSearchEntry.TAG, editable = false), VeraSearchEntry.Node(4, VeraSearchEntry.TAG, editable = true)) + tabs))
        assertEquals(2, VeraSearchEntry.pick(listOf(VeraSearchEntry.Node(2, VeraSearchEntry.TAG, editable = false)) + tabs))
        assertNull(VeraSearchEntry.pick(tabs))
    }

    private fun details(state: Load, videos: List<Video>) =
        Details(state, "tt1", null, null, emptyList(), emptyList(), videos, null, 0L, 0L, emptyList())

    private fun ep(season: Int?) = Video("tt1:${season ?: 0}:1", "Pilot", season, 1, null, null, null, false, null, false)

    @Test
    fun seriesCastWaitsOnlyWhileSeasonsAreOnTheWay() {
        assertTrue(veraSeriesCastWaits(true, null))
        assertTrue(veraSeriesCastWaits(true, details(Load.Loading, emptyList())))
        assertFalse(veraSeriesCastWaits(true, details(Load.Loading, listOf(ep(1)))))
        assertFalse(veraSeriesCastWaits(true, details(Load.Ready, emptyList())))
        assertFalse(veraSeriesCastWaits(true, details(Load.Err, emptyList())))
        assertFalse(veraSeriesCastWaits(false, null))
    }
}
