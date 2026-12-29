package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.NetSpeedLearner
import com.notdxbi.dxbi.tv.playback.PlaybackHealthEngine
import com.notdxbi.dxbi.tv.playback.PlaybackState
import com.notdxbi.dxbi.tv.playback.PreparedSwitchOffer
import com.notdxbi.dxbi.tv.playback.VeraNetSample
import com.notdxbi.dxbi.tv.playback.VeraNetSpeedCore
import com.notdxbi.dxbi.tv.playback.VeraQualityChoice
import com.notdxbi.dxbi.tv.playback.VeraRawNetSpeed
import com.notdxbi.dxbi.tv.playback.VeraSlowStart
import com.notdxbi.dxbi.tv.playback.VeraStallVerdict
import com.notdxbi.dxbi.tv.playback.VeraThroughput
import com.notdxbi.dxbi.tv.playback.veraOfferUi
import com.notdxbi.dxbi.tv.playback.veraTenths
import com.notdxbi.dxbi.tv.playback.veraTvDowngradeToast
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VeraPreparedSwitchTest {

    @Test
    fun `peekRaw returns raw speed below 6 Mbps floor and tracks sameHandleInSession`() {
        val core = VeraNetSpeedCore()
        val now = 1_700_000_000_000L
        core.load(mapOf("wifi" to VeraNetSample(veraTenths(2.5), now - 5 * 60_000L)))

        // Immediately after load(), handle was never seen in this session
        val afterLoad = core.peekRaw("wifi", 42L, now)
        assertNotNull(afterLoad)
        assertEquals(2.5, afterLoad!!.mbps, 0.01)
        assertEquals(5 * 60_000L, afterLoad.ageMs)
        assertFalse(afterLoad.sameHandleInSession)

        // Updating/querying with handle 42 marks it observed in this session
        core.budget("wifi", 42L, now)
        val inSession = core.peekRaw("wifi", 42L, now + 1000L)
        assertNotNull(inSession)
        assertTrue(inSession!!.sameHandleInSession)

        // Different handle returns null without mutating samples
        assertNull(core.peekRaw("wifi", 99L, now + 1000L))
        assertNotNull(core.sample("wifi"))
    }

    @Test
    fun `classifyStartup covers known-slow, stale wifi, zero bytes, slow server, loop break, fallback, and timeout`() {
        val emptyFlow = com.notdxbi.dxbi.tv.playback.VeraStartFlow()
        val slowFlow = com.notdxbi.dxbi.tv.playback.VeraStartFlow(flowMs = 3_000L, bestMbps = 3.0, steadyMs = 2_000L, steadyMbps = 3.0)
        val fastFlow = com.notdxbi.dxbi.tv.playback.VeraStartFlow(flowMs = 2_000L, bestMbps = 20.0, steadyMs = 1_000L, steadyMbps = 20.0)

        // Fresh known-slow (< 0.40 * 25 = 10) at 2 s
        val dKnown = VeraSlowStart.classifyStartup(
            ageMs = 2_000L, started = false, online = true, waiting = false, dismissed = false,
            inPip = false, curtainTimedOut = false, fileMbps = 25.0, flow = emptyFlow,
            known = VeraRawNetSpeed(mbps = 5.0, ageMs = 60_000L, sameHandleInSession = false),
            sourceTries = 0, hasAltSource = true, hasLighter = true, hasFittingLighter = true,
        )
        assertEquals(VeraSlowStart.StartupReason.KNOWN_SLOW, dKnown.reason)
        assertEquals(VeraSlowStart.StartupOfferKind.LIGHTER_FIT, dKnown.kind)

        // Stale post-restart Wi-Fi (2 h old, not seen in session): quiet at 2 s
        val dStale = VeraSlowStart.classifyStartup(
            ageMs = 2_000L, started = false, online = true, waiting = false, dismissed = false,
            inPip = false, curtainTimedOut = false, fileMbps = 25.0, flow = emptyFlow,
            known = VeraRawNetSpeed(mbps = 5.0, ageMs = 2 * 3600_000L, sameHandleInSession = false),
            sourceTries = 0, hasAltSource = true, hasLighter = true, hasFittingLighter = true,
        )
        assertEquals(VeraSlowStart.StartupReason.NONE, dStale.reason)

        // Fresh sample but contradicting fast bytes arrived: quiet at 2 s
        val dFastObs = VeraSlowStart.classifyStartup(
            ageMs = 2_000L, started = false, online = true, waiting = false, dismissed = false,
            inPip = false, curtainTimedOut = false, fileMbps = 25.0, flow = fastFlow,
            known = VeraRawNetSpeed(mbps = 5.0, ageMs = 1_000L, sameHandleInSession = true),
            sourceTries = 0, hasAltSource = true, hasLighter = true, hasFittingLighter = true,
        )
        assertEquals(VeraSlowStart.StartupReason.NONE, dFastObs.reason)

        // Borderline 0.48 * 25 = 12 Mbps: quiet at 2 s
        val dBorder = VeraSlowStart.classifyStartup(
            ageMs = 2_000L, started = false, online = true, waiting = false, dismissed = false,
            inPip = false, curtainTimedOut = false, fileMbps = 25.0, flow = emptyFlow,
            known = VeraRawNetSpeed(mbps = 12.0, ageMs = 1_000L, sameHandleInSession = true),
            sourceTries = 0, hasAltSource = true, hasLighter = true, hasFittingLighter = true,
        )
        assertEquals(VeraSlowStart.StartupReason.NONE, dBorder.reason)

        // Zero bytes: quiet at 5.5 s, fires at 6.0 s
        val dZeroEarly = VeraSlowStart.classifyStartup(
            ageMs = 5_500L, started = false, online = true, waiting = false, dismissed = false,
            inPip = false, curtainTimedOut = false, fileMbps = 25.0, flow = emptyFlow,
            known = null, sourceTries = 0, hasAltSource = true, hasLighter = true, hasFittingLighter = true,
        )
        assertEquals(VeraSlowStart.StartupReason.NONE, dZeroEarly.reason)

        val dZero = VeraSlowStart.classifyStartup(
            ageMs = 6_000L, started = false, online = true, waiting = false, dismissed = false,
            inPip = false, curtainTimedOut = false, fileMbps = 25.0, flow = emptyFlow,
            known = null, sourceTries = 0, hasAltSource = true, hasLighter = true, hasFittingLighter = true,
        )
        assertEquals(VeraSlowStart.StartupReason.ZERO_BYTES, dZero.reason)
        assertEquals(VeraSlowStart.StartupOfferKind.ANOTHER_SOURCE, dZero.kind)

        // Slow server on fast line (LINE_CARRIED): first try offers another source, second try breaks loop to lighter
        val dSlowSrv = VeraSlowStart.classifyStartup(
            ageMs = 5_000L, started = false, online = true, waiting = false, dismissed = false,
            inPip = false, curtainTimedOut = false, fileMbps = 25.0, flow = slowFlow,
            known = VeraRawNetSpeed(mbps = 80.0, ageMs = 1_000L, sameHandleInSession = true),
            sourceTries = 0, hasAltSource = true, hasLighter = true, hasFittingLighter = true,
        )
        assertEquals(VeraSlowStart.StartupReason.SLOW_SERVER, dSlowSrv.reason)
        assertEquals(VeraSlowStart.StartupOfferKind.ANOTHER_SOURCE, dSlowSrv.kind)

        val dLoopBreak = VeraSlowStart.classifyStartup(
            ageMs = 5_000L, started = false, online = true, waiting = false, dismissed = false,
            inPip = false, curtainTimedOut = false, fileMbps = 25.0, flow = slowFlow,
            known = VeraRawNetSpeed(mbps = 80.0, ageMs = 1_000L, sameHandleInSession = true),
            sourceTries = 1, hasAltSource = true, hasLighter = true, hasFittingLighter = true,
        )
        assertEquals(VeraSlowStart.StartupReason.SLOW_START, dLoopBreak.reason)
        assertEquals(VeraSlowStart.StartupOfferKind.LIGHTER_FIT, dLoopBreak.kind)

        // Lightest fallback when nothing fits
        val dFallback = VeraSlowStart.classifyStartup(
            ageMs = 5_000L, started = false, online = true, waiting = false, dismissed = false,
            inPip = false, curtainTimedOut = false, fileMbps = 25.0, flow = slowFlow,
            known = null, sourceTries = 0, hasAltSource = false, hasLighter = true, hasFittingLighter = false,
        )
        assertEquals(VeraSlowStart.StartupOfferKind.LIGHTEST_FALLBACK, dFallback.kind)

        // 40 s timeout hides pill
        val dTimeout = VeraSlowStart.classifyStartup(
            ageMs = 40_000L, started = false, online = true, waiting = false, dismissed = false,
            inPip = false, curtainTimedOut = true, fileMbps = 25.0, flow = emptyFlow,
            known = VeraRawNetSpeed(mbps = 2.0, ageMs = 1_000L, sameHandleInSession = true),
            sourceTries = 0, hasAltSource = true, hasLighter = true, hasFittingLighter = true,
        )
        assertEquals(VeraSlowStart.StartupReason.NONE, dTimeout.reason)
    }

    @Test
    fun `exact wording table matches A2 copy`() {
        val light = VeraQualityChoice("#/player/1080", "1080p", 1080, 8.0, false)
        val tiny = VeraQualityChoice("#/player/720", "720p", 720, 3.0, false)
        val alt = VeraQualityChoice("#/player/alt", "4K", 2160, 25.0, false)

        val fit = veraOfferUi(light, VeraSlowStart.StartupReason.KNOWN_SLOW, lightestFallback = false, sameRes = false)
        assertEquals("Slow connection", fit.headline)
        assertEquals("Switch to 1080p (8 Mbit/s)", fit.text)
        assertEquals("Switching to 1080p…", fit.switchLabel)
        assertTrue(fit.exact)

        val fb = veraOfferUi(tiny, VeraSlowStart.StartupReason.SLOW_START, lightestFallback = true, sameRes = false)
        assertEquals("Lightest available", fb.headline)
        assertEquals("720p (3 Mbit/s), may still pause", fb.text)

        val dead = veraOfferUi(alt, VeraSlowStart.StartupReason.ZERO_BYTES)
        assertEquals("Taking a while", dead.headline)
        assertEquals("Try another source", dead.text)
        assertEquals("Trying another source…", dead.switchLabel)
        assertTrue(dead.isSource && dead.exact)

        val slow = veraOfferUi(alt, VeraSlowStart.StartupReason.SLOW_SERVER)
        assertEquals("Slow source", slow.headline)
        assertEquals("Try another source", slow.text)
        assertTrue(slow.isSource && slow.exact)

        assertEquals("Taking a while · Try another source in Quality", veraTvDowngradeToast(alt, reason = VeraSlowStart.StartupReason.ZERO_BYTES))
        assertEquals("Slow source · Try another source in Quality", veraTvDowngradeToast(alt, reason = VeraSlowStart.StartupReason.SLOW_SERVER))
        assertEquals("Lightest available: 720p (3 Mbit/s), may still pause", veraTvDowngradeToast(tiny, lightestFallback = true))
    }

    @Test
    fun `PlaybackHealthEngine waits for prepareSwitch, ignores dead results, locks shown offer, and clears on first frame`() {
        var now = 0L
        val tp = VeraThroughput()
        val learner = object : NetSpeedLearner {
            override fun recordStall(bucket: String, handle: Long?, stallMbps: Double, fileMbps: Double, lineMbps: Double?) = VeraStallVerdict.COUNTS
            override fun recordHealthy(bucket: String, handle: Long?, downMbps: Double) {}
            override fun recordPlayed(bucket: String, handle: Long?, fileMbps: Double) {}
            override fun peekRaw(bucket: String, handle: Long?) = VeraRawNetSpeed(80.0, 1_000L, true)
        }
        val alt = VeraQualityChoice("#/player/alt", "4K", 2160, 25.0, false)
        val light = VeraQualityChoice("#/player/light", "1080p", 1080, 8.0, false)
        val engine = PlaybackHealthEngine(
            streaming = true,
            throughput = tp,
            qualities = listOf(VeraQualityChoice("#/player/cur", "4K", 2160, 25.0, true)),
            lighter = listOf(light),
            initialFileMbps = 25.0,
            prepareExternal = true,
            learner = learner,
            clock = { now },
        )
        engine.onStarted(true, "wifi", 1L)
        now = 6_000L
        val t1 = engine.onTick(PlaybackHealthEngine.TickInput(PlaybackState.BUFFERING, false, 0L, 0L))
        assertNull(t1.ui.offerUi)
        val prep1 = t1.effects.filterIsInstance<PlaybackHealthEngine.Effect.PrepareSwitch>().single()
        assertEquals("source", prep1.kind)
        assertEquals(VeraSlowStart.StartupReason.ZERO_BYTES, prep1.reason)

        // All alternate sources dead: NO pill shown
        engine.onPrepareSwitchResult(VeraSlowStart.StartupReason.ZERO_BYTES, null, probesDelta = 3)
        val t2 = engine.onTick(PlaybackHealthEngine.TickInput(PlaybackState.BUFFERING, false, 0L, 0L))
        assertNull(t2.ui.offerUi)

        // Now deliver a valid offer directly and confirm it cannot be swapped under the viewer's finger
        engine.onPrepareSwitchResult(
            VeraSlowStart.StartupReason.SLOW_SERVER,
            PreparedSwitchOffer(alt, VeraSlowStart.StartupReason.SLOW_SERVER),
            probesDelta = 1,
        )
        val t3 = engine.onTick(PlaybackHealthEngine.TickInput(PlaybackState.BUFFERING, false, 0L, 0L))
        assertEquals(alt.link, t3.ui.offerUi?.choice?.link)
        engine.onPrepareSwitchResult(
            VeraSlowStart.StartupReason.SLOW_START,
            PreparedSwitchOffer(light, VeraSlowStart.StartupReason.SLOW_START),
            probesDelta = 1,
        )
        val t4 = engine.onTick(PlaybackHealthEngine.TickInput(PlaybackState.BUFFERING, false, 0L, 0L))
        assertEquals(alt.link, t4.ui.offerUi?.choice?.link)

        // 40 s timeout hides it
        val tTimeout = engine.onTick(PlaybackHealthEngine.TickInput(PlaybackState.BUFFERING, false, 0L, 0L, curtainTimedOut = true))
        assertNull(tTimeout.ui.offerUi)

        // First frame auto-clears it
        assertTrue(engine.onFirstFrame())
        val tAfter = engine.onTick(PlaybackHealthEngine.TickInput(PlaybackState.READY, true, 0L, 5_000L))
        assertNull(tAfter.ui.offerUi)
    }

    @Test
    fun `PlaybackBus serializes and clears veraSwitchSource and veraSwitchExact`() {
        PlaybackBus.reset()
        PlaybackBus.clock = { 10_000L }
        try {
            PlaybackBus.started("""{"playbackId":"a2-bus-1"}""")
            PlaybackBus.veraSwitch = "#/player/alt"
            PlaybackBus.veraSwitchLabel = "Trying another source…"
            PlaybackBus.veraSwitchSource = true
            PlaybackBus.veraSwitchExact = true
            assertTrue(PlaybackBus.closed(0L, 60_000L, ended = false, error = null, playbackId = "a2-bus-1"))
            val json = org.json.JSONObject(PlaybackBus.takePendingClose() ?: "{}")
            assertTrue(json.optBoolean("veraSwitchSource"))
            assertTrue(json.optBoolean("veraSwitchExact"))

            PlaybackBus.started("""{"playbackId":"a2-bus-2"}""")
            assertFalse(PlaybackBus.veraSwitchSource)
            assertFalse(PlaybackBus.veraSwitchExact)
        } finally {
            PlaybackBus.reset()
        }
    }
}
