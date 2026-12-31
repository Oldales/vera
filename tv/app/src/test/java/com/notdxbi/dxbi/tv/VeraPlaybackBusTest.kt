package com.notdxbi.dxbi.tv

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import com.notdxbi.dxbi.tv.playback.FallbackCoverPort
import com.notdxbi.dxbi.tv.playback.TransitionHost

/** PlaybackBus playbackId-scoped "close" queuing, purging, draining, and unified transition facade */
class VeraPlaybackBusTest {
    private var now = 10_000L

    private class FakeCoverPort : FallbackCoverPort {
        var currentToken = 0
        var currentLabel: String? = null
        val shown = mutableListOf<Triple<Int, String, Boolean>>()
        val dismissed = mutableListOf<Pair<Int, Boolean>>()
        var preserveOnDismiss: ((Int) -> Boolean)? = null

        override fun showCover(token: Int, label: String, instant: Boolean): Boolean {
            currentToken = token
            currentLabel = label
            shown += Triple(token, label, instant)
            return true
        }

        override fun ownsCover(token: Int): Boolean = token > 0 && token == currentToken && currentLabel != null

        override fun dismissCover(token: Int, snap: Boolean) {
            if (!ownsCover(token)) return
            if (!snap && preserveOnDismiss?.invoke(token) == true) return
            dismissed += token to snap
            currentToken = 0
            currentLabel = null
        }

        override fun cancelCurrent(): Boolean {
            if (!ownsCover(currentToken)) return false
            val tok = currentToken
            currentToken = 0
            currentLabel = null
            PlaybackBus.onFallbackCoverCancelled(tok)
            return true
        }
    }

    @Before
    fun setUp() {
        PlaybackBus.reset()
        PlaybackBus.clock = { now }
    }

    @After
    fun tearDown() {
        PlaybackBus.reset()
    }

    @Test
    fun playingTitleIsThePagesMetaIdWhileItPlays() {
        assertNull(PlaybackBus.playingTitle())
        PlaybackBus.started(JSONObject().put("playbackId", "p1").put("veraTitle", "tt0106064").toString())
        assertEquals("tt0106064", PlaybackBus.playingTitle())
        // (a handoff with no title: not known)
        PlaybackBus.started(JSONObject().put("playbackId", "p2").toString())
        assertNull(PlaybackBus.playingTitle())
    }

    private fun start(pid: String) {
        PlaybackBus.started(JSONObject().put("playbackId", pid).toString())
    }

    private fun closeJson(pid: String? = null): String = JSONObject()
        .put("cmd", "close")
        .apply { if (pid != null) put("playbackId", pid) }
        .toString()

    @Test
    fun resumeFallbackKeepsPlaybackTargetAndCoverOwner() {
        val event = resumeFallbackEvent("series", "tt1", "tt1:2:3", "viewer-b", 42)
        assertEquals("VeraResumeFailed", event.getString("event"))
        val args = event.getJSONObject("args")
        assertEquals("series", args.getString("type"))
        assertEquals("tt1", args.getString("id"))
        assertEquals("tt1:2:3", args.getString("videoId"))
        assertEquals("viewer-b", args.getString("viewer"))
        assertEquals(42, args.getInt("nextToken"))
        assertFalse("not transient unless said", args.has("transient"))
        val transient = resumeFallbackEvent("series", "tt1", "tt1:2:3", "viewer-b", 42, transient = true).getJSONObject("args")
        assertTrue(transient.getBoolean("transient"))
    }

    @Test
    fun queuesMatchingCloseWhenPlayerNotRegisteredAndTakesOnce() {
        start("p1")
        PlaybackBus.dispatchControl(closeJson("p1"))

        assertFalse(PlaybackBus.takeQueuedClose(""))
        assertFalse(PlaybackBus.takeQueuedClose("p2"))
        assertTrue(PlaybackBus.takeQueuedClose("p1"))
        assertFalse(PlaybackBus.takeQueuedClose("p1"))
    }

    @Test
    fun neverQueuesUnscopedOrMismatchedClose() {
        start("p1")
        PlaybackBus.dispatchControl(closeJson())
        PlaybackBus.dispatchControl(closeJson(""))
        PlaybackBus.dispatchControl(closeJson("p2"))

        assertFalse(PlaybackBus.takeQueuedClose("p1"))
        assertFalse(PlaybackBus.takeQueuedClose("p2"))
        assertEquals(emptyList<String>(), PlaybackBus.drainControls("p1"))
    }

