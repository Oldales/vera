package com.notdxbi.dxbi.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.playback.CoordinatorClock
import com.notdxbi.dxbi.tv.playback.CoordinatorScheduler
import com.notdxbi.dxbi.tv.playback.FallbackCoverPort
import com.notdxbi.dxbi.tv.playback.PlaybackTransitionCoordinator
import com.notdxbi.dxbi.tv.playback.TransitionHost

/** Pure-JVM deterministic tests for [PlaybackTransitionCoordinator] using a virtual clock and timer queue. */
class PlaybackTransitionCoordinatorTest {

    private class FakeClock(var nowMs: Long = 1_000L) : CoordinatorClock {
        override fun elapsedMs(): Long = nowMs
    }

    private class FakeScheduler(private val clock: FakeClock) : CoordinatorScheduler {
        private data class Entry(val id: String, val fireAtMs: Long, val seq: Long, val action: () -> Unit)

        private var seq = 0L
        private val entries = linkedMapOf<String, Entry>()

        override fun schedule(id: String, delayMs: Long, action: () -> Unit): CoordinatorScheduler.Cancellable {
            val entry = Entry(id, clock.nowMs + delayMs, ++seq, action)
            entries[id] = entry
            return object : CoordinatorScheduler.Cancellable {
                override fun cancel() {
                    if (entries[id] === entry) entries.remove(id)
                }
            }
        }

        override fun cancel(id: String) {
            entries.remove(id)
        }

        fun hasPending(id: String): Boolean = id in entries

        fun pendingCount(): Int = entries.size

        fun advanceBy(deltaMs: Long) {
            val target = clock.nowMs + deltaMs
            while (true) {
                val next = entries.values
                    .filter { it.fireAtMs <= target }
                    .minWithOrNull(compareBy<Entry> { it.fireAtMs }.thenBy { it.seq })
                    ?: break
                entries.remove(next.id)
                clock.nowMs = next.fireAtMs
                next.action()
            }
            clock.nowMs = target
        }
    }

    private class FakeHost(override val waitsOn: Boolean = false, private val onLaunch: ((Int, String) -> Unit)? = null) : TransitionHost {
        val launched = mutableListOf<Pair<Int, String>>()
        val dismissed = mutableListOf<Boolean>()

        override fun launchNext(token: Int, json: String) {
            launched += token to json
            onLaunch?.invoke(token, json)
        }

        override fun dismissTransition(seamless: Boolean) {
            dismissed += seamless
        }
    }

    private class FakeCoverPort(
        private val enabled: Boolean = true,
        private val onCancel: (Int) -> Unit = {},
    ) : FallbackCoverPort {
        var currentToken = 0
        var currentLabel: String? = null
        val shown = mutableListOf<Triple<Int, String, Boolean>>()
        val dismissed = mutableListOf<Pair<Int, Boolean>>()
        var pageFailedPredicate: ((Int) -> Boolean)? = null

        override fun showCover(token: Int, label: String, instant: Boolean): Boolean {
            if (!enabled) return false
            currentToken = token
            currentLabel = label
            shown += Triple(token, label, instant)
            return true
        }

        override fun ownsCover(token: Int): Boolean = token > 0 && token == currentToken && currentLabel != null

        override fun dismissCover(token: Int, snap: Boolean) {
            if (!ownsCover(token)) return
            if (!snap && pageFailedPredicate?.invoke(token) == true) return
            dismissed += token to snap
            currentToken = 0
            currentLabel = null
        }

        override fun cancelCurrent(): Boolean {
            if (!ownsCover(currentToken)) return false
            val cancelled = currentToken
            currentToken = 0
            currentLabel = null
            onCancel(cancelled)
            return true
        }

        fun simulateUserBack() {
            assertTrue("expected active cover for user Back", cancelCurrent())
        }
    }

