package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * Verifies the pre-video curtain handoff state machine between [VeraStarting] (MainActivity)
 * and PhoneControls (PlayerActivity) across both construction orderings and consecutive playbacks.
 */
class VeraStartingHandoffTest {
    private var now = 10_000L

    @Before
    fun setUp() {
        now = 10_000L
        VeraStarting.clockMs = { now }
        VeraStarting.end()
    }

    @After
    fun tearDown() {
        VeraStarting.end()
        VeraStarting.clockMs = { android.os.SystemClock.elapsedRealtime() }
    }

    /** TicketRipSpec.lean, report: a request that never showed a picture is named, and only a real one */
    @Test
    fun aStreamThatTakesTooLongDidNotPlay() = kotlinx.coroutines.runBlocking {
        val told = mutableListOf<VeraStarting.Outcome>()
        val listening = launch(start = kotlinx.coroutines.CoroutineStart.UNDISPATCHED) { VeraStarting.outcomes.collect { told += it } }
        val token = VeraStarting.begin("Starting…")
        assertEquals(token, VeraStarting.current)
        VeraStarting.markTimedOut()
        VeraStarting.didNotPlay(0)
        VeraStarting.played(0)
        val back = VeraStarting.begin("Starting…")
        VeraStarting.cancel()
        kotlinx.coroutines.yield()
        listening.cancel()
        assertTrue(back != token)
        assertEquals("Back isn't a failure", listOf(VeraStarting.Outcome(token, played = false)), told)
    }

    @Test
    fun normalOrdering_takeBeforeSnapEnd_passesLiveStateAndLeavesNoStaleSnapshotForSecondPlay() {
        // Play 1: begin -> stage update -> PhoneControls takes handoff BEFORE snapEnd()
        VeraStarting.begin("Finding streams…", titleName = "Dune", backdropUrl = "https://img/dune.jpg")
        now += 4_000L
        VeraStarting.begin("Starting Torrentio 4K…") // stage update must NOT reset 40s clock

        val play1 = VeraStarting.takeHandoff()
        assertEquals(10_000L, play1.sinceMs)
        assertEquals("https://img/dune.jpg", play1.backdropUrl)
        assertEquals("Starting Torrentio 4K…", play1.statusText)

        // First draw of PlayerActivity calls snapEnd() AFTER PhoneControls already consumed handoff
        now += 150L
        VeraStarting.snapEnd()

        // Minutes later, Play 2 starts directly (e.g. Next Episode without VeraStarting.begin): must get EMPTY handoff, never Play 1's stale clock/backdrop
        now += 180_000L
        val directPlay2 = VeraStarting.takeHandoff()
        assertEquals(0L, directPlay2.sinceMs)
        assertNull(directPlay2.backdropUrl)
        assertNull(directPlay2.statusText)
    }

    /** A player still on its loading screen makes way for a lighter stream: the next one goes on with that screen */
    @Test
    fun aPlayerThatNeverShowedAPictureHandsItsScreenToTheNext() {
        val lumi = LumiStagePhysics()
        VeraStarting.carry("https://img/film.jpg", "Switching to 1080p…", lumi)
        now += 9_000L // (the page's link checks take up to 8 s)
        val next = VeraStarting.takeHandoff()
        assertEquals("the 40 s are the new stream's own", 10_000L, next.sinceMs)
        assertEquals("https://img/film.jpg", next.backdropUrl)
        assertEquals("Switching to 1080p…", next.statusText)
        assertSame(lumi, next.lumiStage)
        assertNull("once", VeraStarting.takeHandoff().statusText)

        // Given up, too late, or another title started meanwhile: nothing of it is left
        VeraStarting.carry(null, "Switching to 1080p…", lumi)
        VeraStarting.dropCarried()
        assertNull(VeraStarting.takeHandoff().statusText)
        VeraStarting.carry(null, "Switching to 1080p…", lumi)
        now += 40_001L
        assertNull(VeraStarting.takeHandoff().statusText)
        VeraStarting.carry(null, "Switching to 1080p…", lumi)
        VeraStarting.begin("Finding streams…")
        assertEquals("Finding streams…", VeraStarting.takeHandoff().statusText)
        VeraStarting.end()
        assertNull(VeraStarting.takeHandoff().statusText)
    }