    @Test
    fun neverQueuesCloseWithoutActivePlayback() {
        PlaybackBus.dispatchControl(closeJson("p1"))
        assertFalse(PlaybackBus.takeQueuedClose("p1"))
        assertEquals(emptyList<String>(), PlaybackBus.drainControls("p1"))
    }

    @Test
    fun startedPurgesStaleQueuedCloseForPreviousPlayback() {
        start("p1")
        PlaybackBus.dispatchControl(closeJson("p1"))
        start("p2")

        assertFalse(PlaybackBus.takeQueuedClose("p1"))
        assertFalse(PlaybackBus.takeQueuedClose("p2"))
        assertEquals(emptyList<String>(), PlaybackBus.drainControls("p2"))
    }

    @Test
    fun startedWithoutPlaybackIdPurgesQueuedClose() {
        start("p1")
        PlaybackBus.dispatchControl(closeJson("p1"))
        PlaybackBus.started("{}")

        assertFalse(PlaybackBus.takeQueuedClose("p1"))
        assertEquals(emptyList<String>(), PlaybackBus.drainControls("p1"))
    }

    @Test
    fun onlyTheIntendedPlayerConsumesScopedControls() {
        start("p1")
        val skip = JSONObject().put("cmd", "skips").put("playbackId", "p1").toString()
        val unscoped = JSONObject().put("cmd", "party").toString()
        PlaybackBus.dispatchControl(skip)
        PlaybackBus.dispatchControl(unscoped)
        PlaybackBus.dispatchControl(closeJson("p1"))

        assertEquals(listOf(unscoped), PlaybackBus.drainControls(""))
        assertEquals(emptyList<String>(), PlaybackBus.drainControls("p2"))
        assertEquals(listOf(skip, closeJson("p1")), PlaybackBus.drainControls("p1"))
        assertEquals(emptyList<String>(), PlaybackBus.drainControls("p1"))
    }

    /** With no player open these would wait 15 s for one, and then be gone */
    @Test
    fun whatThePageSaysAboutACastGoesToTheCast() {
        start("p1")
        val heard = mutableListOf<String>()
        PlaybackBus.cast = object : PlaybackBus.ControlSink {
            override fun matches(playbackId: String) = playbackId == "p1"
            override fun control(json: String) { heard += json }
        }
        val late = JSONObject().put("cmd", "subtitles").put("playbackId", "p1").toString()
        val other = JSONObject().put("cmd", "subtitles").put("playbackId", "p2").toString()
        val unscoped = JSONObject().put("cmd", "party").toString()
        listOf(late, closeJson("p1"), other, unscoped).forEach(PlaybackBus::dispatchControl)
        assertEquals(listOf(late, closeJson("p1")), heard)
        assertEquals(emptyList<String>(), PlaybackBus.drainControls("p1").filter { it != unscoped })
        assertEquals(listOf(other), PlaybackBus.drainControls("p2"))
        assertFalse(PlaybackBus.takeQueuedClose("p1"))
    }

    /** The page is told where the video goes on, and a page that restarts finds it there */
    @Test
    fun aVideoThatMovesToTheTvIsStillThePages() {
        start("p1")
        val moves = mutableListOf<Pair<String, String>>()
        PlaybackBus.listener = object : PlaybackBus.Listener {
            override fun onProgress(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double, seek: Boolean) {}
            override fun onClosed() {}
            override fun onPartyTick(positionMs: Long, durationMs: Long, paused: Boolean, buffering: Boolean, rate: Float, playbackId: String) {}
            override fun onPartyLeave() {}
            override fun onMoved(playbackId: String, target: String) { moves += playbackId to target }
        }
        PlaybackBus.moved("p1", "Cast")
        assertEquals("Cast", JSONObject(PlaybackBus.activePlayback!!).getString("veraTarget"))
        PlaybackBus.moved("other", null)
        PlaybackBus.moved("p1", null)
        assertFalse(JSONObject(PlaybackBus.activePlayback!!).has("veraTarget"))
        assertEquals(listOf("p1" to "Cast", "p1" to ""), moves)
    }