    private class FakeCallbacks : PlaybackTransitionCoordinator.Callbacks {
        var listenerPresent = true
        var activePlaybackJson: String? = null
        var activePlaybackId: String? = null
        var activePlayerId: String? = null
        val queuedCloses = mutableSetOf<String>()

        val cancelledTokens = mutableListOf<Int>()
        val shownPlaybacks = mutableListOf<String>()
        val awakeEvents = mutableListOf<Boolean>()
        val fallbackLaunches = mutableListOf<String>()
        val fallbackCancelled = mutableListOf<Int>()
        val abandonedClosed = mutableListOf<Pair<String, Long>>()

        fun startPlayback(pid: String, json: String) {
            activePlaybackId = pid
            activePlaybackJson = json
        }

        override fun hasListener(): Boolean = listenerPresent
        override fun ownsPlayback(playbackId: String): Boolean = activePlaybackId != null && activePlaybackId == playbackId
        override fun isPlaybackActive(json: String): Boolean = activePlaybackJson == json
        override fun isPlayerActive(playbackId: String): Boolean = activePlayerId != null && activePlayerId == playbackId
        override fun takeQueuedClose(playbackId: String): Boolean = queuedCloses.remove(playbackId)
        override fun closeAbandonedPlayback(playbackId: String, startMs: Long) {
            if (ownsPlayback(playbackId)) {
                abandonedClosed += playbackId to startMs
                activePlaybackId = null
                activePlaybackJson = null
            }
        }
        override fun onCancelNext(token: Int) { cancelledTokens += token }
        override fun onPlayerShown(playbackId: String) { shownPlaybacks += playbackId }
        override fun onTransitionAwake(awake: Boolean) { awakeEvents += awake }
        override fun onFallbackLaunch(json: String) { fallbackLaunches += json }
        override fun onFallbackCancelled(token: Int) { fallbackCancelled += token }
    }

    private class Harness(phoneCoverEnabled: Boolean = true) {
        val clock = FakeClock()
        val scheduler = FakeScheduler(clock)
        val callbacks = FakeCallbacks()
        lateinit var coordinator: PlaybackTransitionCoordinator
        val cover = FakeCoverPort(enabled = phoneCoverEnabled) { tok -> coordinator.onFallbackCoverCancelled(tok) }

        init {
            coordinator = PlaybackTransitionCoordinator(
                clock = clock,
                scheduler = scheduler,
                fallbackCover = cover,
                callbacks = callbacks,
                parsePlayToken = { json ->
                    Regex(""""nextToken"\s*:\s*(\d+)""").find(json)?.groupValues?.get(1)?.toIntOrNull() ?: 0
                },
            )
        }
    }

    private fun jsonFor(pid: String, nextToken: Int = 0, startMs: Long = 0L): String =
        """{"playbackId":"$pid","nextToken":$nextToken,"startMs":$startMs}"""

    @Test
    fun unifiedMonotonicTokenSpaceSharedByPrePlayerCoverAndInPlayerTransition() {
        val h = Harness()
        val t1 = h.coordinator.beginFallbackCover("Finding streams…", instant = false)!!
        assertEquals(1, t1)
        assertFalse(h.coordinator.shouldDropPlay(t1))
        assertFalse(h.coordinator.isCoverCancelled(t1))

        val host = FakeHost()
        val t2 = h.coordinator.beginTransition(host, label = "Starting Episode 2…")
        assertEquals(2, t2)
        assertFalse(h.coordinator.shouldDropPlay(t1))
        assertFalse(h.coordinator.shouldDropPlay(t2))
        assertTrue(h.coordinator.shouldDropPlay(3))

        // Cancelling the pre-player cover drops t1 without disturbing t2.
        h.cover.simulateUserBack()
        assertTrue(h.coordinator.shouldDropPlay(t1))
        assertTrue(h.coordinator.isCoverCancelled(t1))
        assertFalse(h.coordinator.shouldDropPlay(t2))
        assertEquals(listOf(t1), h.callbacks.cancelledTokens)
    }