    private fun ticket() = VeraTicketFlight("The Long Orbit", 96f, androidx.compose.ui.geometry.Offset.Zero, androidx.compose.ui.geometry.Rect.Zero, again = false)

    /** The ticket tapped in the stream list goes on to the player's loading screen, and only of the stream it is for */
    @Test
    fun aTicketGoesOnToThePlayerOnce() {
        val ticket = ticket()
        VeraStarting.begin("Starting…", titleName = "The Long Orbit", ticket = ticket)
        VeraStarting.begin("Trying another link…") // (more said about the same one: the ticket stays)
        assertSame(ticket, VeraStarting.ticket.value)
        assertSame(ticket, VeraStarting.takeHandoff().ticket)
        VeraStarting.snapEnd()
        assertNull(VeraStarting.ticket.value)
        assertNull("once", VeraStarting.takeHandoff().ticket)

        // the player made after the app's own screen went
        VeraStarting.begin("Starting…", ticket = ticket)
        VeraStarting.snapEnd()
        assertSame(ticket, VeraStarting.takeHandoff().ticket)
        assertNull("once", VeraStarting.takeHandoff().ticket)

        // ended: a title started without a list has none
        VeraStarting.begin("Starting…", ticket = ticket)
        VeraStarting.end()
        VeraStarting.begin("Picking up where you left off", titleName = "North Station")
        assertNull(VeraStarting.ticket.value)
        assertNull(VeraStarting.takeHandoff().ticket)
    }

    /** Back: the title page opens the list again, for the ticket that was on the loading screen then */
    @Test
    fun backSaysWhichTicketItWas() {
        val ticket = ticket()
        VeraStarting.begin("Starting…", ticket = ticket)
        VeraStarting.cancel()
        assertSame(ticket, VeraStarting.cancelledTicket)
        assertNull(VeraStarting.ticket.value)
        assertNull(VeraStarting.takeHandoff().ticket)
        VeraStarting.begin("Finding streams…")
        VeraStarting.cancel()
        assertNull("nothing was picked", VeraStarting.cancelledTicket)
    }

    @Test
    fun probeOrdering_snapEndBeforeTake_consumesSnapshotOnceAndClears() {
        // Probe path: begin -> snapEnd() runs BEFORE PhoneControls is constructed
        VeraStarting.begin("Starting stream…", titleName = "Arrival", backdropUrl = "https://img/arrival.jpg")
        now += 2_500L
        VeraStarting.snapEnd()

        val play1 = VeraStarting.takeHandoff()
        assertEquals(10_000L, play1.sinceMs)
        assertEquals("https://img/arrival.jpg", play1.backdropUrl)
        assertEquals("Starting stream…", play1.statusText)

        // Second read must return empty (single-consumption guarantee)
        val stale = VeraStarting.takeHandoff()
        assertEquals(0L, stale.sinceMs)
        assertNull(stale.backdropUrl)
        assertNull(stale.statusText)
    }

    @Test
    fun secondPlaybackBegin_alwaysClearsUnconsumedHandoffFromEarlierAbandonedSnap() {
        VeraStarting.begin("Starting old…", backdropUrl = "https://img/old.jpg")
        VeraStarting.snapEnd()

        // 10 minutes pass before Play 2 calls begin()
        now += 600_000L
        VeraStarting.begin("Starting new…", backdropUrl = "https://img/new.jpg")

        val play2 = VeraStarting.takeHandoff()
        assertEquals(610_000L, play2.sinceMs)
        assertEquals("https://img/new.jpg", play2.backdropUrl)
        assertEquals("Starting new…", play2.statusText)
    }

