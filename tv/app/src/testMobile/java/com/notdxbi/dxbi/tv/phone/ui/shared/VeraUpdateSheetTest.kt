package com.notdxbi.dxbi.tv.phone.ui.shared

import com.notdxbi.dxbi.tv.Updates
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VeraUpdateSheetTest {

    @After
    fun tearDown() {
        VeraUpdatePrompt.clear()
    }

    @Test
    fun parseReleaseNotesHandlesHeadingsBulletsLinksAndCode() {
        val raw = """
            ## What's new

            - **Faster startup** on cold launch
            * Fixed [issue #42](https://example.com/42) in `Updates.kt`
            1. Cleaner download progress

            ---
            Enjoy the screening room.
        """.trimIndent()

        val parsed = parseReleaseNotes(raw)
        assertFalse(parsed.truncated)
        assertEquals(
            listOf(
                ReleaseNoteLine.Heading("What's new"),
                ReleaseNoteLine.Bullet("**Faster startup** on cold launch"),
                ReleaseNoteLine.Bullet("Fixed issue #42 in Updates.kt"),
                ReleaseNoteLine.Bullet("Cleaner download progress"),
                ReleaseNoteLine.Paragraph("Enjoy the screening room."),
            ),
            parsed.lines,
        )
    }

    @Test
    fun parseReleaseNotesHandlesEmptyAndMaxLinesTruncation() {
        val empty = parseReleaseNotes(null)
        assertTrue(empty.lines.isEmpty())
        assertFalse(empty.truncated)

        val rulesOnly = parseReleaseNotes("   \n---\n  ")
        assertTrue(rulesOnly.lines.isEmpty())
        assertFalse(rulesOnly.truncated)

        val many = (1..40).joinToString("\n") { "- Item $it" }
        val capped = parseReleaseNotes(many, maxLines = 10)
        assertEquals(10, capped.lines.size)
        assertTrue(capped.truncated)
    }

    @Test
    fun formatUpdateBytesFormatsKbAndMb() {
        assertEquals("", formatUpdateBytes(0L))
        assertEquals("", formatUpdateBytes(-5L))
        assertEquals("512 KB", formatUpdateBytes(512L * 1024L))
        assertEquals("42.5 MB", formatUpdateBytes((42.5 * 1024.0 * 1024.0).toLong()))
    }

    @Test
    fun promptDismissClearsWhenIdleAndHidesWhileDownloading() {
        VeraUpdatePrompt.show(
            "2.38.600",
            "2.38.610",
            40_000_000L,
            "- New sheet",
            releasePageUrl = "https://github.com/Oldales/vera/releases/tag/v2.38.610",
        )
        val initial = VeraUpdatePrompt.offer.value
        assertNotNull(initial)
        assertTrue(initial!!.visible)
        assertEquals(Updates.Phase.Available, initial.phase)
        assertEquals("https://github.com/Oldales/vera/releases/tag/v2.38.610", initial.releasePageUrl)

        // Dismiss while Available clears the offer completely
        VeraUpdatePrompt.dismiss()
        assertNull(VeraUpdatePrompt.offer.value)

        // Start downloading, then dismiss -> hides sheet but keeps active download state
        VeraUpdatePrompt.show("2.38.600", "2.38.610", 40_000_000L, "- New sheet")
        VeraUpdatePrompt.updatePhase(Updates.Phase.Downloading(10_000_000L, 40_000_000L))
        VeraUpdatePrompt.dismiss()
        val hidden = VeraUpdatePrompt.offer.value
        assertNotNull(hidden)
        assertFalse(hidden!!.visible)
        assertEquals(Updates.Phase.Downloading(10_000_000L, 40_000_000L), hidden.phase)

        // Reopen restores visibility with live progress intact
        assertTrue(VeraUpdatePrompt.reopen())
        assertTrue(VeraUpdatePrompt.offer.value!!.visible)

        // Hide again, then fail -> auto-reveals sheet so error isn't missed
        VeraUpdatePrompt.dismiss()
        assertFalse(VeraUpdatePrompt.offer.value!!.visible)
        VeraUpdatePrompt.updatePhase(Updates.Phase.Failed("the download was interrupted"))
        val failed = VeraUpdatePrompt.offer.value!!
        assertTrue(failed.visible)
        assertEquals(Updates.Phase.Failed("the download was interrupted"), failed.phase)
    }

    @Test
    fun installerCancellationRevealsAvailablePhaseAndAllowsDismiss() {
        VeraUpdatePrompt.show("2.38.600", "2.38.610", 40_000_000L, null)
        VeraUpdatePrompt.updatePhase(Updates.Phase.Installing)
        VeraUpdatePrompt.dismiss()
        assertFalse(VeraUpdatePrompt.offer.value!!.visible)

        // Installer aborted -> returns to Available and reveals sheet so user can retry or dismiss
        VeraUpdatePrompt.updatePhase(Updates.Phase.Available)
        val recovered = VeraUpdatePrompt.offer.value!!
        assertTrue(recovered.visible)
        assertEquals(Updates.Phase.Available, recovered.phase)

        // Now dismissing clears the offer cleanly
        VeraUpdatePrompt.dismiss()
        assertNull(VeraUpdatePrompt.offer.value)
    }
}