    @Test
    fun happyPathInPlayerHandoffFirstDrawDismissesCoverAndCancelsTimers() {
        val h = Harness()
        val host = FakeHost()
        val watchKey = Any()

        val tok = h.coordinator.beginTransition(host, label = "Starting Ep 2…")
        assertTrue(h.coordinator.isTransitionAwake())
        assertEquals(1, h.scheduler.pendingCount())

        val ep2 = jsonFor("p2", nextToken = tok)
        h.callbacks.startPlayback("p2", ep2)
        assertTrue(h.coordinator.handoffToNext(ep2, playToken = tok, playbackId = "p2"))
        assertEquals(listOf(tok to ep2), host.launched)
        assertEquals(0, h.scheduler.pendingCount())

        h.coordinator.onHandoffLaunchStarted(tok)
        assertEquals(1, h.scheduler.pendingCount())
        assertTrue(h.coordinator.registerHandoff(tok))
        assertFalse(h.coordinator.isTransitionAwake())

        var firstDrawTimedOut = false
        h.coordinator.armFirstDrawTimeout(watchKey, { true }) { firstDrawTimedOut = true }
        h.coordinator.onPlayerShown(watchKey, incomingHandoffToken = tok, startingToken = tok, playbackId = "p2")

        assertEquals(listOf(true), host.dismissed)
        assertEquals(listOf("p2"), h.callbacks.shownPlaybacks)
        assertEquals(0, h.scheduler.pendingCount())
        h.scheduler.advanceBy(30_000L)
        assertFalse(firstDrawTimedOut)
    }

    /** Vera: a cast shows the look itself. After 10 s it goes on without the phone's cover, and its end reaches the cast. */
    @Test
    fun aHostThatWaitsOnHearsHowALongLookEnds() {
        val ways = listOf<(Harness, Int) -> Unit>(
            { h, tok -> h.coordinator.endTransition(tok) },
            { h, _ -> h.scheduler.advanceBy(60_000L) },
            { h, tok -> h.coordinator.cancelFallback(tok) },
            { h, _ -> h.coordinator.pageGone() },
        )
        for ((i, end) in ways.withIndex()) {
            val h = Harness()
            val host = FakeHost(waitsOn = true)
            val tok = h.coordinator.beginTransition(host, label = "Next…")
            h.scheduler.advanceBy(10_000L)
            assertEquals(listOf(true), host.dismissed)
            assertTrue("no cover on the phone", h.cover.shown.isEmpty())
            assertTrue("a stream that comes now is still wanted", h.coordinator.ownsToken(tok))
            assertTrue("the page looks on in the background", h.coordinator.isTransitionAwake())
            assertFalse("Back in the app is about the app", h.coordinator.cancelActiveFallbackOrCover())
            assertTrue(h.coordinator.hasFallback(tok))
            end(h, tok)
            assertEquals("$i", listOf(true, false), host.dismissed)
            assertFalse(h.coordinator.hasFallback(tok))
            assertFalse("$i", h.coordinator.isTransitionAwake())
        }
    }

    @Test
    fun aLateStreamForAHostThatWaitsOnIsPlayedOnce() {
        val h = Harness()
        val host = FakeHost(waitsOn = true)
        val tok = h.coordinator.beginTransition(host)
        h.scheduler.advanceBy(12_000L)
        h.coordinator.consumeFallbackForPlay(tok)
        assertTrue(h.coordinator.shouldDropPlay(tok))
        assertFalse(h.coordinator.isTransitionAwake())
        h.scheduler.advanceBy(60_000L)
        assertEquals("not a failure", listOf(true), host.dismissed)
        assertTrue(h.callbacks.fallbackCancelled.isEmpty())
    }