    @Test
    fun cancelAndEnd_clearHandoffCompletely() {
        VeraStarting.begin("Starting…", backdropUrl = "https://img/a.jpg")
        VeraStarting.snapEnd()
        VeraStarting.cancel()
        assertEquals(0L, VeraStarting.takeHandoff().sinceMs)

        VeraStarting.begin("Starting…", backdropUrl = "https://img/b.jpg")
        VeraStarting.snapEnd()
        VeraStarting.end()
        assertEquals(0L, VeraStarting.takeHandoff().sinceMs)
    }

    @Test
    fun staleSnappedHandoff_ignoredIfOlderThanFiveSeconds() {
        VeraStarting.begin("Starting crashed player…", backdropUrl = "https://img/old.jpg")
        VeraStarting.snapEnd()
        // Simulate a PlayerActivity that crashed before constructing PhoneControls, followed 60s later by a direct play
        now += 60_000L
        val handoff = VeraStarting.takeHandoff()
        assertEquals(0L, handoff.sinceMs)
        assertNull(handoff.backdropUrl)
        assertNull(handoff.statusText)
        assertNull(handoff.lumiStage)
    }

    @Test
    fun lumiStagePhysics_carriesLiveInstanceAcrossBothHandoffOrderings() {
        // Normal ordering: takeHandoff before snapEnd preserves the exact live physics instance
        VeraStarting.begin("Finding streams…")
        val liveStage = VeraStarting.activeStage.value
        assertNotNull(liveStage)
        // Step past the 0.74s intro gate (step() clamps dt <= 0.04s, so step in 20ms frames; pokes < 0.74s are ignored)
        repeat(20) { liveStage!!.step(0.02f) } // 0.40s
        liveStage!!.pokeDome()
        assertEquals(LumiStageReaction.Awe, liveStage.reaction)
        repeat(20) { liveStage.step(0.02f) } // 0.80s >= 0.74s
        liveStage.pokeDome()
        assertEquals(LumiStageReaction.Happy, liveStage.reaction)

        val handoff1 = VeraStarting.takeHandoff()
        assertSame(liveStage, handoff1.lumiStage)
        assertEquals(LumiStageReaction.Happy, handoff1.lumiStage?.reaction)
        VeraStarting.snapEnd()
        assertNull(VeraStarting.activeStage.value)

        // Probe ordering: snapEnd before takeHandoff still hands over the exact live instance once
        VeraStarting.begin("Starting stream…")
        val probeStage = VeraStarting.activeStage.value
        assertNotNull(probeStage)
        VeraStarting.snapEnd()
        val handoff2 = VeraStarting.takeHandoff()
        assertSame(probeStage, handoff2.lumiStage)
        assertNull(VeraStarting.takeHandoff().lumiStage)
    }

