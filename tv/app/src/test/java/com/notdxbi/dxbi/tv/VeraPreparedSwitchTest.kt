package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.NetSpeedLearner
import com.notdxbi.dxbi.tv.playback.PlaybackHealthEngine
import com.notdxbi.dxbi.tv.playback.PlaybackHealthEngine.Effect.PrepareSwitch
import com.notdxbi.dxbi.tv.playback.PlaybackState
import com.notdxbi.dxbi.tv.playback.PreparedSwitchOffer
import com.notdxbi.dxbi.tv.playback.SwitchOfferUi
import com.notdxbi.dxbi.tv.playback.VeraNetSample
import com.notdxbi.dxbi.tv.playback.VeraNetSpeedCore
import com.notdxbi.dxbi.tv.playback.VeraQualityChoice
import com.notdxbi.dxbi.tv.playback.VeraRawNetSpeed
import com.notdxbi.dxbi.tv.playback.VeraSlowStart
import com.notdxbi.dxbi.tv.playback.VeraSlowStart.StartupReason
import com.notdxbi.dxbi.tv.playback.VeraStallVerdict
import com.notdxbi.dxbi.tv.playback.VeraStartFlow
import com.notdxbi.dxbi.tv.playback.VeraThroughput
import com.notdxbi.dxbi.tv.playback.veraOfferUi
import com.notdxbi.dxbi.tv.playback.veraTenths
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** The loading screen's button (vera/proofs/PreparedSwitchSpec.lean). The page's side: vera/test/picker/prepare-switch.test.mjs */
class VeraPreparedSwitchTest {

    private val halfHour = VeraSlowStart.FRESH_MS