    @Test
    fun focusLossDeferralResumesWithin4sWithoutFallingBack() {
        val h = Harness()
        val host = FakeHost()
        val tok = h.coordinator.beginTransition(host)
        val ep2 = jsonFor("p2", nextToken = tok)
        h.callbacks.startPlayback("p2", ep2)
        assertTrue(h.coordinator.handoffToNext(ep2, playToken = tok, playbackId = "p2"))

        // Multiple resume/focus callbacks only arm the 4 s defer deadline once.
        h.coordinator.onHandoffDeferred(tok)
        h.scheduler.advanceBy(2_000L)
        h.coordinator.onHandoffDeferred(tok)
        h.scheduler.advanceBy(1_500L)
        assertTrue(h.callbacks.fallbackLaunches.isEmpty())

        // Focus returns at 3.5 s: launch starts and replaces the defer timer with the 5 s launch timer.
        h.coordinator.onHandoffLaunchStarted(tok)
        h.scheduler.advanceBy(2_000L)
        assertTrue(h.callbacks.fallbackLaunches.isEmpty())
        assertTrue(h.coordinator.registerHandoff(tok))
        h.coordinator.completeHandoff(tok)
        assertEquals(listOf(true), host.dismissed)
        assertEquals(0, h.scheduler.pendingCount())
    }

    @Test
    fun focusLossDeferralExpiresAt4sFallsBackWithSameTokenAndDismissesOnPlayerShown() {
        val h = Harness()
        val host = FakeHost()
        val watchKey = Any()
        val tok = h.coordinator.beginTransition(host, label = "Switching to 1080p…")
        val ep2 = jsonFor("p2", nextToken = tok)
        h.callbacks.startPlayback("p2", ep2)
        assertTrue(h.coordinator.handoffToNext(ep2, playToken = tok, playbackId = "p2"))

        h.coordinator.onHandoffDeferred(tok)
        h.scheduler.advanceBy(PlaybackTransitionCoordinator.LAUNCH_DEFER_TIMEOUT_MS)

        // Fallback cover reuses the exact same token (no translation table).
        assertEquals(listOf(Triple(tok, "Switching to 1080p…", true)), h.cover.shown)
        assertEquals(listOf(true), host.dismissed)
        assertEquals(listOf(ep2), h.callbacks.fallbackLaunches)
        assertTrue(h.coordinator.isFallbackCurrent(tok))
        assertFalse(h.coordinator.registerHandoff(tok))

        // MainActivity consumes fallback and launches PlayerActivity; first draw snaps cover away.
        val startingToken = h.coordinator.consumeFallbackForPlay(tok)
        assertEquals(tok, startingToken)
        assertFalse(h.coordinator.isCoverCancelled(startingToken))
        assertTrue(h.coordinator.shouldDropPlay(tok)) // duplicate late play is dropped

        h.coordinator.onPlayerShown(watchKey, incomingHandoffToken = 0, startingToken = startingToken, playbackId = "p2")
        assertEquals(listOf(tok to true), h.cover.dismissed)
        assertEquals(listOf("p2"), h.callbacks.shownPlaybacks)
        assertEquals(0, h.scheduler.pendingCount())
    }

    @Test
    fun pipFallbackCoverLaunchesAndCancelsCleanly() {
        val h = Harness()
        val watchKey = Any()
        val pipToken = h.coordinator.beginFallbackCover("Starting Episode 3…", instant = true)
        assertNotNull(pipToken)
        assertFalse(h.coordinator.shouldDropPlay(pipToken!!))
        assertFalse(h.coordinator.isCoverCancelled(pipToken))

        // Happy path: player draws first frame and snaps the PiP fallback cover away.
        val ep3 = jsonFor("p3", nextToken = pipToken)
        h.callbacks.startPlayback("p3", ep3)
        h.coordinator.onPlayerShown(watchKey, incomingHandoffToken = 0, startingToken = pipToken, playbackId = "p3")
        assertEquals(listOf(pipToken to true), h.cover.dismissed)
        assertEquals(listOf("p3"), h.callbacks.shownPlaybacks)

        // Cancel path: Back on PiP fallback cover cancels JS and marks cover cancelled for in-flight intents.
        val pipToken2 = h.coordinator.beginFallbackCover("Starting Episode 4…", instant = true)!!
        h.cover.simulateUserBack()
        assertEquals(listOf(pipToken2), h.callbacks.cancelledTokens)
        assertTrue(h.coordinator.isCoverCancelled(pipToken2))
        assertTrue(h.coordinator.shouldDropPlay(pipToken2))
    }