    @Test
    fun lumiStagePhysics_pokeCyclesReactionsAutoCalmsAndNeverProducesNaN() {
        val p = LumiStagePhysics()
        assertEquals(LumiStageReaction.Awe, p.reaction)

        // Mid-intro pokes (< 0.74s) are ignored to avoid teleporting Lumi mid-leap
        p.pokeDome()
        assertEquals(LumiStageReaction.Awe, p.reaction)
        repeat(48) { p.step(1f / 60f) } // 0.80s -> past apex, ready for pokes

        p.pokeDome()
        assertEquals(LumiStageReaction.Happy, p.reaction)
        p.pokeDome()
        assertEquals(LumiStageReaction.Irritated, p.reaction)
        p.pokeDome()
        assertEquals(LumiStageReaction.Sad, p.reaction)
        p.pokeDome()
        assertEquals(LumiStageReaction.Happy, p.reaction)

        // Step 4.5s at 60fps: must auto-calm back to Awe with finite spring channels
        repeat(270) { p.step(1f / 60f) }
        assertEquals(LumiStageReaction.Awe, p.reaction)
        assertFalse(p.eyeX.isNaN() || p.faceY.isNaN() || p.pokeSX.isNaN() || p.faceLagY.isNaN() || p.moodTiltDeg.isNaN())

        // Replay intro starts a smooth 180ms dip before resetting cleanly to t=0f (zero pop)
        p.pokeDome()
        p.replayIntro()
        assertEquals(LumiStageReaction.Awe, p.reaction)
        assertTrue(p.replayDipRemaining > 0.10f)
        repeat(11) { p.step(1f / 60f) } // ~183ms -> finishes dip right at Beat 1 start
        assertEquals(0f, p.replayDipRemaining, 0.0001f)
        assertTrue(p.introElapsed < 0.05f)

        // Monotonic advanceTo() deduplicates identical frame timestamps across dual-window handoff
        val m = LumiStagePhysics()
        assertFalse(m.advanceTo(1_000_000_000L)) // baseline seed
        assertTrue(m.advanceTo(1_016_666_667L))  // +16.6ms advances once
        val clockAfterFirst = m.clock
        assertFalse(m.advanceTo(1_016_666_667L)) // same frame from second Activity is a no-op
        assertFalse(m.advanceTo(1_010_000_000L)) // earlier timestamp is a no-op
        assertEquals(clockAfterFirst, m.clock, 0.00001f)

        // Sad -> Awe beam brightness & moodTiltDeg spring smoothly (no 1-frame brightness or 2-deg rotation snap!)
        val s = LumiStagePhysics()
        s.setPreviewState(LumiStageReaction.Sad)
        val sadGainBefore = s.beamGain
        assertEquals(-2.0f, s.moodTiltDeg, 0.01f)
        repeat(255) { s.step(1f / 60f) } // 4.25s -> ~4 frames past the 4.2s auto-calm threshold
        assertEquals(LumiStageReaction.Awe, s.reaction)
        s.step(1f / 60f)
        assertTrue(s.beamGain < 0.90f && s.beamGain >= sadGainBefore)
        assertTrue(s.moodTiltDeg < -1.0f) // still easing smoothly toward 0 deg, did NOT snap

        // Calm mode freezes cleanly in Awe past intro completion
        p.resetToCalm()
        assertEquals(LumiStageReaction.Awe, p.reaction)
        assertTrue(p.introElapsed >= LumiStagePhysics.INTRO_DURATION_S)
    }

    @Test
    fun lumiStagePhysics_tracksAmberSparkDropAndCoil() {
        val e = LumiStagePhysics()
        repeat(4) { e.step(1f / 60f) } // ~0.07s -> orb near top of drop
        val eyeYTop = e.eyeY
        assertTrue("Expected eyes to stay high tracking early orb drop (got $eyeYTop)", eyeYTop < -0.80f)
        repeat(13) { e.step(1f / 60f) } // ~0.28s -> orb settles to hover point
        val eyeYHover = e.eyeY
        assertTrue("Expected eyes to follow orb downward during Beat 1 ($eyeYTop -> $eyeYHover)", eyeYHover > eyeYTop + 0.15f)
        repeat(12) { e.step(1f / 60f) } // ~0.48s -> orb draws slightly up during Beat 2 coil
        val eyeYCoil = e.eyeY
        // Without sparkTrackEyeY, default saccadeY=-0.62 leaves delta ~0.001; tracking pulls eyes to ~-0.634 (delta ~0.024).
        assertTrue(
            "Expected eyes to track upward coil during Beat 2 (hover=$eyeYHover, coil=$eyeYCoil)",
            eyeYCoil < -0.628f && (eyeYHover - eyeYCoil) > 0.015f,
        )

        // Frozen dev-gallery intro preview (:curtain-ember at 0.24s) unfreezes cleanly on beam tap without replay dip jump
        e.setIntroPreviewTime(0.24f)
        assertTrue(e.freezePreview)
        e.replayIntro()
        assertFalse(e.freezePreview)
        assertEquals(0f, e.replayDipRemaining, 0.0001f)
        assertEquals(0.24f, e.introElapsed, 0.0001f)
    }