    /** A cast from before Vera was closed: the page reads it here, as playing or as closed, whichever it is by then */
    @Test
    fun aPlaybackFromBeforeIsThePagesAgain() {
        val heard = mutableListOf<String>()
        PlaybackBus.listener = object : PlaybackBus.Listener {
            override fun onProgress(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double, seek: Boolean) {}
            override fun onClosed() { heard += "closed" }
            override fun onPartyTick(positionMs: Long, durationMs: Long, paused: Boolean, buffering: Boolean, rate: Float, playbackId: String) {}
            override fun onPartyLeave() {}
            override fun onPickedUp() { heard += "picked up" }
        }
        PlaybackBus.pickUp(JSONObject().put("playbackId", "p1").put("viewer", "one").toString())
        assertTrue(PlaybackBus.ownsPlayback("p1"))
        PlaybackBus.closed(60_000, 100_000, ended = false, error = null, playbackId = "p1")
        assertEquals(listOf("picked up", "closed"), heard)
        assertEquals("one", JSONObject(PlaybackBus.takePendingClose()!!).getString("viewer"))
    }

    /** The watch diary's time: the page can have slept through all of it */
    @Test
    fun aCloseSaysHowLongThePhoneItselfPlayed() {
        start("p1")
        PlaybackBus.playing(true)
        now += 60_000
        PlaybackBus.playing(false)
        now += 600_000
        PlaybackBus.playing(true)
        now += 30_000
        PlaybackBus.moved("p1", "Cast")
        now += 900_000
        PlaybackBus.closed(990_000, 2_000_000, ended = false, error = null, playbackId = "p1", veraTarget = "Cast")
        assertEquals("paused and on the TV don't count", 90_000L, JSONObject(PlaybackBus.takePendingClose()!!).getLong("veraNativePlayedMs"))
        start("p2")
        PlaybackBus.closed(1, 2, ended = false, error = null, playbackId = "p2")
        assertEquals(0L, JSONObject(PlaybackBus.takePendingClose()!!).getLong("veraNativePlayedMs"))
    }

    @Test
    fun aCastsCloseSaysWhereItPlayed() {
        start("p1")
        PlaybackBus.closed(1, 2, ended = false, error = null, playbackId = "p1", veraTarget = "Cast")
        assertEquals("Cast", JSONObject(PlaybackBus.takePendingClose()!!).getString("veraTarget"))
        start("p2")
        PlaybackBus.closed(1, 2, ended = false, error = null, playbackId = "p2")
        assertFalse(JSONObject(PlaybackBus.takePendingClose()!!).has("veraTarget"))
    }

    @Test
    fun deferredLaunchRetainsItsCloseWhileBackgroundedAndOtherControlsExpire() {
        start("p1")
        PlaybackBus.dispatchControl(JSONObject().put("cmd", "skips").put("playbackId", "p1").toString())
        PlaybackBus.dispatchControl(closeJson("p1"))
        now += 60_000L

        assertEquals(emptyList<String>(), PlaybackBus.drainControls("")) // an offline player opened meanwhile
        assertTrue(PlaybackBus.takeQueuedClose("p1"))
        assertFalse(PlaybackBus.takeQueuedClose("p1"))
        assertEquals(emptyList<String>(), PlaybackBus.drainControls("p1"))
    }

    @Test
    fun queuedCloseSurvivesQueueCapOverflow() {
        start("p1")
        PlaybackBus.dispatchControl(closeJson("p1"))
        repeat(20) { i ->
            PlaybackBus.dispatchControl(JSONObject().put("cmd", "skips").put("playbackId", "p1").put("n", i).toString())
        }

        assertTrue(PlaybackBus.takeQueuedClose("p1"))
    }

    private class FakeTransitionHost : TransitionHost {
        val launched = mutableListOf<Pair<Int, String>>()
        val dismissed = mutableListOf<Boolean>()
        override fun launchNext(token: Int, json: String) { launched += token to json }
        override fun dismissTransition(seamless: Boolean) { dismissed += seamless }
    }

    @Test
    fun seamlessTransitionHandoffLaunchesFromHolderAndDismissesOnComplete() {
        val cover = FakeCoverPort()
        PlaybackBus.fallbackCover = cover
        val prePlayerTok = PlaybackBus.beginFallbackCover("Finding streams…")!!
        val host = FakeTransitionHost()
        val tok = PlaybackBus.beginTransition(host)
        assertEquals(prePlayerTok + 1, tok)
        assertTrue(PlaybackBus.hasTransition())

        val ep2 = JSONObject().put("playbackId", "p2").put("nextToken", tok).toString()
        assertFalse(PlaybackBus.shouldDropPlay(ep2))
        assertFalse(PlaybackBus.shouldDropPlay(JSONObject().put("nextToken", prePlayerTok).toString()))
        assertTrue(PlaybackBus.shouldDropPlay(JSONObject().put("nextToken", tok + 1).toString()))

        assertTrue(PlaybackBus.handoffToNext(ep2))
        assertFalse(PlaybackBus.hasTransition())
        assertEquals(listOf(tok to ep2), host.launched)
        assertEquals(emptyList<Boolean>(), host.dismissed)

        PlaybackBus.completeHandoff(tok + 1)
        assertEquals(emptyList<Boolean>(), host.dismissed)
        PlaybackBus.completeHandoff(tok)
        assertEquals(listOf(true), host.dismissed)

        // Calling completeHandoff again is a no-op
        PlaybackBus.completeHandoff(tok)
        assertEquals(listOf(true), host.dismissed)
    }