    @Test
    fun transitionWaitTimeout10sFallsBackAndExpiresAt25s() {
        val h = Harness()
        val host = FakeHost()
        val tok = h.coordinator.beginTransition(host, label = "Trying another stream…")

        // Still waiting at 9.999 s
        h.scheduler.advanceBy(PlaybackTransitionCoordinator.TRANSITION_WAIT_TIMEOUT_MS - 1)
        assertTrue(h.coordinator.hasTransition())
        assertTrue(h.cover.shown.isEmpty())

        // At 10 s: falls back to MainActivity + Phone cover without cancelling JS.
        h.scheduler.advanceBy(1)
        assertFalse(h.coordinator.hasTransition())
        assertTrue(h.callbacks.cancelledTokens.isEmpty())
        assertEquals(listOf(Triple(tok, "Trying another stream…", true)), h.cover.shown)
        assertEquals(listOf(true), host.dismissed)
        assertTrue(h.coordinator.isFallbackCurrent(tok))

        // At +24.999 s: still current
        h.scheduler.advanceBy(PlaybackTransitionCoordinator.FALLBACK_EXPIRE_MS - 1)
        assertTrue(h.coordinator.isFallbackCurrent(tok))
        assertTrue(h.callbacks.cancelledTokens.isEmpty())

        // At +25 s: fallback expiry fires, dismisses cover, cancels JS, and drops late plays.
        h.scheduler.advanceBy(1)
        assertFalse(h.coordinator.isFallbackCurrent(tok))
        assertTrue(h.coordinator.shouldDropPlay(tok))
        assertEquals(listOf(tok), h.callbacks.cancelledTokens)
        assertEquals(listOf(tok), h.callbacks.fallbackCancelled)
        assertEquals(listOf(tok to false), h.cover.dismissed)
        assertEquals(0, h.scheduler.pendingCount())
    }

    @Test
    fun handoffLaunchTimeout5sFallsBackIfUnregisteredAndGrants5sGraceIfRegistered() {
        // Case 1: unregistered after 5 s -> falls back to MainActivity
        val h1 = Harness()
        val host1 = FakeHost()
        val t1 = h1.coordinator.beginTransition(host1)
        val ep1 = jsonFor("p1", nextToken = t1)
        h1.callbacks.startPlayback("p1", ep1)
        assertTrue(h1.coordinator.handoffToNext(ep1, playToken = t1, playbackId = "p1"))
        h1.coordinator.onHandoffLaunchStarted(t1)
        h1.scheduler.advanceBy(PlaybackTransitionCoordinator.HANDOFF_LAUNCH_TIMEOUT_MS)
        assertEquals(listOf(ep1), h1.callbacks.fallbackLaunches)
        assertEquals(listOf(true), host1.dismissed)

        // Case 2: registered before 5 s -> gets 1x 5 s grace -> safety ceiling at 10 s dismisses cover only
        val h2 = Harness()
        val host2 = FakeHost()
        val t2 = h2.coordinator.beginTransition(host2)
        val ep2 = jsonFor("p2", nextToken = t2)
        h2.callbacks.startPlayback("p2", ep2)
        assertTrue(h2.coordinator.handoffToNext(ep2, playToken = t2, playbackId = "p2"))
        h2.coordinator.onHandoffLaunchStarted(t2)
        h2.scheduler.advanceBy(1_000L)
        assertTrue(h2.coordinator.registerHandoff(t2))

        // At 5 s: grace armed, cover still alive
        h2.scheduler.advanceBy(PlaybackTransitionCoordinator.HANDOFF_LAUNCH_TIMEOUT_MS - 1_000L)
        assertTrue(host2.dismissed.isEmpty())
        assertTrue(h2.callbacks.fallbackLaunches.isEmpty())

        // At 10 s: safety ceiling dismisses only this cover seamlessly without cancelling or closing playback.
        h2.scheduler.advanceBy(PlaybackTransitionCoordinator.HANDOFF_LAUNCH_TIMEOUT_MS)
        assertEquals(listOf(true), host2.dismissed)
        assertTrue(h2.callbacks.fallbackLaunches.isEmpty())
        assertTrue(h2.callbacks.abandonedClosed.isEmpty())
        assertEquals(0, h2.scheduler.pendingCount())
    }