    @Test
    fun lumiStagePhysics_dustDriftReversesContinuouslyOnIrritated() {
        val d = LumiStagePhysics()
        d.setPreviewState(LumiStageReaction.Awe)
        val p0 = d.emberDriftPhase
        d.step(1f / 60f)
        assertTrue(d.emberDriftPhase > p0) // gentle downward drift in Awe
        d.pokeDome() // Happy
        d.pokeDome() // Irritated
        repeat(24) { d.step(1f / 60f) } // cross over irritatedBeamW ramp
        val beforeRise = d.emberDriftPhase
        d.step(1f / 60f)
        assertTrue(d.emberDriftPhase < beforeRise) // smoothly reversed into rising drift
    }

    @Test
    fun startScreenStyles_exposesLumiFlareAlongsideClassicLumiAndCinema() {
        val keys = VeraLook.START_SCREEN_STYLES.map { it.first }
        assertEquals(listOf("cinema", "lumi", "lumi_flare", "lumi_spiral"), keys)
        assertEquals("Lumi spiral", VeraLook.START_SCREEN_STYLES.last().second)

        val before = VeraLook.startScreenStyle.value
        try {
            VeraLook.setStartScreenStyle("lumi_spiral")
            assertEquals("lumi_spiral", VeraLook.startScreenStyle.value)
            VeraLook.setStartScreenStyle("lumi_flare")
            assertEquals("lumi_flare", VeraLook.startScreenStyle.value)
            VeraLook.setStartScreenStyle("lumi")
            assertEquals("lumi", VeraLook.startScreenStyle.value)
            VeraLook.setStartScreenStyle("unknown_garbage")
            assertEquals("cinema", VeraLook.startScreenStyle.value)
        } finally {
            VeraLook.setStartScreenStyle(before)
        }
    }

    @Test
    fun flareModePhysics_respectsIntroGateTracksFlareArcAndHandsOffFlag() {
        val before = VeraLook.startScreenStyle.value
        try {
            VeraLook.setStartScreenStyle("lumi_flare")
            VeraStarting.begin("Starting Torrentio 4K…")
            val stage = VeraStarting.activeStage.value
            assertNotNull(stage)
            assertTrue("Expected flareMode=true when lumi_flare is selected", stage!!.flareMode)

            // Pokes before FLARE_POKE_MIN_S (mid-flare / pre-happy bounce) are ignored
            repeat(120) { stage.step(1f / 60f) } // 2.00s (mid-spin)
            stage.pokeDome()
            assertEquals(LumiStageReaction.Awe, stage.reaction)
            assertFalse(stage.eyeY.isNaN() || stage.beamGain.isNaN())

            // Past FLARE_POKE_MIN_S (~3.09s), pokes cycle Happy -> Irritated -> Sad normally
            repeat(80) { stage.step(1f / 60f) } // ~3.33s
            stage.pokeDome()
            assertEquals(LumiStageReaction.Happy, stage.reaction)

            // Handoff preserves the exact flareMode instance
            val handoff = VeraStarting.takeHandoff()
            assertSame(stage, handoff.lumiStage)
            assertTrue(handoff.lumiStage?.flareMode == true)

            // Calm mode settles cleanly past flare intro duration
            stage.resetToCalm()
            assertTrue(stage.introElapsed >= LumiStagePhysics.FLARE_INTRO_DURATION_S)

            // 120Hz cadence stability: 720 steps at 8.33ms (6.0s) stay finite and monotonic
            val p120 = LumiStagePhysics(flareMode = true)
            var tNs = 1_000_000_000L
            assertFalse(p120.advanceTo(tNs))
            repeat(720) {
                tNs += 8_333_333L
                assertTrue(p120.advanceTo(tNs))
            }
            assertEquals(6.0f, p120.clock, 0.02f)
            assertFalse(p120.eyeX.isNaN() || p120.eyeY.isNaN() || p120.faceY.isNaN() || p120.beamGain.isNaN())
        } finally {
            VeraLook.setStartScreenStyle(before)
        }
    }