    @Test
    fun cancelTransitionNotifiesListenerAndDropsLatePlay() {
        val cancelled = mutableListOf<Int>()
        PlaybackBus.listener = object : PlaybackBus.Listener {
            override fun onProgress(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double, seek: Boolean) {}
            override fun onClosed() {}
            override fun onPartyTick(positionMs: Long, durationMs: Long, paused: Boolean, buffering: Boolean, rate: Float, playbackId: String) {}
            override fun onPartyLeave() {}
            override fun onCancelNext(nextToken: Int) { cancelled += nextToken }
        }
        val host = FakeTransitionHost()
        val tok = PlaybackBus.beginTransition(host)
        assertFalse(PlaybackBus.cancelTransition(tok + 99))
        assertTrue(PlaybackBus.cancelTransition(tok))
        assertEquals(listOf(tok), cancelled)
        assertFalse(PlaybackBus.hasTransition())

        val latePlay = JSONObject().put("playbackId", "p2").put("nextToken", tok).toString()
        assertTrue(PlaybackBus.shouldDropPlay(latePlay))
        assertFalse(PlaybackBus.handoffToNext(latePlay))
    }

    @Test
    fun endTransitionRespectsTokenAndDismissesNonSeamlessly() {
        val host = FakeTransitionHost()
        val tok = PlaybackBus.beginTransition(host)

        // Mismatched token must not dismiss active transition
        PlaybackBus.endTransition(0)
        PlaybackBus.endTransition(tok + 5)
        assertTrue(PlaybackBus.hasTransition())
        assertEquals(emptyList<Boolean>(), host.dismissed)

        // Matching token dismisses with seamless = false
        PlaybackBus.endTransition(tok)
        assertFalse(PlaybackBus.hasTransition())
        assertEquals(listOf(false), host.dismissed)
    }

    @Test
    fun detachTransitionCancelsPendingAndClearsSwitchLabelOnClose() {
        val cancelled = mutableListOf<Int>()
        PlaybackBus.listener = object : PlaybackBus.Listener {
            override fun onProgress(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double, seek: Boolean) {}
            override fun onClosed() {}
            override fun onPartyTick(positionMs: Long, durationMs: Long, paused: Boolean, buffering: Boolean, rate: Float, playbackId: String) {}
            override fun onPartyLeave() {}
            override fun onCancelNext(nextToken: Int) { cancelled += nextToken }
        }
        val host = FakeTransitionHost()
        val tok = PlaybackBus.beginTransition(host)
        PlaybackBus.detachTransition(host)
        assertEquals(listOf(tok), cancelled)
        assertFalse(PlaybackBus.hasTransition())

        val host2 = FakeTransitionHost()
        val tok2 = PlaybackBus.beginTransition(host2)
        PlaybackBus.abortTransition(tok2)
        assertFalse(PlaybackBus.hasTransition())
        assertEquals(listOf(tok), cancelled)
        assertEquals(emptyList<Boolean>(), host2.dismissed)

        start("p1")
        PlaybackBus.veraSwitch = "#/player/switch"
        PlaybackBus.veraSwitchLabel = "1080p"
        PlaybackBus.veraSwitchMaxMbps = 7.5
        PlaybackBus.veraSwitchSlowStart = true
        PlaybackBus.closed(1000L, 10000L, ended = false, error = null, playbackId = "p1")
        val told = JSONObject(PlaybackBus.takePendingClose()!!)
        assertEquals("#/player/switch", told.getString("veraSwitch"))
        assertEquals(7.5, told.getDouble("veraSwitchMaxMbps"), 0.0)
        assertTrue(told.getBoolean("veraSwitchSlowStart"))
        // (they belong to that switch alone: the next close, or a pick from the Quality menu, has neither)
        start("p2")
        PlaybackBus.veraSwitch = "#/player/own"
        PlaybackBus.closed(1000L, 10000L, ended = false, error = null, playbackId = "p2")
        val own = JSONObject(PlaybackBus.takePendingClose()!!)
        assertFalse(own.has("veraSwitchMaxMbps"))
        assertFalse(own.has("veraSwitchSlowStart"))
        assertEquals(null, PlaybackBus.veraSwitch)
        assertEquals(null, PlaybackBus.veraSwitchLabel)
    }