    @Test
    fun mainLaunchTimeout10sFiresWhenUnregisteredAndCancelsWhenPlayerRegisters() {
        val h = Harness()
        val tok1 = h.coordinator.beginFallbackCover("Starting…")!!
        val json1 = jsonFor("p1", nextToken = tok1)
        h.callbacks.startPlayback("p1", json1)
        var timedOut1 = false
        h.coordinator.armMainLaunchTimeout("p1", json1, tok1) { timedOut1 = true }

        h.scheduler.advanceBy(PlaybackTransitionCoordinator.MAIN_LAUNCH_TIMEOUT_MS - 1)
        assertFalse(timedOut1)
        h.scheduler.advanceBy(1)
        assertTrue(timedOut1)
        assertEquals(listOf(tok1 to false), h.cover.dismissed)

        // Second launch: PlayerActivity registers at 2 s -> timer cancelled, never fires.
        val tok2 = h.coordinator.beginFallbackCover("Starting 2…")!!
        val json2 = jsonFor("p2", nextToken = tok2)
        h.callbacks.startPlayback("p2", json2)
        var timedOut2 = false
        h.coordinator.armMainLaunchTimeout("p2", json2, tok2) { timedOut2 = true }
        h.scheduler.advanceBy(2_000L)
        h.callbacks.activePlayerId = "p2"
        h.coordinator.onPlayerRegistered("p2")
        h.scheduler.advanceBy(20_000L)
        assertFalse(timedOut2)
        assertTrue(h.cover.ownsCover(tok2))
    }

    @Test
    fun firstDrawTimeout5sRespectsPauseAndIsolatesOverlappingPlayers() {
        val h = Harness()
        val player1 = Any()
        val player2 = Any()
        var p1Timeout = 0
        var p2Timeout = 0

        h.coordinator.armFirstDrawTimeout(player1, { true }) { p1Timeout++ }
        h.scheduler.advanceBy(2_000L)
        h.coordinator.armFirstDrawTimeout(player2, { true }) { p2Timeout++ }

        // Pause player1 at 2 s: player1 never fires, player2 fires at 7 s (5 s after arming).
        h.coordinator.pauseFirstDrawTimeout(player1)
        h.scheduler.advanceBy(4_999L)
        assertEquals(0, p1Timeout)
        assertEquals(0, p2Timeout)

        h.scheduler.advanceBy(1)
        assertEquals(0, p1Timeout)
        assertEquals(1, p2Timeout)
    }