    @Test
    fun startScreenStyle_loadsEverySavedKeyAndFallsBackToCinema() {
        val store = mutableMapOf<String, String?>()
        val prefs = FakeStringPrefs(store)
        assertEquals("cinema", VeraLook.loadStartScreenStyleFrom(prefs)) // never saved: the default
        for (key in listOf("cinema", "lumi", "lumi_flare", "lumi_spiral")) {
            store["startScreenStyle"] = key
            assertEquals(key, VeraLook.loadStartScreenStyleFrom(prefs))
        }
        store["startScreenStyle"] = "lumi_spiral_v2"
        assertEquals("cinema", VeraLook.loadStartScreenStyleFrom(prefs))
        store["startScreenStyle"] = null
        assertEquals("cinema", VeraLook.loadStartScreenStyleFrom(prefs))
    }

    @Test
    fun spiralStyle_beginCreatesSpiralStageAndHandsTheSameInstanceOff() {
        val before = VeraLook.startScreenStyle.value
        try {
            VeraLook.setStartScreenStyle("lumi_spiral")
            VeraStarting.begin("Starting Torrentio 4K…")
            val stage = VeraStarting.activeStage.value
            assertNotNull(stage)
            assertTrue(stage!!.spiralMode)
            assertFalse(stage.flareMode)
            assertTrue(stage.matchesStyle("lumi_spiral"))
            assertFalse(stage.matchesStyle("lumi"))
            assertFalse(stage.matchesStyle("lumi_flare"))

            val handoff = VeraStarting.takeHandoff()
            assertSame(stage, handoff.lumiStage)
            assertTrue(handoff.lumiStage?.spiralMode == true)
        } finally {
            VeraLook.setStartScreenStyle(before)
        }
        // The other styles keep their own physics.
        assertTrue(LumiStagePhysics.forStyle("lumi_flare").flareMode)
        assertTrue(LumiStagePhysics.forStyle("lumi").matchesStyle("lumi"))
        assertFalse(LumiStagePhysics.forStyle("cinema").spiralMode)
    }

    @Test
    fun spiralChoreo_starLeavesTheTuftLoopsInsideItsBoundsAndLandsBackHome() {
        val choreo = LumiSpiralChoreo()
        val pose = LumiSpiralChoreo.Pose()
        val eps = 0.01f

        // On the tuft before the lift, when it comes home, and for the rest of the cycle.
        for (t in listOf(0f, 200f, LumiSpiralChoreo.HOME, LumiSpiralChoreo.HOME + 830f, LumiSpiralChoreo.CYCLE_MS - 1f)) {
            choreo.pose(t, pose)
            if (t >= LumiSpiralChoreo.HOME + 830f || t == 0f) {
                assertEquals("star x at $t", LumiSpiralChoreo.REST_X, pose.starX, eps)
                assertEquals("star y at $t", LumiSpiralChoreo.REST_Y, pose.starY, eps)
            }
            assertEquals("no flight at $t", 0f, pose.flight, 0.001f)
            assertEquals(1f, pose.stretch, 0.0001f)
        }
        // At HOME the star sits exactly on the (squashed) tuft: no gap, no snap.
        choreo.pose(LumiSpiralChoreo.HOME, pose)
        assertEquals(0f, pose.flight, 0.001f)

        // Mid-loop it is well above Lumi.
        choreo.pose((LumiSpiralChoreo.LOOP_START + LumiSpiralChoreo.LOOP_END) / 2f, pose)
        assertTrue(pose.starY < LumiSpiralChoreo.LOOP_BOTTOM_Y - 2f * LumiSpiralChoreo.R0)
        assertTrue(pose.flight > 0.99f)

        // All five loops: every frame of a cycle (and the wrap into the next one) stays inside the stage extents and moves
        // smoothly.
        for (loop in 0..4) {
            var prevX = Float.NaN
            var prevY = Float.NaN
            var t = 0f
            while (t <= LumiSpiralChoreo.CYCLE_MS + 5f) {
                choreo.pose(t % LumiSpiralChoreo.CYCLE_MS, pose, loop = if (t < LumiSpiralChoreo.CYCLE_MS) loop else (loop + 1) % 5)
                val reach = LumiSpiralChoreo.STAR_TIP * pose.starSize * pose.stretch
                assertTrue("top at $t", pose.starY - reach >= -LumiSpiralChoreo.EXTENT_TOP)
                assertTrue("side at $t", kotlin.math.abs(pose.starX) + reach <= LumiSpiralChoreo.EXTENT_HALF_W)
                // It rides the tuft down in the crouch but never sinks into Lumi's face.
                assertTrue("into Lumi at $t", pose.starY <= LumiSpiralChoreo.REST_Y + 30f)
                assertTrue(pose.stretch <= 1f + LumiSpiralChoreo.MAX_STRETCH + 1e-4f)
                assertFalse(pose.starX.isNaN() || pose.starY.isNaN() || pose.sx.isNaN() || pose.gazeX.isNaN())
                if (!prevX.isNaN()) {
                    val step = kotlin.math.hypot(pose.starX - prevX, pose.starY - prevY)
                    assertTrue("jump of $step units at $t", step < 8f) // a snap home would be 20+ units
                }
                prevX = pose.starX
                prevY = pose.starY
                t += 5f
            }
        }

        // Rest (Calm, replay dip) holds the star on the tuft whatever the cycle time.
        for (tr in listOf(600f, 1500f, 2900f)) {
            choreo.pose(tr, pose, rest = 1f)
            assertEquals(LumiSpiralChoreo.REST_X, pose.starX, eps)
            assertEquals(LumiSpiralChoreo.REST_Y, pose.starY, eps)
            assertEquals(0f, pose.flight, 0.0001f)
        }
    }

