package com.notdxbi.dxbi.tv.phone.ui.shared

import android.content.ActivityNotFoundException
import android.content.pm.PackageInstaller
import com.notdxbi.dxbi.tv.BuildConfig
import com.notdxbi.dxbi.tv.NotesDevice
import com.notdxbi.dxbi.tv.Updates
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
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
        VeraUpdatePrompt.clearAllForTest()
        Updates.installTracker.reset()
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
    fun parseReleaseNotesSplitsTitledBulletsIntoScannableItems() {
        val raw = """
            - **Smarter subtitles** — Turn on automatically only for foreign audio.
            - **Cleaner Settings**: AI switches now live under **AI & API keys**.
            - **Private keys** -- Hidden while you type.
            - **Faster startup** on cold launch
        """.trimIndent()

        val parsed = parseReleaseNotes(raw)
        assertFalse(parsed.truncated)
        assertEquals(
            listOf(
                ReleaseNoteLine.Item("Smarter subtitles", "Turn on automatically only for foreign audio."),
                ReleaseNoteLine.Item("Cleaner Settings", "AI switches now live under **AI & API keys**."),
                ReleaseNoteLine.Item("Private keys", "Hidden while you type."),
                ReleaseNoteLine.Bullet("**Faster startup** on cold launch"),
            ),
            parsed.lines,
        )
    }

    @Test
    fun parseReleaseNotesKeepsCategoryHeadingsAndCompactAreaBulletsInline() {
        val raw = """
            #### New
            - **Player:** Quick language switcher.

            #### Fixed
            - **Subtitles:** Fixed timing drift after seeking.
        """.trimIndent()

        val parsed = parseReleaseNotes(raw)
        assertFalse(parsed.truncated)
        assertEquals(
            listOf(
                ReleaseNoteLine.Heading("New"),
                ReleaseNoteLine.Bullet("**Player:** Quick language switcher."),
                ReleaseNoteLine.Heading("Fixed"),
                ReleaseNoteLine.Bullet("**Subtitles:** Fixed timing drift after seeking."),
            ),
            parsed.lines,
        )
    }

    @Test
    fun formatUpdateBytesFormatsZeroKbAndMb() {
        assertEquals("0 KB", formatUpdateBytes(0L))
        assertEquals("", formatUpdateBytes(-5L))
        assertEquals("512 KB", formatUpdateBytes(512L * 1024L))
        assertEquals("42.5 MB", formatUpdateBytes((42.5 * 1024.0 * 1024.0).toLong()))
    }

    @Test
    fun formatDownloadProgressTextHandlesZeroAndUnknownTotal() {
        val total13_6Mb = (13.6 * 1024.0 * 1024.0).toLong()
        assertEquals("0 KB of 13.6 MB", formatDownloadProgressText(0L, total13_6Mb))
        assertEquals("512 KB of 13.6 MB", formatDownloadProgressText(512L * 1024L, total13_6Mb))
        assertEquals("Starting download…", formatDownloadProgressText(0L, -1L))
        assertEquals("Starting download…", formatDownloadProgressText(0L, 0L))
        assertEquals("Downloaded 512 KB…", formatDownloadProgressText(512L * 1024L, -1L))
    }

    @Test
    fun sheetSuppressionRespectsPlaybackCurtainLaunchIntroAndVisibility() {
        val visible = VeraUpdatePrompt.Offer("2.38.600", "2.38.610", 10_000L, null, visible = true)
        val hidden = visible.copy(visible = false)

        assertTrue(shouldShowUpdateSheet(visible, playbackCurtainShowing = false, launchIntroHolding = false, activityFinishing = false))
        assertFalse(shouldShowUpdateSheet(null, playbackCurtainShowing = false, launchIntroHolding = false, activityFinishing = false))
        assertFalse(shouldShowUpdateSheet(hidden, playbackCurtainShowing = false, launchIntroHolding = false, activityFinishing = false))
        assertFalse(shouldShowUpdateSheet(visible, playbackCurtainShowing = true, launchIntroHolding = false, activityFinishing = false))
        assertFalse(shouldShowUpdateSheet(visible, playbackCurtainShowing = false, launchIntroHolding = true, activityFinishing = false))
        assertFalse(shouldShowUpdateSheet(visible, playbackCurtainShowing = false, launchIntroHolding = false, activityFinishing = true))
        assertFalse(shouldShowUpdateSheet(visible, playbackCurtainShowing = false, launchIntroHolding = false, activityFinishing = false, profilePickerWaiting = true))
    }

    @Test
    fun userFacingErrorProducesClearSentencesWithoutRawLowercaseFragments() {
        val rawCases = listOf(
            "the downloaded file isn't a Vera 2.38.618 app",
            "the downloaded update failed signature verification",
            "the downloaded update failed checksum verification",
            "the server answered 503",
            "the server sent an empty update",
            "the download was interrupted (SocketTimeoutException)",
            "the download was incomplete (1200 of 9000 bytes)",
            "the release is missing SHA256SUMS.txt",
            "the update wasn't listed in SHA256SUMS.txt",
            "couldn't download SHA256SUMS.txt",
            "the update address isn't trusted",
            "the update redirect address isn't trusted",
            "the update path is invalid",
            "the update couldn't be saved",
            "Couldn't open Android's app installer.",
            null,
            "",
        )
        for (raw in rawCases) {
            val formatted = Updates.userFacingError(raw, "2.38.618")
            assertTrue("Expected uppercase start for '$raw', got '$formatted'", formatted.first().isUpperCase())
            assertTrue("Expected sentence punctuation for '$raw', got '$formatted'", formatted.endsWith("."))
            assertFalse("Raw fragment leaked for '$raw': '$formatted'", formatted.startsWith("the "))
            for (jargon in listOf("checksum", "signature", "signing", "SHA256", "release page", "package")) {
                assertFalse("'$jargon' shown for '$raw': '$formatted'", formatted.contains(jargon, ignoreCase = true))
            }
        }
        assertTrue(Updates.userFacingError("the server answered 503").contains("503"))
        assertTrue(Updates.userFacingError("the downloaded file isn't a Vera 2.38.618 app").contains("safety check"))
    }

    @Test
    fun userFacingInstallErrorMapsPackageInstallerCodes() {
        val codes = listOf(
            PackageInstaller.STATUS_FAILURE_STORAGE,
            PackageInstaller.STATUS_FAILURE_CONFLICT,
            PackageInstaller.STATUS_FAILURE_INCOMPATIBLE,
            PackageInstaller.STATUS_FAILURE_BLOCKED,
            PackageInstaller.STATUS_FAILURE_INVALID,
            PackageInstaller.STATUS_FAILURE,
        )
        for (code in codes) {
            val msg = Updates.userFacingInstallError(code, "INSTALL_FAILED_RAW")
            assertTrue(msg.first().isUpperCase())
            assertTrue(msg.endsWith("."))
            assertFalse(msg.contains("INSTALL_FAILED_RAW"))
        }
        assertTrue(Updates.userFacingInstallError(PackageInstaller.STATUS_FAILURE_STORAGE).contains("storage"))
        assertTrue(Updates.userFacingInstallError(PackageInstaller.STATUS_FAILURE_INCOMPATIBLE).contains("compatible"))
    }

    @Test
    fun tryOpenReleasePageAllowsValidUrlAndHandlesMissingBrowser() {
        val releaseUrl = "https://github.com/Oldales/vera/releases/tag/v2.38.618"
        var launchedUrl: String? = null
        assertTrue(tryOpenReleasePage(releaseUrl) { launchedUrl = it })
        assertEquals(releaseUrl, launchedUrl)

        assertFalse(tryOpenReleasePage("https://evil.example/vera.apk") { error("must not launch") })
        assertFalse(tryOpenReleasePage(releaseUrl) { throw ActivityNotFoundException("no browser") })
    }

    @Test
    fun installRecoveryKeepsLiveInstallRunningOnResumeAndBlocksSecondDownload() {
        val machine = Updates.UpdateInstallMachine()
        machine.step(Updates.InstallEvent.BeginSession(42))
        val confirm = machine.step(
            Updates.InstallEvent.BroadcastPendingUserAction(42, inForeground = true, launchSucceeded = true),
        )
        assertEquals(Updates.InstallPhaseEffect.None, confirm.phase)

        // User tapped Install; MainActivity resumes while PackageInstaller session 42 is still alive.
        val resumed = machine.step(Updates.InstallEvent.OnResume(sessionExists = true, deferredLaunchSucceeded = true))
        assertEquals(Updates.InstallState.SessionActive(42, pendingConfirm = false, resumedWhileAlive = true), resumed.state)
        assertEquals(Updates.InstallPhaseEffect.None, resumed.phase)
        assertNull(resumed.abandonSession)
        assertFalse(resumed.launchDeferredConfirm)
        assertFalse(machine.canStartNewDownload(sessionExists = true))

        // If that live install later fails, its broadcast still matches and transitions cleanly to Failed.
        val failed = machine.step(Updates.InstallEvent.BroadcastFailed(42))
        assertEquals(Updates.InstallState.Idle, failed.state)
        assertEquals(
            Updates.InstallPhaseEffect.ToFailed(Updates.InstallFailReason.INSTALLER_FAILED),
            failed.phase,
        )
    }

    @Test
    fun installRecoveryDetectsAbandonedSessionViaResumeBroadcastOrCallback() {
        // Case 1: Session disappeared before onResume (e.g. cancelled without broadcast reaching us).
        val m1 = Updates.UpdateInstallMachine()
        m1.step(Updates.InstallEvent.BeginSession(10))
        val onResumeDead = m1.step(Updates.InstallEvent.OnResume(sessionExists = false, deferredLaunchSucceeded = true))
        assertEquals(Updates.InstallState.Idle, onResumeDead.state)
        assertEquals(Updates.InstallPhaseEffect.ToAvailable, onResumeDead.phase)
        assertTrue(m1.canStartNewDownload(sessionExists = false))

        // Case 2: STATUS_FAILURE_ABORTED broadcast arrives.
        val m2 = Updates.UpdateInstallMachine()
        m2.step(Updates.InstallEvent.BeginSession(11))
        val aborted = m2.step(Updates.InstallEvent.BroadcastAborted(11))
        assertEquals(Updates.InstallState.Idle, aborted.state)
        assertEquals(Updates.InstallPhaseEffect.ToAvailable, aborted.phase)

        // Case 3: Broadcast lost, but SessionCallback.onFinished(id, false) fires.
        val m3 = Updates.UpdateInstallMachine()
        m3.step(Updates.InstallEvent.BeginSession(12))
        val cbFinished = m3.step(Updates.InstallEvent.CallbackFinished(12, success = false))
        assertEquals(Updates.InstallState.Idle, cbFinished.state)
        assertEquals(Updates.InstallPhaseEffect.ToAvailable, cbFinished.phase)

        // Case 4: Legacy ACTION_VIEW installer still recovers on onResume.
        val m4 = Updates.UpdateInstallMachine()
        m4.step(Updates.InstallEvent.BeginExternal)
        val extResume = m4.step(Updates.InstallEvent.OnResume(sessionExists = false, deferredLaunchSucceeded = true))
        assertEquals(Updates.InstallState.Idle, extResume.state)
        assertEquals(Updates.InstallPhaseEffect.ToAvailable, extResume.phase)
    }

    @Test
    fun installRecoveryHandlesConfirmLaunchFailureAndDeferredConfirm() {
        // Foreground launch failure -> abandon session and fail immediately.
        val m1 = Updates.UpdateInstallMachine()
        m1.step(Updates.InstallEvent.BeginSession(20))
        val failRes = m1.step(
            Updates.InstallEvent.BroadcastPendingUserAction(20, inForeground = true, launchSucceeded = false),
        )
        assertEquals(Updates.InstallState.Idle, failRes.state)
        assertEquals(20, failRes.abandonSession)
        assertEquals(
            Updates.InstallPhaseEffect.ToFailed(Updates.InstallFailReason.CONFIRM_LAUNCH_FAILED),
            failRes.phase,
        )

        // Backgrounded when STATUS_PENDING_USER_ACTION arrives -> deferred until onResume, launched at most once.
        val m2 = Updates.UpdateInstallMachine()
        m2.step(Updates.InstallEvent.BeginSession(21))
        val deferred = m2.step(
            Updates.InstallEvent.BroadcastPendingUserAction(21, inForeground = false, launchSucceeded = true),
        )
        assertEquals(Updates.InstallState.SessionActive(21, pendingConfirm = true, resumedWhileAlive = false), deferred.state)
        val firstResume = m2.step(Updates.InstallEvent.OnResume(sessionExists = true, deferredLaunchSucceeded = true))
        assertTrue(firstResume.launchDeferredConfirm)
        assertEquals(Updates.InstallPhaseEffect.None, firstResume.phase)
        val secondResume = m2.step(Updates.InstallEvent.OnResume(sessionExists = true, deferredLaunchSucceeded = true))
        assertFalse(secondResume.launchDeferredConfirm)
        assertEquals(Updates.InstallPhaseEffect.None, secondResume.phase)
        assertEquals(Updates.InstallState.SessionActive(21, pendingConfirm = false, resumedWhileAlive = true), secondResume.state)

        // Deferred confirmation failing to launch on resume -> abandon and fail.
        val m3 = Updates.UpdateInstallMachine()
        m3.step(Updates.InstallEvent.BeginSession(22))
        m3.step(Updates.InstallEvent.BroadcastPendingUserAction(22, inForeground = false, launchSucceeded = true))
        val deferredFail = m3.step(Updates.InstallEvent.OnResume(sessionExists = true, deferredLaunchSucceeded = false))
        assertEquals(Updates.InstallState.Idle, deferredFail.state)
        assertEquals(22, deferredFail.abandonSession)
        assertEquals(
            Updates.InstallPhaseEffect.ToFailed(Updates.InstallFailReason.CONFIRM_LAUNCH_FAILED),
            deferredFail.phase,
        )
    }

    @Test
    fun installRecoveryIgnoresLateBroadcastsFromOldSessionAndSupportsUserCancel() {
        val machine = Updates.UpdateInstallMachine()
        machine.step(Updates.InstallEvent.BeginSession(100))

        // User cancels stuck install -> abandons session 100 and returns to Available.
        val cancelled = machine.step(Updates.InstallEvent.UserCancel)
        assertEquals(Updates.InstallState.Idle, cancelled.state)
        assertEquals(100, cancelled.abandonSession)
        assertEquals(Updates.InstallPhaseEffect.ToAvailable, cancelled.phase)

        // Late broadcasts for session 100 after cancel are ignored.
        assertEquals(Updates.InstallPhaseEffect.None, machine.step(Updates.InstallEvent.BroadcastFailed(100)).phase)
        assertEquals(Updates.InstallPhaseEffect.None, machine.step(Updates.InstallEvent.BroadcastAborted(100)).phase)
        assertEquals(Updates.InstallPhaseEffect.None, machine.step(Updates.InstallEvent.CallbackFinished(100, false)).phase)

        // Start a new session 101; late broadcasts for old session 100 must NOT clobber 101.
        machine.step(Updates.InstallEvent.BeginSession(101))
        for (staleEvent in listOf(
            Updates.InstallEvent.BroadcastAborted(100),
            Updates.InstallEvent.BroadcastFailed(100),
            Updates.InstallEvent.BroadcastSuccess(100),
            Updates.InstallEvent.BroadcastPendingUserAction(100, inForeground = true, launchSucceeded = false),
            Updates.InstallEvent.CallbackFinished(100, success = false),
        )) {
            val res = machine.step(staleEvent)
            assertEquals(Updates.InstallState.SessionActive(101, pendingConfirm = false, resumedWhileAlive = false), res.state)
            assertEquals(Updates.InstallPhaseEffect.None, res.phase)
            assertNull(res.abandonSession)
        }
    }

    @Test
    fun fromApiWiresReleaseNotesForPhoneAndTvDevices() {
        assertEquals(NotesDevice.PHONE, Updates.notesDevice(phoneUi = true))
        assertEquals(NotesDevice.TV, Updates.notesDevice(phoneUi = false))

        val body = """
            ## What's new

            ### All devices
            - Faster startup

            ### Android phone and tablet
            - Phone bottom sheet polish

            ### TV
            - Cleaner remote focus

            ### Windows
            - Tray icon tweak
        """.trimIndent()
        val json = """
            {
              "tag_name": "v2.38.700",
              "html_url": "https://github.com/Oldales/vera/releases/tag/v2.38.700",
              "body": ${org.json.JSONObject.quote(body)},
              "assets": [
                {
                  "name": "${BuildConfig.APK_NAME}",
                  "state": "uploaded",
                  "size": 14000000,
                  "url": "https://api.github.com/repos/Oldales/vera/releases/assets/1"
                }
              ]
            }
        """.trimIndent()
        val client = OkHttpClient.Builder()
            .addInterceptor { chain ->
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body(json.toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()

        val phoneLatest = Updates.fromApi(client, NotesDevice.PHONE)
        assertNotNull(phoneLatest)
        assertEquals("- Faster startup\n- Phone bottom sheet polish", phoneLatest!!.notes)

        val tvLatest = Updates.fromApi(client, NotesDevice.TV)
        assertNotNull(tvLatest)
        assertEquals("- Faster startup\n- Cleaner remote focus", tvLatest!!.notes)
    }

    @Test
    fun whatsNewWaitsForVerasOwnScreensAndIsSavedOnlyWhenItShows() {
        var saved = 0
        VeraUpdatePrompt.showWhatsNew(VeraUpdatePrompt.WhatsNew("2.38.624", "- New sheet") { saved++ })
        assertFalse(sheetsMayShow(playbackCurtainShowing = false, launchIntroHolding = true, activityFinishing = false, profilePickerWaiting = false))
        assertFalse(sheetsMayShow(playbackCurtainShowing = false, launchIntroHolding = false, activityFinishing = false, profilePickerWaiting = true))
        assertFalse(sheetsMayShow(playbackCurtainShowing = true, launchIntroHolding = false, activityFinishing = false, profilePickerWaiting = false))
        assertTrue(sheetsMayShow(playbackCurtainShowing = false, launchIntroHolding = false, activityFinishing = false, profilePickerWaiting = false))
        assertEquals("2.38.624", VeraUpdatePrompt.whatsNew.value?.version)
        assertEquals(0, saved)

        VeraUpdatePrompt.closeWhatsNew()
        assertNull(VeraUpdatePrompt.whatsNew.value)
    }

    @Test
    fun formatTvDialogMessageHandlesNullNotesAndTruncatesLongLists() {
        assertEquals("2.38.618 → 2.38.619", Updates.formatTvDialogMessage("2.38.618", "2.38.619", null))
        assertEquals("2.38.618 → 2.38.619", Updates.formatTvDialogMessage("2.38.618", "2.38.619", "   "))

        val withNotes = Updates.formatTvDialogMessage(
            "2.38.618",
            "2.38.619",
            "- **Faster** startup\n- Fixed [bug](https://example.com) in `Player`",
        )
        assertEquals(
            "2.38.618 → 2.38.619\n\nWhat's new:\n• Faster startup\n• Fixed bug in Player",
            withNotes,
        )

        val many = (1..12).joinToString("\n") { "- Improvement number $it" }
        val capped = Updates.formatTvDialogMessage("2.38.618", "2.38.619", many, maxBullets = 4)
        assertTrue(capped.endsWith("• …"))
        assertEquals(4 + 1, capped.substringAfter("What's new:\n").lines().size)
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
        VeraUpdatePrompt.updatePhase(Updates.Phase.Failed("The download was interrupted before it finished. Check your connection and try again."))
        val failed = VeraUpdatePrompt.offer.value!!
        assertTrue(failed.visible)
        assertEquals(
            Updates.Phase.Failed("The download was interrupted before it finished. Check your connection and try again."),
            failed.phase,
        )
    }

    @Test
    fun installerShowingFlagAndCancellationRevealWorkTogether() {
        VeraUpdatePrompt.show("2.38.600", "2.38.610", 40_000_000L, null)
        assertFalse(VeraUpdatePrompt.isShowingInstalling())

        VeraUpdatePrompt.updatePhase(Updates.Phase.Installing)
        assertTrue(VeraUpdatePrompt.isShowingInstalling())

        VeraUpdatePrompt.setInstallResumed(true)
        assertTrue(VeraUpdatePrompt.offer.value!!.installResumed)

        VeraUpdatePrompt.dismiss()
        assertFalse(VeraUpdatePrompt.offer.value!!.visible)
        assertFalse(VeraUpdatePrompt.isShowingInstalling())

        // Installer aborted -> returns to Available, resets installResumed, and reveals sheet
        VeraUpdatePrompt.updatePhase(Updates.Phase.Available)
        val recovered = VeraUpdatePrompt.offer.value!!
        assertTrue(recovered.visible)
        assertEquals(Updates.Phase.Available, recovered.phase)
        assertFalse(recovered.installResumed)

        // Now dismissing clears the offer cleanly
        VeraUpdatePrompt.dismiss()
        assertNull(VeraUpdatePrompt.offer.value)
    }

    @Test
    fun autoCheckCooldownAndEffectiveTimestampMatchLeanSpec() {
        val t0 = 1_700_000_000_000L
        // First check or clock rollback always runs
        assertTrue(Updates.shouldRunAutoCheck(t0, 0L, isBeta = true, isColdStart = true))
        assertTrue(Updates.shouldRunAutoCheck(t0 - 1_000L, t0, isBeta = true, isColdStart = false))
        assertTrue(Updates.shouldRunAutoCheck(t0 - 1_000L, t0, isBeta = false, isColdStart = false))

        // Beta cold start checks after 2 min; warm resume waits 5 min
        assertFalse(Updates.shouldRunAutoCheck(t0 + 119_000L, t0, isBeta = true, isColdStart = true))
        assertTrue(Updates.shouldRunAutoCheck(t0 + 120_000L, t0, isBeta = true, isColdStart = true))
        assertFalse(Updates.shouldRunAutoCheck(t0 + 120_000L, t0, isBeta = true, isColdStart = false))
        assertTrue(Updates.shouldRunAutoCheck(t0 + 300_000L, t0, isBeta = true, isColdStart = false))

        // Release waits 24 h
        assertFalse(Updates.shouldRunAutoCheck(t0 + 120_000L, t0, isBeta = false, isColdStart = true))
        assertTrue(Updates.shouldRunAutoCheck(t0 + 86_400_000L, t0, isBeta = false, isColdStart = true))

        // Skipped check preserves persisted timestamp so onResume does not wait an extra window
        assertEquals(t0, Updates.effectiveLastCheckMs(t0 + 30_000L, t0, ran = false))
        assertEquals(t0 + 120_000L, Updates.effectiveLastCheckMs(t0 + 120_000L, t0, ran = true))

        // Badge visibility
        assertTrue(Updates.showUpdateBadge(availableNewer = true, skipped = false))
        assertFalse(Updates.showUpdateBadge(availableNewer = true, skipped = true))
        assertFalse(Updates.showUpdateBadge(availableNewer = false, skipped = false))
    }

    @Test
    fun postUpdateHandoffRelaunchesOnceAcrossProcessDeathAndConfirmsOnce() {
        val committed = Updates.postUpdateStep(
            Updates.PersistedUpdate(),
            Updates.PostUpdateEvent.Commit(sessionId = 77, targetVersion = "2.38.622.303"),
        ).state

        // Wrong session id is ignored
        val stale = Updates.postUpdateStep(committed, Updates.PostUpdateEvent.ReceiveSuccess(sessionId = 99))
        assertFalse(stale.triggerRelaunchAndNotify)
        assertEquals(committed, stale.state)

        // STATUS_SUCCESS triggers relaunch once, then MY_PACKAGE_REPLACED does not double-fire
        val afterSuccess = Updates.postUpdateStep(committed, Updates.PostUpdateEvent.ReceiveSuccess(sessionId = 77))
        assertTrue(afterSuccess.triggerRelaunchAndNotify)
        assertTrue(afterSuccess.state.relaunchDone)
        val afterReplaced = Updates.postUpdateStep(afterSuccess.state, Updates.PostUpdateEvent.ReceivePackageReplaced)
        assertFalse(afterReplaced.triggerRelaunchAndNotify)

        // Reverse order (MY_PACKAGE_REPLACED first, then STATUS_SUCCESS) also relaunches at most once
        val revFirst = Updates.postUpdateStep(committed, Updates.PostUpdateEvent.ReceivePackageReplaced)
        assertTrue(revFirst.triggerRelaunchAndNotify)
        val revSecond = Updates.postUpdateStep(revFirst.state, Updates.PostUpdateEvent.ReceiveSuccess(sessionId = 77))
        assertFalse(revSecond.triggerRelaunchAndNotify)

        // Launching on the older version while the session is still alive keeps persisted state
        val stillInstalling = Updates.postUpdateStep(
            committed,
            Updates.PostUpdateEvent.AppLaunched(versionMatches = false, sessionStillAlive = true),
        )
        assertFalse(stillInstalling.cancelNotifyAndShowUpdated)
        assertEquals(committed, stillInstalling.state)

        // Launching on the older version after the session died clears stale state so future manual installs don't fire
        val oldDeadSession = Updates.postUpdateStep(
            committed,
            Updates.PostUpdateEvent.AppLaunched(versionMatches = false, sessionStillAlive = false),
        )
        assertFalse(oldDeadSession.cancelNotifyAndShowUpdated)
        assertFalse(oldDeadSession.state.hasPendingTarget)
        assertFalse(Updates.postUpdateStep(oldDeadSession.state, Updates.PostUpdateEvent.ReceivePackageReplaced).triggerRelaunchAndNotify)

        // Failure/abort broadcast arriving in a fresh process clears matching persisted state
        val afterAbort = Updates.postUpdateStep(committed, Updates.PostUpdateEvent.ReceiveFailureOrAbort(sessionId = 77))
        assertFalse(afterAbort.state.hasPendingTarget)
        assertFalse(Updates.postUpdateStep(afterAbort.state, Updates.PostUpdateEvent.ReceivePackageReplaced).triggerRelaunchAndNotify)

        // External-installer path (sessionId = null): MY_PACKAGE_REPLACED triggers once, STATUS_SUCCESS never matches, launch confirms once
        val externalCommitted = Updates.postUpdateStep(
            Updates.PersistedUpdate(),
            Updates.PostUpdateEvent.Commit(sessionId = null, targetVersion = "2.38.622.303"),
        ).state
        assertFalse(Updates.postUpdateStep(externalCommitted, Updates.PostUpdateEvent.ReceiveSuccess(sessionId = 77)).triggerRelaunchAndNotify)
        val externalReplaced = Updates.postUpdateStep(externalCommitted, Updates.PostUpdateEvent.ReceivePackageReplaced)
        assertTrue(externalReplaced.triggerRelaunchAndNotify)
        val externalLaunched = Updates.postUpdateStep(
            externalReplaced.state,
            Updates.PostUpdateEvent.AppLaunched(versionMatches = true, sessionStillAlive = false),
        )
        assertTrue(externalLaunched.cancelNotifyAndShowUpdated)
        assertFalse(externalLaunched.state.hasPendingTarget)

        // Launching on the new version confirms once and clears persisted state
        val launchedNew = Updates.postUpdateStep(
            afterSuccess.state,
            Updates.PostUpdateEvent.AppLaunched(versionMatches = true, sessionStillAlive = false),
        )
        assertTrue(launchedNew.cancelNotifyAndShowUpdated)
        assertFalse(launchedNew.state.hasPendingTarget)

        val secondLaunch = Updates.postUpdateStep(
            launchedNew.state,
            Updates.PostUpdateEvent.AppLaunched(versionMatches = true, sessionStillAlive = false),
        )
        assertFalse(secondLaunch.cancelNotifyAndShowUpdated)
    }

    @Test
    fun fromBetaApiPaginatesPastRegularReleasesToFindPrerelease() {
        val regularPage1 = (1..100).joinToString(",") { idx ->
            """{"tag_name":"v2.38.${700 - idx}","prerelease":false,"draft":false,"assets":[]}"""
        }
        val page2 = """
            [
              {
                "tag_name": "beta-2.38.622.303",
                "prerelease": true,
                "draft": false,
                "html_url": "https://github.com/Oldales/vera/releases/tag/beta-2.38.622.303",
                "body": "Vera Beta 2.38.622.303",
                "assets": [
                  {
                    "name": "Vera-Beta-arm64-v8a.apk",
                    "state": "uploaded",
                    "size": 34000000,
                    "url": "https://api.github.com/repos/Oldales/vera/releases/assets/999"
                  }
                ]
              }
            ]
        """.trimIndent()
        val seenUrls = mutableListOf<String>()
        val client = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val url = chain.request().url.toString()
                seenUrls += url
                val payload = if (url.contains("page=2")) page2 else "[$regularPage1]"
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body(payload.toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()

        val found = Updates.fromBetaApi(
            client = client,
            device = NotesDevice.PHONE,
            baseName = "Vera-Beta.apk",
            supportedAbis = arrayOf("arm64-v8a"),
        )
        assertNotNull(found)
        assertEquals("2.38.622.303", found!!.version)
        assertEquals("Vera-Beta-arm64-v8a.apk", found.assetName)
        assertEquals(2, seenUrls.size)
    }

    @Test
    fun theRowSaysHowALookForAnUpdateGoes() {
        fun note(available: String? = null) = VeraUpdatePrompt.checkNote(VeraUpdatePrompt.check.value, available)
        val idle = "Look for a new Vera now"
        val ready = "Vera 2.39.0 is ready — tap to update"
        VeraUpdatePrompt.checkSeen()
        assertEquals(idle, note())
        assertEquals(ready, note("2.39.0"))

        VeraUpdatePrompt.checked(VeraUpdatePrompt.CheckState.Looking, "Looking")
        assertEquals("Looking", note("2.39.0"))
        // (the page left and opened again meanwhile)
        VeraUpdatePrompt.checkSeen()
        assertEquals("Looking", note())
        // (an update was found: its sheet opens, and the row names it)
        VeraUpdatePrompt.checkOver()
        assertEquals(ready, note("2.39.0"))

        for (state in listOf(VeraUpdatePrompt.CheckState.Latest, VeraUpdatePrompt.CheckState.Failed)) {
            VeraUpdatePrompt.checked(state, "Answer")
            VeraUpdatePrompt.checkOver()
            assertEquals("Answer", note())
            // (an update found since then counts over "You have the latest")
            assertEquals(if (state == VeraUpdatePrompt.CheckState.Latest) ready else "Answer", note("2.39.0"))
            // (and its green tick goes with it)
            assertEquals(state.takeIf { it != VeraUpdatePrompt.CheckState.Latest }, VeraUpdatePrompt.checkShown(VeraUpdatePrompt.check.value, "2.39.0")?.state)
            assertEquals(state, VeraUpdatePrompt.checkShown(VeraUpdatePrompt.check.value, null)?.state)
            VeraUpdatePrompt.checkSeen()
            assertEquals(idle, note())
        }
    }

    @Test
    fun promptAvailableVersionAndOneShotJustUpdatedNoticeWorkCleanly() {
        assertNull(VeraUpdatePrompt.availableVersion.value)
        VeraUpdatePrompt.setAvailableVersion("2.38.622.303")
        assertEquals("2.38.622.303", VeraUpdatePrompt.availableVersion.value)
        VeraUpdatePrompt.setAvailableVersion(null)
        assertNull(VeraUpdatePrompt.availableVersion.value)

        VeraUpdatePrompt.setJustUpdated("2.38.622.303")
        assertEquals("2.38.622.303", VeraUpdatePrompt.consumeJustUpdated())
        assertNull(VeraUpdatePrompt.consumeJustUpdated())
    }
}