    @Test
    fun `every start of the proof's fixture`() {
        val file = generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, "vera/test/fixtures/prepared-switch-spec.json") }.first { it.isFile }
        val starts = JSONObject(file.readText()).getJSONArray("starts")
        assertTrue(starts.length() >= 3000)
        for (i in 0 until starts.length()) {
            val s = starts.getJSONArray(i)
            val f = s.getJSONArray(1)
            // (steadyNet and here are one word in the code: VeraNetSpeedCore.peekRaw)
            val known = (s.get(2) as? JSONArray)?.let { VeraRawNetSpeed(it.getInt(0) / 10.0, it.getLong(1), it.getInt(2) == 1 && it.getInt(3) == 1) }
            val got = VeraSlowStart.classifyStartup(
                ageMs = s.getLong(0), started = false, online = true, waiting = false, dismissed = false, hidden = false, fileMbps = 25.0,
                flow = VeraStartFlow(f.getLong(0), f.getInt(1) / 10.0, f.getLong(2), f.getInt(3) / 10.0), known = known,
                sourceTries = s.getInt(3), hasAltSource = s.getInt(4) == 1, hasLighter = s.getInt(5) == 1,
            )
            assertEquals("start $i: $s", s.getString(6), got.key)
        }
    }

    @Test
    fun `a speed from before the app started never counts as this network's, however often a budget was asked`() {
        val now = 1_700_000_000_000L
        val core = VeraNetSpeedCore()
        core.load(mapOf("wifi" to VeraNetSample(veraTenths(3.0), now - 20 * 3_600_000L)))
        // (a pick asks for the budget before every playback)
        core.budget("wifi", 42L, now)
        val old = core.peekRaw("wifi", 42L, now)!!
        assertEquals(3.0, old.mbps, 0.01)
        assertFalse(old.sameHandleInSession)
        assertFalse(VeraSlowStart.fresh(old))

        core.recordHealthy("wifi", 42L, 80.0, now)
        assertTrue(VeraSlowStart.fresh(core.peekRaw("wifi", 42L, now + 10 * 3_600_000L)!!))
        assertNull("another Wi-Fi", core.peekRaw("wifi", 99L, now))
        core.clear()
        assertNull(core.peekRaw("wifi", 42L, now))
    }

    @Test
    fun `on mobile data and a VPN a speed is this network's for half an hour`() {
        val now = 1_700_000_000_000L
        for (bucket in listOf("mobile data", "vpn")) {
            val core = VeraNetSpeedCore()
            core.recordHealthy(bucket, 7L, 80.0, now)
            assertTrue(VeraSlowStart.fresh(core.peekRaw(bucket, 7L, now + halfHour)!!))
            assertFalse(bucket, VeraSlowStart.fresh(core.peekRaw(bucket, 7L, now + halfHour + 1)!!))
        }
    }

    // ---- The player's side

    private var now = 0L
    private val throughput = VeraThroughput()
    private var known: VeraRawNetSpeed? = null
    private val learner = object : NetSpeedLearner {
        override fun recordStall(bucket: String, handle: Long?, stallMbps: Double, fileMbps: Double, lineMbps: Double?) = VeraStallVerdict.COUNTS
        override fun recordHealthy(bucket: String, handle: Long?, downMbps: Double) {}
        override fun recordPlayed(bucket: String, handle: Long?, fileMbps: Double) {}
        override fun peekRaw(bucket: String, handle: Long?) = known
    }
    private val light = VeraQualityChoice("#/player/light", "1080p", 1080, 8.0, false)
    private val other = VeraQualityChoice("#/player/other", "4K", 2160, 24.0, false)

    private fun engine(tries: Int = 0, tv: Boolean = false) = PlaybackHealthEngine(
        throughput = throughput, qualities = listOf(VeraQualityChoice("#/player/now", "4K", 2160, 25.0, true)), lighter = listOf(light),
        initialFileMbps = 25.0, tv = tv, sourceTries = tries, prepareExternal = !tv, learner = learner, clock = { now }, nanoClock = { now * 1_000_000 },
    ).also { it.onStarted(true, "wifi", 1L) }

    private fun PlaybackHealthEngine.tick(state: PlaybackState = PlaybackState.BUFFERING, playing: Boolean = false, timedOut: Boolean = false) =
        onTick(PlaybackHealthEngine.TickInput(state, playing, 0L, 0L, curtainTimedOut = timedOut))
    private fun PlaybackHealthEngine.asks(at: Long): PrepareSwitch? { now = at; return tick().effects.filterIsInstance<PrepareSwitch>().singleOrNull() }

    /** [mbps] of data from [now] on, for [ms] */
    private fun comes(mbps: Double, ms: Long) {
        val epoch = throughput.onOpen(50L)
        repeat((ms / 50).toInt()) {
            throughput.onRead(now, now + 50, (mbps * 6_250).toInt(), epoch)
            now += 50
        }
    }

    @Test
    fun `no button before a copy answered, none when none did, and each kind is asked once`() {
        val e = engine()
        assertNull(e.asks(5_500))
        assertEquals(PrepareSwitch(StartupReason.ZERO_BYTES, 0.0, "wifi", 0), e.asks(6_000))
        assertNull("one at a time", e.asks(6_500))
        assertNull(e.tick().ui.offerUi)
        e.onPrepareSwitchResult(StartupReason.ZERO_BYTES, null, 3)
        assertNull("they are all dead", e.asks(7_000))
        assertNull(e.tick().ui.offerUi)
    }

    @Test
    fun `the button says what was asked, isn't swapped, and goes at the first picture`() {
        val e = engine()
        e.asks(6_000)
        e.onPrepareSwitchResult(StartupReason.ZERO_BYTES, PreparedSwitchOffer(other), 1)
        assertEquals(other, e.tick().ui.offerUi!!.choice)
        e.onPrepareSwitchResult(StartupReason.SLOW_START, PreparedSwitchOffer(light), 1)
        assertEquals(other, e.tick().ui.offerUi!!.choice)
        assertNull("behind the 40 s screen", e.tick(timedOut = true).ui.offerUi)
        e.onFirstFrame()
        assertNull(e.uiState.offerUi)
        assertNull(e.tick().ui.offerUi)
    }

    @Test
    fun `an answer that comes once the server sends is dropped`() {
        val e = engine()
        now = 6_000
        assertEquals(StartupReason.ZERO_BYTES, e.asks(6_000)!!.reason)
        comes(mbps = 80.0, ms = 500)
        e.onPrepareSwitchResult(StartupReason.ZERO_BYTES, PreparedSwitchOffer(other), 1)
        assertNull(e.tick().ui.offerUi)
    }

    @Test
    fun `known to be slow - offered at 2 s, and taken back when it's fast today`() {
        known = VeraRawNetSpeed(3.0, 1_000L, true)
        val e = engine()
        assertNull(e.asks(1_900))
        assertEquals(PrepareSwitch(StartupReason.KNOWN_SLOW, 3.0, "wifi", 0), e.asks(2_000))
        e.onPrepareSwitchResult(StartupReason.KNOWN_SLOW, PreparedSwitchOffer(light), 1)
        assertEquals(light, e.tick().ui.offerUi!!.choice)
        comes(mbps = 80.0, ms = 1_500)
        assertNull(e.tick().ui.offerUi)
    }

    @Test
    fun `a slow server on a fast line - another source, until the video moves`() {
        known = VeraRawNetSpeed(80.0, 1_000L, true)
        now = 1_000
        val first = engine()
        comes(mbps = 3.0, ms = 5_000)
        assertEquals(StartupReason.SLOW_SERVER, first.asks(now)!!.reason)
        first.onPrepareSwitchResult(StartupReason.SLOW_SERVER, PreparedSwitchOffer(other), 1)
        // (its first picture stands still while the rest loads: the button stays, and goes once the video moves)
        first.onFirstFrame()
        assertEquals(other, first.tick().ui.offerUi!!.choice)
        first.onIsPlayingChanged(true)
        assertNull(first.uiState.offerUi)
    }

    @Test
    fun `the second time a lighter copy is offered, and what replaces it may weigh as much`() {
        known = VeraRawNetSpeed(80.0, 1_000L, true)
        val e = engine(tries = 1)
        comes(mbps = 3.0, ms = 5_000)
        assertEquals(StartupReason.SLOW_START, e.asks(now)!!.reason)
        e.onPrepareSwitchResult(StartupReason.SLOW_START, PreparedSwitchOffer(light, lightestFallback = true), 1)
        val ui = e.tick().ui.offerUi!!
        assertEquals("Lightest available", ui.headline)
        assertEquals(light, e.onDowngradeAccepted())
        assertEquals(ui, e.acceptedOfferUi())
        assertEquals(8.0, e.offerBudgetMbps, 0.0)
    }

    @Test
    fun `a TV asks nothing and shows nothing while it loads`() {
        known = VeraRawNetSpeed(3.0, 1_000L, true)
        val e = engine(tv = true)
        for (t in listOf(2_000L, 6_000L, 20_000L)) {
            now = t
            assertEquals(emptyList<Any>(), e.tick().effects)
            assertNull(e.uiState.offerUi)
        }
    }

    @Test
    fun `the words`() {
        fun said(ui: SwitchOfferUi) = listOf(ui.headline, ui.text, "Switching to ${ui.switchLabel}…")
        val small = VeraQualityChoice("#/player/small", "720p", 720, 3.0, false)
        assertEquals(listOf("Slow connection", "Switch to 1080p (8 Mbit/s)", "Switching to 1080p…"), said(veraOfferUi(light, StartupReason.KNOWN_SLOW)))
        assertEquals(listOf("Slow connection", "Switch to a lighter 1080p (8 Mbit/s)", "Switching to a lighter 1080p…"), said(veraOfferUi(light, StartupReason.SLOW_START, sameRes = true)))
        assertEquals(listOf("Lightest available", "720p (3 Mbit/s), may still pause", "Switching to 720p…"), said(veraOfferUi(small, StartupReason.SLOW_START, lightest = true)))
        assertEquals(listOf("Taking a while", "Try another source", "Switching to another source…"), said(veraOfferUi(other, StartupReason.ZERO_BYTES)))
        assertEquals(listOf("Slow source", "Try another source", "Switching to another source…"), said(veraOfferUi(other, StartupReason.SLOW_SERVER)))
        // (after stops another copy may stand in, as before)
        assertFalse(veraOfferUi(light, StartupReason.NONE).exact)
    }

    @Test
    fun `the page is told what the tap was, once`() {
        PlaybackBus.reset()
        PlaybackBus.clock = { 10_000L }
        try {
            PlaybackBus.started("""{"playbackId":"one"}""")
            PlaybackBus.veraSwitch = "#/player/other"
            PlaybackBus.veraSwitchSource = true
            PlaybackBus.veraSwitchExact = true
            assertTrue(PlaybackBus.closed(0L, 60_000L, ended = false, error = null, playbackId = "one"))
            val told = JSONObject(PlaybackBus.takePendingClose()!!)
            assertTrue(told.getBoolean("veraSwitchSource") && told.getBoolean("veraSwitchExact"))
            PlaybackBus.started("""{"playbackId":"two"}""")
            assertFalse(PlaybackBus.veraSwitchSource || PlaybackBus.veraSwitchExact)
        } finally {
            PlaybackBus.reset()
        }
    }
}