    @Test
    fun staleHandoffCannotLaunchOrReleaseAnotherCover() {
        val first = FakeTransitionHost()
        val firstToken = PlaybackBus.beginTransition(first)
        val firstJson = JSONObject().put("nextToken", firstToken).toString()
        val second = FakeTransitionHost()
        val secondToken = PlaybackBus.beginTransition(second)
        val secondJson = JSONObject().put("nextToken", secondToken).toString()

        assertFalse(PlaybackBus.handoffToNext(firstJson))
        assertTrue(PlaybackBus.handoffToNext(secondJson))
        assertEquals(listOf(secondToken to secondJson), second.launched)
        PlaybackBus.completeHandoff(firstToken)
        assertTrue(second.dismissed.isEmpty())
        PlaybackBus.completeHandoff(secondToken)
        assertEquals(listOf(true), second.dismissed)
    }

    @Test
    fun aReplacementThatRetriesBeforeDrawingDoesNotExposeEitherOutgoingWindow() {
        val first = FakeTransitionHost()
        val firstToken = PlaybackBus.beginTransition(first)
        assertTrue(PlaybackBus.handoffToNext(JSONObject().put("nextToken", firstToken).toString()))
        assertFalse(PlaybackBus.handoffRegistered(firstToken))
        PlaybackBus.registerHandoff(firstToken)

        val second = FakeTransitionHost()
        val secondToken = PlaybackBus.beginTransition(second)
        assertTrue(PlaybackBus.handoffToNext(JSONObject().put("nextToken", secondToken).toString()))
        assertTrue(PlaybackBus.handoffRegistered(firstToken))
        assertTrue(first.dismissed.isEmpty())
        assertTrue(second.dismissed.isEmpty())

        PlaybackBus.completeHandoff(firstToken)
        assertEquals(listOf(true), first.dismissed)
        assertTrue(second.dismissed.isEmpty())
        PlaybackBus.completeHandoff(secondToken)
        assertEquals(listOf(true), second.dismissed)
    }

    @Test
    fun destroyedHolderIsForgottenEvenAfterIncomingActivityRegistered() {
        val host = FakeTransitionHost()
        val token = PlaybackBus.beginTransition(host)
        assertTrue(PlaybackBus.handoffToNext(JSONObject().put("nextToken", token).toString()))
        PlaybackBus.registerHandoff(token)
        assertTrue(PlaybackBus.handoffRegistered(token))

        PlaybackBus.detachTransition(host)

        assertFalse(PlaybackBus.handoffRegistered(token))
        PlaybackBus.completeHandoff(token)
        assertTrue(host.dismissed.isEmpty())
    }

    @Test
    fun closingReportsWhetherTheOwnedPlaybackActuallyClosed() {
        assertFalse(PlaybackBus.closed(0, 0, false, null, playbackId = ""))
        start("p2")
        assertFalse(PlaybackBus.closed(0, 0, false, null, playbackId = "p1"))
        assertTrue(PlaybackBus.ownsPlayback("p2"))
        assertTrue(PlaybackBus.closed(0, 0, false, null, playbackId = "p2"))
        assertFalse(PlaybackBus.closed(0, 0, false, null, playbackId = "p2"))
    }

    @Test
    fun pendingCloseKeepsStreamChoiceAndExplicitZeroForPageRestore() {
        PlaybackBus.started(JSONObject().put("playbackId", "manual").put("veraManual", true).put("startMs", 0).put("veraFromZero", true).toString())
        assertTrue(PlaybackBus.closed(0, 0, false, "decoder", playbackId = "manual"))
        val close = JSONObject(requireNotNull(PlaybackBus.takePendingClose()))
        assertTrue(close.getBoolean("veraManual"))
        assertEquals(0L, close.getLong("startMs"))
        assertTrue(close.getBoolean("veraFromZero"))

        PlaybackBus.started(JSONObject().put("playbackId", "legacy").toString())
        assertTrue(PlaybackBus.closed(0, 0, false, "decoder", playbackId = "legacy"))
        val legacy = JSONObject(requireNotNull(PlaybackBus.takePendingClose()))
        assertFalse(legacy.has("veraManual"))
        assertFalse(legacy.has("startMs"))
        assertFalse(legacy.has("veraFromZero"))
    }

