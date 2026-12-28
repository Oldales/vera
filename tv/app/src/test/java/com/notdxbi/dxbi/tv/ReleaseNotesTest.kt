package com.notdxbi.dxbi.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReleaseNotesTest {

    private val oldRelease238618 = """
        Vera 2.38.618 (forked from dx.bi v2.38.4).

        Which file do I download?

        - Android phones and tablets: Vera-Android-arm64-v8a.apk (most devices), Vera-Android-armeabi-v7a.apk (older 32-bit), or Vera-Android.apk (universal)
        - Fire TV, Android TV, Google TV: Vera-TV-arm64-v8a.apk, Vera-TV-armeabi-v7a.apk, or Vera-TV.apk (universal)
        - Windows: Vera-Setup-x64.exe (installed copies update themselves). The installer isn't code-signed, so SmartScreen may warn: choose More info, then Run anyway.
        - iPhone and iPad: Vera-iOS.ipa. It isn't signed: install it with SideStore, AltStore or Sideloadly, which sign it with your own Apple ID.

        Check a download against SHA256SUMS.txt (`sha256sum -c SHA256SUMS.txt --ignore-missing` on Linux, `shasum -a 256 <file>` on macOS, `Get-FileHash <file>` in PowerShell).
    """.trimIndent()

    private val multiDeviceRelease = """
        ## What's new

        ### All devices
        - Faster stream matching across every platform.

        ### Android phone and tablet
        - New update screen with download progress and retry.
        - Smoother scrolling on title pages.

        ### TV
        - Fixed focus returning to the top row after closing settings.

        ### Windows
        - Reduced startup time on Windows 11.

        ### iPhone and iPad
        - Improved picture-in-picture handoff.

        ## Which file do I download?

        - Android phones and tablets: Vera-Android-arm64-v8a.apk
        - Fire TV, Android TV, Google TV: Vera-TV-arm64-v8a.apk
        - Windows: Vera-Setup-x64.exe
        - iPhone and iPad: Vera-iOS.ipa

        Check a download against SHA256SUMS.txt.
    """.trimIndent()

    @Test
    fun extractsAllDevicesAndPhoneBulletsOnly() {
        val result = releaseNotesFor(multiDeviceRelease, NotesDevice.PHONE)
        assertEquals(
            listOf(
                "- Faster stream matching across every platform.",
                "- New update screen with download progress and retry.",
                "- Smoother scrolling on title pages.",
            ).joinToString("\n"),
            result,
        )
    }

    @Test
    fun extractsAllDevicesAndTvBulletsOnly() {
        val result = releaseNotesFor(multiDeviceRelease, NotesDevice.TV)
        assertEquals(
            listOf(
                "- Faster stream matching across every platform.",
                "- Fixed focus returning to the top row after closing settings.",
            ).joinToString("\n"),
            result,
        )
    }

    @Test
    fun returnsNullForOldFormatBodiesAndNullOrBlank() {
        assertNull(releaseNotesFor(oldRelease238618, NotesDevice.PHONE))
        assertNull(releaseNotesFor(oldRelease238618, NotesDevice.TV))
        assertNull(releaseNotesFor(null, NotesDevice.PHONE))
        assertNull(releaseNotesFor("", NotesDevice.TV))
        assertNull(releaseNotesFor("   \n\t  ", NotesDevice.PHONE))
    }

    @Test
    fun returnsNullWhenReleaseHasNotesOnlyForOtherDevices() {
        val windowsOnly = """
            ## What's new

            ### Windows
            - Fixed installer icon.

            ### iPhone and iPad
            - Fixed crash on launch.

            ## Which file do I download?
            - Android phones and tablets: Vera-Android.apk
        """.trimIndent()

        assertNull(releaseNotesFor(windowsOnly, NotesDevice.PHONE))
        assertNull(releaseNotesFor(windowsOnly, NotesDevice.TV))
    }

    @Test
    fun handlesCrlfWrappedBulletsStarMarkersAndAllDevicesOrder() {
        val body = listOf(
            "## What’s new",
            "",
            "### TV",
            "* Better remote navigation",
            "  across long rows.",
            "",
            "### All devices",
            "- Shared fix for every screen.",
            "",
            "#### Ignored subheading",
            "- Should not be included.",
            "",
            "## Which file do I download?",
            "- Fire TV, Android TV, Google TV: Vera-TV.apk",
        ).joinToString("\r\n")

        assertEquals(
            listOf(
                "- Shared fix for every screen.",
                "- Better remote navigation across long rows.",
            ).joinToString("\n"),
            releaseNotesFor(body, NotesDevice.TV),
        )
        assertEquals(
            "- Shared fix for every screen.",
            releaseNotesFor(body, NotesDevice.PHONE),
        )
    }

    @Test
    fun returnsOnlyAllDevicesWhenDeviceSpecificHeadingIsOmitted() {
        val release238619 = """
            ## What's new

            ### All devices
            - Update prompts now show only what changed for your device.

            ### Android phone and tablet
            - New update screen with live download progress, a retry button if a download fails, and an option to skip a version.

            ## Which file do I download?

            - Android phones and tablets: Vera-Android-arm64-v8a.apk
        """.trimIndent()

        assertEquals(
            listOf(
                "- Update prompts now show only what changed for your device.",
                "- New update screen with live download progress, a retry button if a download fails, and an option to skip a version.",
            ).joinToString("\n"),
            releaseNotesFor(release238619, NotesDevice.PHONE),
        )
        assertEquals(
            "- Update prompts now show only what changed for your device.",
            releaseNotesFor(release238619, NotesDevice.TV),
        )
    }

    @Test
    fun mergesCategorizedSectionsInCanonicalOrderAndIgnoresUnknownSubheadings() {
        val grouped = """
            ## What's new

            ### All devices
            #### Fixed
            - **Subtitles:** Fixed timing drift after seeking.
            #### New
            - **Release notes:** Grouped by New, Improved, and Fixed.
            #### Ignored
            - Must never appear.

            ### Android phone and tablet
            #### New
            - **Player:** Quick language switcher.
            #### Improved
            - **Title pages:** Posters load sooner.
            #### Fixed
            - **Casting:** Volume keys respond right away.

            ### TV
            #### Fixed
            - **Remote:** Focus stays on the current row.

            ## About this beta
            - Not part of What's new.
        """.trimIndent()

        assertEquals(
            listOf(
                "#### New",
                "- **Release notes:** Grouped by New, Improved, and Fixed.",
                "- **Player:** Quick language switcher.",
                "",
                "#### Improved",
                "- **Title pages:** Posters load sooner.",
                "",
                "#### Fixed",
                "- **Subtitles:** Fixed timing drift after seeking.",
                "- **Casting:** Volume keys respond right away.",
            ).joinToString("\n"),
            releaseNotesFor(grouped, NotesDevice.PHONE),
        )

        assertEquals(
            listOf(
                "#### New",
                "- **Release notes:** Grouped by New, Improved, and Fixed.",
                "",
                "#### Fixed",
                "- **Subtitles:** Fixed timing drift after seeking.",
                "- **Remote:** Focus stays on the current row.",
            ).joinToString("\n"),
            releaseNotesFor(grouped, NotesDevice.TV),
        )
    }
}