    @Test
    fun pageGonePreservesRegisteredHandoffAndDismissesUnregisteredCovers() {
        val h = Harness()
        val hostRegistered = FakeHost()
        val tok1 = h.coordinator.beginTransition(hostRegistered)
        val ep1 = jsonFor("p1", nextToken = tok1, startMs = 100L)
        h.callbacks.startPlayback("p1", ep1)
        assertTrue(h.coordinator.handoffToNext(ep1, playToken = tok1, playbackId = "p1", startMs = 100L))
        assertTrue(h.coordinator.registerHandoff(tok1))

        val hostUnregistered = FakeHost()
        val tok2 = h.coordinator.beginTransition(hostUnregistered)
        val ep2 = jsonFor("p2", nextToken = tok2, startMs = 200L)
        h.callbacks.startPlayback("p2", ep2)
        assertTrue(h.coordinator.handoffToNext(ep2, playToken = tok2, playbackId = "p2", startMs = 200L))
        assertTrue(h.coordinator.isTransitionAwake())

        // WebView renderer crash / MainActivity recreate
        h.coordinator.pageGone()

        assertFalse(h.coordinator.isTransitionAwake())
        assertTrue(h.coordinator.handoffRegistered(tok1))
        assertTrue(hostRegistered.dismissed.isEmpty())
        assertEquals(listOf(false), hostUnregistered.dismissed)
        assertEquals(listOf("p2" to 200L), h.callbacks.abandonedClosed)

        // Registered incoming PlayerActivity completes handoff cleanly after recreate.
        h.coordinator.completeHandoff(tok1)
        assertEquals(listOf(true), hostRegistered.dismissed)
    }

    @Test
    fun veraSavedPageFailedPreservesCoverOnDismissUntilPlayerShownSnapsIt() {
        val h = Harness()
        val savedTok = h.coordinator.beginFallbackCover("Starting your download", instant = false)!!
        h.cover.pageFailedPredicate = { it == savedTok }

        // Page calls veraNextEnd -> dismissCover(snap = false) keeps cover visible for offline fallback.
        h.coordinator.endTransition(savedTok)
        assertTrue(h.cover.ownsCover(savedTok))
        assertFalse(h.coordinator.isCoverCancelled(savedTok))
        assertTrue(h.cover.dismissed.isEmpty())

        // Offline player opens and draws first frame -> snap = true dismisses cover cleanly.
        h.coordinator.onPlayerShown(Any(), incomingHandoffToken = 0, startingToken = savedTok, playbackId = "")
        assertFalse(h.cover.ownsCover(savedTok))
        assertEquals(listOf(savedTok to true), h.cover.dismissed)
    }

    @Test
    fun tvNoOpCoverPortSupportsFallbackAndBackCancellationWithoutPhoneCover() {
        val h = Harness(phoneCoverEnabled = false)
        val host = FakeHost()
        assertNull(h.coordinator.beginFallbackCover("No cover on TV"))

        val tok = h.coordinator.beginTransition(host)
        h.scheduler.advanceBy(PlaybackTransitionCoordinator.TRANSITION_WAIT_TIMEOUT_MS)
        assertEquals(listOf(false), host.dismissed) // non-seamless on TV (no cover underneath)
        assertTrue(h.coordinator.isFallbackCurrent(tok))
        assertFalse(h.coordinator.isCoverCancelled(tok))

        // TV Back cancels fallback cleanly
        assertTrue(h.coordinator.cancelActiveFallbackOrCover())
        assertFalse(h.coordinator.isFallbackCurrent(tok))
        assertEquals(listOf(tok), h.callbacks.cancelledTokens)
        assertEquals(listOf(tok), h.callbacks.fallbackCancelled)
    }

    @Test
    fun lockFreeCallbacksAllowReEntrantCallsDuringLaunchNextAndCancel() {
        val h = Harness()
        lateinit var host: FakeHost
        host = FakeHost(onLaunch = { tok, _ ->
            // Re-enter coordinator synchronously from inside launchNext (just like PlayerActivity.launchNextWhenVisible)
            h.coordinator.onHandoffDeferred(tok)
        })
        val tok = h.coordinator.beginTransition(host)
        val ep = jsonFor("p1", nextToken = tok)
        h.callbacks.startPlayback("p1", ep)
        assertTrue(h.coordinator.handoffToNext(ep, playToken = tok, playbackId = "p1"))
        assertTrue(h.scheduler.hasPending("${PlaybackTransitionCoordinator.TIMER_TRANSITION_PREFIX}$tok"))
    }
}