    @Test
    fun spiralPhysics_replayWaitsForTheStarAndCalmRestsWithItHome() {
        val p = LumiStagePhysics(spiralMode = true)
        repeat(90) { p.step(1f / 60f) } // 1.5 s: star mid-loop
        assertTrue(LumiSpiralChoreo.starAway(p.introElapsed))
        p.replayIntro()
        assertEquals(0f, p.replayDipRemaining, 0f)

        repeat(120) { p.step(1f / 60f) } // 3.5 s: star home
        assertFalse(LumiSpiralChoreo.starAway(p.introElapsed))
        p.replayIntro()
        assertTrue(p.replayDipRemaining > 0f)
        repeat(30) { p.step(1f / 60f) }
        assertTrue(p.introElapsed < 0.4f) // restarted the hop
        assertFalse(p.beamGain.isNaN() || p.eyeX.isNaN() || p.faceY.isNaN())

        p.resetToCalm()
        assertEquals(LumiSpiralChoreo.REST_S, p.introElapsed, 0f)
        assertFalse(LumiSpiralChoreo.starAway(p.introElapsed))
        p.setPreviewState(LumiStageReaction.Happy)
        assertFalse(LumiSpiralChoreo.starAway(p.introElapsed))
        assertEquals(LumiStageReaction.Happy, p.reaction)
    }