    @Test
    fun aCloseTellsTheLanguageHeardOnlyWhenItIsKnown() {
        start("p1")
        assertTrue(PlaybackBus.closed(60_000, 100_000, false, null, playbackId = "p1", veraHeard = "French"))
        assertEquals("French", JSONObject(requireNotNull(PlaybackBus.takePendingClose())).getString("veraHeard"))
        for (unknown in listOf(null, "")) {
            start("p2")
            assertTrue(PlaybackBus.closed(60_000, 100_000, false, null, playbackId = "p2", veraHeard = unknown))
            assertFalse(JSONObject(requireNotNull(PlaybackBus.takePendingClose())).has("veraHeard"))
        }
    }

    @Test
    fun onProgressForwardsExplicitSeekFlagAndDefaultsToFalse() {
        val seen = mutableListOf<Pair<Long, Boolean>>()
        PlaybackBus.listener = object : PlaybackBus.Listener {
            override fun onProgress(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double, seek: Boolean) {
                seen += positionMs to seek
            }
            override fun onClosed() {}
            override fun onPartyTick(positionMs: Long, durationMs: Long, paused: Boolean, buffering: Boolean, rate: Float, playbackId: String) {}
            override fun onPartyLeave() {}
        }
        PlaybackBus.listener?.onProgress(5_000L, 60_000L, false, "p1")
        PlaybackBus.listener?.onProgress(15_000L, 60_000L, false, "p1", 50.0, true)
        assertEquals(listOf(5_000L to false, 15_000L to true), seen)
    }

    @Test
    fun stalledTransitionFallsBackToMainActivityWithSameToken() {
        val cover = FakeCoverPort()
        PlaybackBus.fallbackCover = cover
        val awakeEvents = mutableListOf<Boolean>()
        val cancelled = mutableListOf<Int>()
        PlaybackBus.listener = object : PlaybackBus.Listener {
            override fun onProgress(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double, seek: Boolean) {}
            override fun onClosed() {}
            override fun onPartyTick(positionMs: Long, durationMs: Long, paused: Boolean, buffering: Boolean, rate: Float, playbackId: String) {}
            override fun onPartyLeave() {}
            override fun onCancelNext(nextToken: Int) { cancelled += nextToken }
            override fun onTransitionAwake(awake: Boolean) { awakeEvents += awake }
        }
        val host = FakeTransitionHost()
        val tok = PlaybackBus.beginTransition(host, label = "Starting Episode 2…")
        assertTrue(PlaybackBus.isTransitionAwake())
        assertEquals(listOf(true), awakeEvents)

        // Cover times out and hands off to MainActivity + Phone cover with the SAME token (zero translation).
        assertTrue(PlaybackBus.fallbackTransition(tok))
        assertFalse(PlaybackBus.hasTransition())
        assertFalse(PlaybackBus.hasActiveCover())
        assertFalse(PlaybackBus.isTransitionAwake())
        assertEquals(listOf(true, false), awakeEvents)
        assertEquals(emptyList<Int>(), cancelled)
        assertEquals(listOf(Triple(tok, "Starting Episode 2…", true)), cover.shown)
        assertEquals(listOf(true), host.dismissed)
        assertTrue(PlaybackBus.ownsTransition(tok))

        val ep2 = JSONObject().put("playbackId", "p2").put("nextToken", tok).toString()
        assertFalse(PlaybackBus.shouldDropPlay(ep2))
        assertTrue(PlaybackBus.shouldDropPlay(JSONObject().put("nextToken", tok + 1).toString()))
        assertTrue(PlaybackBus.isFallbackCurrent(tok))
        assertEquals(tok, PlaybackBus.consumeFallbackForPlay(tok))
        // After consumption, a duplicate late play with the old token is dropped even while cover waits for first draw.
        assertTrue(PlaybackBus.shouldDropPlay(ep2))
    }

