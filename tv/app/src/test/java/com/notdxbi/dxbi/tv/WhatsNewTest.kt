package com.notdxbi.dxbi.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream

/** The rules of vera/proofs/WhatsNewSpec.lean, on the code Android runs */
class WhatsNewTest {
    private val v622 = order("2.38.622")
    private val v623 = order("2.38.623")

    private fun order(version: String) = Updates.whatsNewOrder(version)!!

    @Test
    fun aFreshInstallSaysNothingAndTheNextUpdateDoes() {
        val fresh = Updates.whatsNewStep(seen = null, current = v622, wasHere = false, hasNotes = true)
        assertFalse(fresh.shows)
        assertTrue(Updates.whatsNewStep(seen = fresh.newest, current = v623, wasHere = true, hasNotes = true).shows)
    }

    @Test
    fun theFirstVersionToHaveTheSheetShowsItToDevicesThatUpdatedToIt() {
        assertTrue(Updates.whatsNewStep(seen = null, current = v623, wasHere = true, hasNotes = true).shows)
    }

    @Test
    fun aVersionShowsItsNotesOnce() {
        val shown = Updates.whatsNewStep(seen = v622, current = v623, wasHere = true, hasNotes = true)
        assertTrue(shown.shows)
        assertFalse(Updates.whatsNewStep(seen = shown.newest, current = v623, wasHere = true, hasNotes = true).shows)
    }

    @Test
    fun goingBackAVersionAndForwardAgainShowsNothing() {
        val back = Updates.whatsNewStep(seen = v623, current = v622, wasHere = true, hasNotes = true)
        assertFalse(back.shows)
        assertEquals(v623, back.newest)
        assertFalse(Updates.whatsNewStep(seen = back.newest, current = v623, wasHere = true, hasNotes = true).shows)
    }

    @Test
    fun aVersionWithNothingForThisDeviceIsPassedOver() {
        val quiet = Updates.whatsNewStep(seen = v622, current = v623, wasHere = true, hasNotes = false)
        assertFalse(quiet.shows)
        assertEquals(v623, quiet.newest)
    }

    @Test
    fun aBuildWithoutReadableNotesHasNoneAndAnyOtherErrorStillShows() {
        val notes = "## What's new\n\n### All devices\n\n- Faster startup \u2026\n"
        assertEquals(notes, Updates.whatsNewNotes { notes.byteInputStream() })
        val unreadable = object : InputStream() {
            override fun read(): Int = throw IOException("damaged")
        }
        for (open in listOf<() -> InputStream>({ throw FileNotFoundException("whats-new.md") }, { unreadable })) {
            val none = Updates.whatsNewNotes(open)
            assertEquals("", none)
            assertNull(releaseNotesFor(none, NotesDevice.PHONE))
        }
        assertThrows(IllegalStateException::class.java) { Updates.whatsNewNotes { throw IllegalStateException("a bug") } }
    }

    @Test
    fun versionsAreComparedByNumberAndBetaBuildsCanOrderPerBuild() {
        assertTrue(order("2.38.1000") > order("2.38.999"))
        assertTrue(order("2.39.1") > order("2.38.9999"))
        assertTrue(order("3.0.0") > order("2.99.99"))
        assertEquals(v623, order("2.38.623.41"))
        assertEquals(v623, order("2.38.623-preview"))
        assertEquals(340L, Updates.whatsNewOrder("2.38.633.340", includeBetaBuild = true))
        assertEquals(341L, Updates.whatsNewOrder("2.38.633.341", includeBetaBuild = true))
        assertTrue(
            Updates.whatsNewStep(
                seen = Updates.whatsNewOrder("2.38.633.340", includeBetaBuild = true),
                current = Updates.whatsNewOrder("2.38.633.341", includeBetaBuild = true)!!,
                wasHere = true,
                hasNotes = true,
            ).shows,
        )
        assertNull(Updates.whatsNewOrder("0"))
        assertNull(Updates.whatsNewOrder(""))
        assertNull(Updates.whatsNewOrder(null))
    }

    @Test
    fun tvNotesRenderCategoryHeadingsAndAvoidDanglingHeadingsOnTruncation() {
        assertEquals("", Updates.formatTvNotes("  \n ", maxBullets = 8, maxChars = 700))
        assertEquals(
            "• Faster startup\n• Fixed a bug",
            Updates.formatTvNotes("- **Faster** startup\n- Fixed a [bug](https://example.com)", maxBullets = 8, maxChars = 700),
        )
        val grouped = """
            #### New
            - **Player:** Faster seek.

            #### Fixed
            - **Subtitles:** Fixed timing drift.
            - **Casting:** Fixed volume keys.
        """.trimIndent()
        assertEquals(
            "New\n• Player: Faster seek.\n\nFixed\n• Subtitles: Fixed timing drift.\n• Casting: Fixed volume keys.",
            Updates.formatTvNotes(grouped, maxBullets = 8, maxChars = 700),
        )
        val exact = Updates.formatTvNotes(grouped, maxBullets = 8, maxChars = 700)
        assertEquals(
            exact,
            Updates.formatTvNotes(grouped, maxBullets = 8, maxChars = exact.length),
        )
        assertEquals(
            "New\n• Player: Faster seek.\n\nFixed\n• Subtitles: Fixed timing drift.\n• …",
            Updates.formatTvNotes(grouped, maxBullets = 8, maxChars = exact.length - 1),
        )
        assertEquals(
            "New\n• Player: Faster seek.\n• …",
            Updates.formatTvNotes(grouped, maxBullets = 1, maxChars = 700),
        )
        val many = (1..12).joinToString("\n") { "- Improvement number $it" }
        assertEquals(9, Updates.formatTvNotes(many, maxBullets = 8, maxChars = 700).lines().size)
        assertTrue(Updates.formatTvNotes(many, maxBullets = 8, maxChars = 700).endsWith("• …"))
    }
}