    @Test
    fun lumiAppearance_serializesParsesFallbacksAndPersistsInVeraLook() {
        val def = LumiAppearance.Default
        assertTrue(def.isDefault)
        assertEquals("Default", def.summaryLabel())
        assertEquals("porcelain|amber|dots|simple|none", def.serialize())
        val previous = "porcelain|amber|starry|adventure|none"
        assertEquals(def, LumiAppearance.parse(previous))
        assertEquals(def, LumiAppearance.parse(def.serialize()))
        assertEquals(def, LumiAppearance.parse(null))
        assertEquals(def, LumiAppearance.parse("bogus|nope|nah|zilch|none"))

        val custom = LumiAppearance(
            bodyId = "sage",
            flameId = "blue",
            eyeId = "cozy",
            smileId = "cat",
            accessoryId = "beret",
        )
        assertFalse(custom.isDefault)
        assertEquals(custom, LumiAppearance.parse(custom.serialize()))
        assertEquals("Sage · Blue · Cozy", custom.summaryLabel())

        val before = VeraLook.lumiAppearance.value
        try {
            VeraLook.setLumiAppearance(custom)
            assertEquals(custom, VeraLook.lumiAppearance.value)
            VeraLook.setLumiAppearance(LumiAppearance.Default)
            assertEquals(LumiAppearance.Default, VeraLook.lumiAppearance.value)

            // Verify every catalog preset round-trips cleanly and persists via SharedPreferences
            val store = mutableMapOf<String, String?>()
            val fakePrefs = FakeStringPrefs(store)
            store["lumiAppearance"] = previous
            assertEquals(def, VeraLook.loadLumiAppearanceFrom(fakePrefs))
            store["lumiAppearance"] = previous.replace("none", "beret")
            assertEquals(def.copy(accessoryId = "beret"), VeraLook.loadLumiAppearanceFrom(fakePrefs))
            store["lumiAppearanceV2"] = "matcha|glacier|button|cat|beret"
            assertEquals(custom.copy(eyeId = "dots"), VeraLook.loadLumiAppearanceFrom(fakePrefs))
            for (b in LumiCatalog.BODIES) {
                for (fl in LumiCatalog.FLAMES) {
                    val sample = LumiAppearance(
                        bodyId = b.id,
                        flameId = fl.id,
                        eyeId = LumiCatalog.EYES[b.id.length % LumiCatalog.EYES.size].id,
                        smileId = LumiCatalog.SMILES[fl.id.length % LumiCatalog.SMILES.size].id,
                        accessoryId = LumiCatalog.ACCESSORIES[(b.id.length + fl.id.length) % LumiCatalog.ACCESSORIES.size].id,
                    )
                    VeraLook.saveLumiAppearanceTo(fakePrefs, sample)
                    assertEquals(sample, VeraLook.loadLumiAppearanceFrom(fakePrefs))
                }
            }
            // Corrupt persisted value safely recovers to Default
            store["lumiAppearanceV2"] = "corrupt|||"
            assertEquals(LumiAppearance.Default, VeraLook.loadLumiAppearanceFrom(fakePrefs))
        } finally {
            VeraLook.setLumiAppearance(before)
        }
    }

    private class FakeStringPrefs(private val map: MutableMap<String, String?>) : android.content.SharedPreferences {
        override fun getAll(): MutableMap<String, *> = map
        override fun getString(key: String?, defValue: String?): String? = if (key != null && map.containsKey(key)) map[key] else defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? = defValues
        override fun getInt(key: String?, defValue: Int): Int = defValue
        override fun getLong(key: String?, defValue: Long): Long = defValue
        override fun getFloat(key: String?, defValue: Float): Float = defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = defValue
        override fun contains(key: String?): Boolean = key != null && map.containsKey(key)
        override fun edit(): android.content.SharedPreferences.Editor = object : android.content.SharedPreferences.Editor {
            private val staged = mutableMapOf<String, String?>()
            override fun putString(key: String?, value: String?) = apply { if (key != null) staged[key] = value }
            override fun putStringSet(key: String?, values: MutableSet<String>?) = this
            override fun putInt(key: String?, value: Int) = this
            override fun putLong(key: String?, value: Long) = this
            override fun putFloat(key: String?, value: Float) = this
            override fun putBoolean(key: String?, value: Boolean) = this
            override fun remove(key: String?) = apply { if (key != null) staged[key] = null }
            override fun clear() = apply { map.clear(); staged.clear() }
            override fun commit(): Boolean { map.putAll(staged); return true }
            override fun apply() { map.putAll(staged) }
        }
        override fun registerOnSharedPreferenceChangeListener(listener: android.content.SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun unregisterOnSharedPreferenceChangeListener(listener: android.content.SharedPreferences.OnSharedPreferenceChangeListener?) {}
    }
}