    @Test
    fun fallbackTransitionExpiresAndBackOnPhoneCoverCancelsSameToken() {
        val cover = FakeCoverPort()
        PlaybackBus.fallbackCover = cover
        val cancelled = mutableListOf<Int>()
        val fbCancelled = mutableListOf<Int>()
        PlaybackBus.listener = object : PlaybackBus.Listener {
            override fun onProgress(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double, seek: Boolean) {}
            override fun onClosed() {}
            override fun onPartyTick(positionMs: Long, durationMs: Long, paused: Boolean, buffering: Boolean, rate: Float, playbackId: String) {}
            override fun onPartyLeave() {}
            override fun onCancelNext(nextToken: Int) { cancelled += nextToken }
            override fun onFallbackCancelled(token: Int) { fbCancelled += token }
        }
        val host = FakeTransitionHost()
        val tok1 = PlaybackBus.beginTransition(host)
        assertTrue(PlaybackBus.fallbackTransition(tok1))
        assertTrue(PlaybackBus.cancelActiveFallbackOrCover())
        assertEquals(listOf(tok1), cancelled)
        assertEquals(listOf(tok1), fbCancelled)
        assertTrue(PlaybackBus.shouldDropPlay(JSONObject().put("nextToken", tok1).toString()))

        val tok2 = PlaybackBus.beginTransition(host)
        assertTrue(PlaybackBus.fallbackTransition(tok2))
        now += PlaybackBus.FALLBACK_EXPIRE_MS
        assertFalse(PlaybackBus.ownsTransition(tok2))
        assertTrue(PlaybackBus.shouldDropPlay(JSONObject().put("nextToken", tok2).toString()))
        assertTrue(PlaybackBus.hasFallback(tok2)) // The expiry callback still owns cleanup.
        assertFalse(PlaybackBus.cancelFallback(tok1))
        assertTrue(PlaybackBus.cancelFallback(tok2))
    }

    @Test
    fun stalledDeferredLaunchFallsBackToMainActivityAndCoversIndependentPlays() {
        val cover = FakeCoverPort()
        PlaybackBus.fallbackCover = cover
        val awakeEvents = mutableListOf<Boolean>()
        val fallbackLaunches = mutableListOf<String>()
        val fbCancelled = mutableListOf<Int>()
        PlaybackBus.listener = object : PlaybackBus.Listener {
            override fun onProgress(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double, seek: Boolean) {}
            override fun onClosed() {}
            override fun onPartyTick(positionMs: Long, durationMs: Long, paused: Boolean, buffering: Boolean, rate: Float, playbackId: String) {}
            override fun onPartyLeave() {}
            override fun onTransitionAwake(awake: Boolean) { awakeEvents += awake }
            override fun onFallbackLaunch(json: String) { fallbackLaunches += json }
            override fun onFallbackCancelled(token: Int) { fbCancelled += token }
        }
        val host = FakeTransitionHost()
        val tok = PlaybackBus.beginTransition(host)
        val ep2 = JSONObject().put("playbackId", "p2").put("nextToken", tok).toString()
        assertTrue(PlaybackBus.handoffToNext(ep2))
        assertTrue(PlaybackBus.hasActiveCover())
        assertTrue(PlaybackBus.isTransitionAwake())

        assertTrue(PlaybackBus.fallbackLaunch(tok, ep2))
        assertFalse(PlaybackBus.registerHandoff(tok))
        assertFalse(PlaybackBus.hasActiveCover())
        assertFalse(PlaybackBus.isTransitionAwake())
        assertEquals(listOf(ep2), fallbackLaunches)
        assertEquals(tok, cover.currentToken)
        assertEquals(tok, PlaybackBus.consumeFallbackForPlay(tok))
        assertEquals(listOf(true, false), awakeEvents)

        // Independent play (nextToken = 0) handed to cover still gets a synthetic cover token on Phone fallback.
        val tok2 = PlaybackBus.beginTransition(host)
        val indep = JSONObject().put("playbackId", "p3").toString()
        assertTrue(PlaybackBus.handoffToNext(indep))
        assertTrue(PlaybackBus.fallbackLaunch(tok2, indep))
        assertTrue(cover.currentToken > tok2)
        assertTrue(PlaybackBus.isFallbackCurrent(0))
        assertTrue(PlaybackBus.cancelActiveFallbackOrCover())
        assertFalse(PlaybackBus.isFallbackCurrent(0))
        assertEquals(listOf(0), fbCancelled)
    }

    @Test
    fun lateAndroidIntentCannotClaimATimedOutOrAlreadyRegisteredHandoff() {
        PlaybackBus.listener = object : PlaybackBus.Listener {
            override fun onProgress(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double, seek: Boolean) {}
            override fun onClosed() {}
            override fun onPartyTick(positionMs: Long, durationMs: Long, paused: Boolean, buffering: Boolean, rate: Float, playbackId: String) {}
            override fun onPartyLeave() {}
        }
        val host = FakeTransitionHost()
        val token = PlaybackBus.beginTransition(host)
        val json = JSONObject().put("nextToken", token).toString()
        assertTrue(PlaybackBus.handoffToNext(json))
        assertTrue(PlaybackBus.fallbackLaunch(token, json)) // Android TV has no phone cover.
        assertTrue(PlaybackBus.isFallbackCurrent(token))
        assertFalse(PlaybackBus.registerHandoff(token))
        assertTrue(PlaybackBus.cancelFallback(token))
        assertFalse(PlaybackBus.isFallbackCurrent(token))

        val nextToken = PlaybackBus.beginTransition(host)
        val nextJson = JSONObject().put("nextToken", nextToken).toString()
        assertTrue(PlaybackBus.handoffToNext(nextJson))
        assertTrue(PlaybackBus.registerHandoff(nextToken))
        assertFalse(PlaybackBus.registerHandoff(nextToken))
        assertFalse(PlaybackBus.fallbackLaunch(nextToken, nextJson))
        assertTrue(PlaybackBus.handoffRegistered(nextToken))
    }

    @Test
    fun dismissAllTransitionsClearsLingeringCoversWithoutParking() {
        val cancelled = mutableListOf<Int>()
        val awakeEvents = mutableListOf<Boolean>()
        PlaybackBus.listener = object : PlaybackBus.Listener {
            override fun onProgress(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double, seek: Boolean) {}
            override fun onClosed() {}
            override fun onPartyTick(positionMs: Long, durationMs: Long, paused: Boolean, buffering: Boolean, rate: Float, playbackId: String) {}
            override fun onPartyLeave() {}
            override fun onCancelNext(nextToken: Int) { cancelled += nextToken }
            override fun onTransitionAwake(awake: Boolean) { awakeEvents += awake }
        }
        val host1 = FakeTransitionHost()
        val tok1 = PlaybackBus.beginTransition(host1)
        val ep2 = JSONObject().put("playbackId", "p2").put("nextToken", tok1).toString()
        assertTrue(PlaybackBus.handoffToNext(ep2))
        // Cover is now in replacingTransitions (handoffToNext for a new independent play returns false).
        val newPlay = JSONObject().put("playbackId", "p3").toString()
        assertFalse(PlaybackBus.handoffToNext(newPlay))
        assertTrue(PlaybackBus.hasActiveCover())

        PlaybackBus.dismissAllTransitions(seamless = true)
        assertFalse(PlaybackBus.hasActiveCover())
        assertFalse(PlaybackBus.isTransitionAwake())
        assertEquals(listOf(true), host1.dismissed)
        assertEquals(emptyList<Int>(), cancelled)
        assertEquals(listOf(true, false), awakeEvents)
    }

    @Test
    fun transitionAwakeFollowsForegroundStateAndRegistration() {
        val awakeEvents = mutableListOf<Boolean>()
        PlaybackBus.listener = object : PlaybackBus.Listener {
            override fun onProgress(positionMs: Long, durationMs: Long, paused: Boolean, playbackId: String, creditsAtSec: Double, seek: Boolean) {}
            override fun onClosed() {}
            override fun onPartyTick(positionMs: Long, durationMs: Long, paused: Boolean, buffering: Boolean, rate: Float, playbackId: String) {}
            override fun onPartyLeave() {}
            override fun onTransitionAwake(awake: Boolean) { awakeEvents += awake }
        }
        val host = FakeTransitionHost()
        val tok = PlaybackBus.beginTransition(host, foreground = false)
        assertFalse(PlaybackBus.isTransitionAwake())
        PlaybackBus.setTransitionForeground(host, true)
        assertTrue(PlaybackBus.isTransitionAwake())
        PlaybackBus.setTransitionForeground(host, false)
        assertFalse(PlaybackBus.isTransitionAwake())
        PlaybackBus.setTransitionForeground(host, true)
        val ep2 = JSONObject().put("playbackId", "p2").put("nextToken", tok).toString()
        assertTrue(PlaybackBus.handoffToNext(ep2))
        assertTrue(PlaybackBus.isTransitionAwake())
        PlaybackBus.registerHandoff(tok)
        assertFalse(PlaybackBus.isTransitionAwake())
        assertEquals(listOf(true, false, true, false), awakeEvents)
    }
}
