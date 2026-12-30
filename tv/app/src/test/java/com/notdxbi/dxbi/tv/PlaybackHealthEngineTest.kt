package com.notdxbi.dxbi.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import androidx.media3.common.PlaybackException
import com.notdxbi.dxbi.tv.playback.NetSpeedLearner
import com.notdxbi.dxbi.tv.playback.PlaybackHealthEngine
import com.notdxbi.dxbi.tv.playback.PlaybackState
import com.notdxbi.dxbi.tv.playback.RetryDecision
import com.notdxbi.dxbi.tv.playback.RetryEpisodeTracker
import com.notdxbi.dxbi.tv.playback.RetrySnapshot
import com.notdxbi.dxbi.tv.playback.VeraCause
import com.notdxbi.dxbi.tv.playback.VeraNetSpeedCore
import com.notdxbi.dxbi.tv.playback.VeraQualityChoice
import com.notdxbi.dxbi.tv.playback.VeraStallVerdict
import com.notdxbi.dxbi.tv.playback.VeraThroughput
import com.notdxbi.dxbi.tv.playback.veraBlamesConnection

/**
 * Pure-JVM end-to-end simulation tests for [PlaybackHealthEngine] and [RetryEpisodeTracker],
 * wired against real [VeraNetSpeedCore] and [VeraThroughput] with deterministic fake clocks.
 */
class PlaybackHealthEngineTest {

    private class FakeClock(var nowMs: Long = 10_000L, var wallMs: Long = 1_700_000_000_000L) {
        var nanoNs: Long = 1_000_000_000L
        fun advance(ms: Long) {
            nowMs += ms
            wallMs += ms
            nanoNs += ms * 1_000_000L
        }
    }

    private class CoreLearner(
        val core: VeraNetSpeedCore = VeraNetSpeedCore(),
        private val clock: FakeClock,
    ) : NetSpeedLearner {
        override fun recordStall(
            bucket: String,
            handle: Long?,
            stallMbps: Double,
            fileMbps: Double,
            lineMbps: Double?,
        ): VeraStallVerdict {
            val v = VeraNetSpeedCore.verdict(bucket, stallMbps, fileMbps, lineMbps)
            val wrote = core.recordStall(bucket, handle, stallMbps, fileMbps, clock.wallMs, lineMbps)
            return if (!wrote) (if (v == VeraStallVerdict.COUNTS) VeraStallVerdict.INVALID else v) else VeraStallVerdict.COUNTS
        }

        override fun recordHealthy(bucket: String, handle: Long?, downMbps: Double) {
            core.recordHealthy(bucket, handle, downMbps, clock.wallMs)
        }

        override fun recordPlayed(bucket: String, handle: Long?, fileMbps: Double) {
            core.recordPlayed(bucket, handle, fileMbps, clock.wallMs)
        }
    }

    private val defaultChoices = listOf(
        VeraQualityChoice("#/player/4k", "4K · HDR", 2160, 24.0, current = true),
        VeraQualityChoice("#/player/1080-hi", "1080p", 1080, 14.0, current = false),
        VeraQualityChoice("#/player/1080-fit", "1080p", 1080, 6.0, current = false),
        VeraQualityChoice("#/player/720", "720p", 720, 4.0, current = false),
    )

    /**
     * Feeds [VeraThroughput] with warmup + contiguous reads at approximately [mbps] for [durationMs],
     * advancing [clock] as bytes arrive.
     */
    private fun feedThroughput(
        throughput: VeraThroughput,
        clock: FakeClock,
        epoch: Int,
        mbps: Double,
        durationMs: Long,
        includeWarmup: Boolean = false,
    ) {
        if (includeWarmup) {
            throughput.onRead(clock.nowMs, clock.nowMs + 10L, 512 * 1024, epoch)
            clock.advance(10L)
        }
        val chunkBytes = 64 * 1024
        val chunkMs = ((chunkBytes * 8.0) / (mbps * 1000.0)).toLong().coerceAtLeast(5L)
        var elapsed = 0L
        while (elapsed < durationMs) {
            val dt = minOf(chunkMs, durationMs - elapsed).coerceAtLeast(1L)
            val scaledBytes = ((chunkBytes.toDouble() * dt) / chunkMs).toInt().coerceAtLeast(1024)
            throughput.onRead(clock.nowMs, clock.nowMs + dt, scaledBytes, epoch)
            clock.advance(dt)
            elapsed += dt
        }
    }

    private fun tickPlaying(
        engine: PlaybackHealthEngine,
        posMs: Long,
        bufMs: Long = posMs + 30_000L,
        durationMs: Long = 3_600_000L,
        inPip: Boolean = false,
    ): PlaybackHealthEngine.TickResult = engine.onTick(
        PlaybackHealthEngine.TickInput(
            playbackState = PlaybackState.READY,
            isPlaying = true,
            currentPositionMs = posMs,
            bufferedPositionMs = bufMs,
            durationMs = durationMs,
            inPip = inPip,
        ),
    )

    private fun tickBuffering(
        engine: PlaybackHealthEngine,
        posMs: Long,
        bufMs: Long = posMs,
        durationMs: Long = 3_600_000L,
        inPip: Boolean = false,
    ): PlaybackHealthEngine.TickResult = engine.onTick(
        PlaybackHealthEngine.TickInput(
            playbackState = PlaybackState.BUFFERING,
            isPlaying = false,
            currentPositionMs = posMs,
            bufferedPositionMs = bufMs,
            durationMs = durationMs,
            inPip = inPip,
        ),
    )

    // -----------------------------------------------------------------------------------------------
    // 1. Two-minute smooth playback proof (PLAYED_PROOF_MS) and reset on stall or network change
    // -----------------------------------------------------------------------------------------------

    @Test
    fun twoMinutesSmoothPlaybackEmitsRecordPlayedOnceAndResetsOnStallOrNetworkChange() {
        val clock = FakeClock()
        val throughput = VeraThroughput()
        val learner = CoreLearner(clock = clock)
        // Start with a previously low VPN limit (10 Mbit/s -> 6.0 Mbit/s cap)
        learner.core.recordHealthy("vpn", 10L, 10.0, clock.wallMs)
        assertEquals(6.0, learner.core.budget("vpn", 10L, clock.wallMs)!!.cap, 0.0)

        val engine = PlaybackHealthEngine(
            throughput = throughput,
            qualities = defaultChoices,
            initialFileMbps = 15.0,
            learner = learner,
            clock = { clock.nowMs },
            nanoClock = { clock.nanoNs },
        )
        engine.onStarted(initialOnline = true, initialBucket = "vpn", initialHandle = 10L)
        clock.advance(800L)
        engine.onIsPlayingChanged(true)

        // Play smoothly for 90 s: not yet 120 s
        clock.advance(90_000L)
        val r90 = tickPlaying(engine, 90_000L)
        assertFalse(r90.effects.any { it is PlaybackHealthEngine.Effect.RecordPlayed })

        // A brief non-bandwidth stall (server silent, 0 recentMbps) resets smoothFromMs
        engine.onPlaybackStateChanged(PlaybackState.BUFFERING, playWhenReady = true)
        engine.onIsPlayingChanged(false)
        clock.advance(1_000L)
        engine.onPlaybackStateChanged(PlaybackState.READY, playWhenReady = true)
        engine.onIsPlayingChanged(true)

        // 40 s later (total played = 130 s, but only 40 s since stall): must NOT prove yet
        clock.advance(40_000L)
        val r130 = tickPlaying(engine, 130_000L)
        assertFalse(r130.effects.any { it is PlaybackHealthEngine.Effect.RecordPlayed })

        // Switch network to Wi-Fi (handle 20L): resets smoothFromMs again!
        engine.onCapabilitiesChanged("wifi", 20L)
        clock.advance(119_500L)
        val rBefore = tickPlaying(engine, 249_500L)
        assertFalse(rBefore.effects.any { it is PlaybackHealthEngine.Effect.RecordPlayed })

        // Cross 120 s on Wi-Fi -> emits RecordPlayed for 15.0 Mbit/s and raises Wi-Fi budget
        clock.advance(500L)
        val rProved = tickPlaying(engine, 250_000L)
        val playedEffects = rProved.effects.filterIsInstance<PlaybackHealthEngine.Effect.RecordPlayed>()
        assertEquals(1, playedEffects.size)
        assertEquals("wifi", playedEffects[0].bucket)
        assertEquals(20L, playedEffects[0].handle)
        assertEquals(15.0, playedEffects[0].fileMbps, 0.0)

        val wifiBudget = learner.core.budget("wifi", 20L, clock.wallMs)
        assertNotNull(wifiBudget)
        assertTrue("expected Wi-Fi cap >= 15.0 Mbit/s, got ${wifiBudget!!.cap}", wifiBudget.cap >= 15.0)
        // VPN budget was NOT polluted by Wi-Fi smooth playback
        assertEquals(6.0, learner.core.budget("vpn", 10L, clock.wallMs)!!.cap, 0.0)

        // Subsequent ticks never emit RecordPlayed a second time
        clock.advance(130_000L)
        val rAgain = tickPlaying(engine, 380_000L)
        assertFalse(rAgain.effects.any { it is PlaybackHealthEngine.Effect.RecordPlayed })
    }

    // -----------------------------------------------------------------------------------------------
    // 2. Wi-Fi -> mobile handoff -> stale bursts dropped -> stall -> 15 s healthy lockout -> RecordHealthy
    // -----------------------------------------------------------------------------------------------

    @Test
    fun wifiToMobileHandoffDropsStaleBurstsEnforces15sHealthyLockoutThenRecordsHealthy() {
        val clock = FakeClock()
        val throughput = VeraThroughput()
        val learner = CoreLearner(clock = clock)
        val engine = PlaybackHealthEngine(
            throughput = throughput,
            qualities = defaultChoices,
            initialFileMbps = 20.0,
            learner = learner,
            clock = { clock.nowMs },
            nanoClock = { clock.nanoNs },
        )
        engine.onStarted(initialOnline = true, initialBucket = "wifi", initialHandle = 101L)
        val wifiEpoch = throughput.onOpen(120L, askedIn = throughput.epochNow(), connectedIn = throughput.epochNow())
        feedThroughput(throughput, clock, wifiEpoch, mbps = 60.0, durationMs = 2_000L, includeWarmup = true)
        assertNotNull(throughput.networkMedianMbps())
        assertTrue(throughput.networkMedianMbps()!! > 45.0)

        engine.onIsPlayingChanged(true)
        clock.advance(2_000L)

        // Handoff Wi-Fi (101L) -> mobile data (202L): old Wi-Fi bursts & reads are dropped
        engine.onCapabilitiesChanged("mobile data", 202L)
        feedThroughput(throughput, clock, wifiEpoch, mbps = 60.0, durationMs = 1_000L) // stale Wi-Fi socket reads ignored
        assertNull("stale Wi-Fi samples must be dropped on handoff", throughput.networkMedianMbps())
        assertNull("stale Wi-Fi lineMbps must be dropped on handoff", throughput.lineMbps(clock.nowMs))
        assertEquals(0.0, throughput.recentMbps(clock.nowMs), 0.0)

        // Fresh socket on mobile data runs slowly (~8 Mbit/s < 20 Mbit/s file)
        val mobileEpoch = throughput.onOpen(150L, askedIn = throughput.epochNow(), connectedIn = throughput.epochNow())
        feedThroughput(throughput, clock, mobileEpoch, mbps = 8.0, durationMs = 4_000L, includeWarmup = true)

        // Short stall (600 ms): triggers learnStall on endStall (does NOT increment bandwidthStalls since < 2s)
        engine.onPlaybackStateChanged(PlaybackState.BUFFERING, playWhenReady = true)
        engine.onIsPlayingChanged(false)
        clock.advance(600L)
        val endEffects = engine.onPlaybackStateChanged(PlaybackState.READY, playWhenReady = true)
        engine.onIsPlayingChanged(true)

        val stallRecs = endEffects.filterIsInstance<PlaybackHealthEngine.Effect.RecordStall>()
        assertEquals(1, stallRecs.size)
        assertEquals("mobile data", stallRecs[0].bucket)
        assertEquals(VeraStallVerdict.COUNTS, stallRecs[0].verdict)
        val afterStall = learner.core.sample("mobile data")
        assertNotNull(afterStall)
        assertTrue("mobile data learned speed dropped near ~8 Mbit/s, got ${afterStall!!.mbps}", afterStall.mbps < 10.0)

        // Connection recovers to 30 Mbit/s on mobile data, but < 15 s of playing since stall -> locked out!
        feedThroughput(throughput, clock, mobileEpoch, mbps = 30.0, durationMs = 3_000L)
        clock.advance(10_000L) // 13 s played since stall (< 15 s lockout)
        val lockedTick = tickPlaying(engine, 25_000L)
        assertFalse(
            "healthy write must be blocked during 15 s lockout",
            lockedTick.effects.any { it is PlaybackHealthEngine.Effect.RecordHealthy },
        )

        // Advance past 15 s of playing since stall -> RecordHealthy succeeds and raises mobile data estimate
        clock.advance(3_000L) // 16 s played since stall (>= 15 s)
        val unlockedTick = tickPlaying(engine, 28_000L)
        val healthyRecs = unlockedTick.effects.filterIsInstance<PlaybackHealthEngine.Effect.RecordHealthy>()
        assertEquals(1, healthyRecs.size)
        assertEquals("mobile data", healthyRecs[0].bucket)
        assertEquals(202L, healthyRecs[0].handle)
        assertTrue("expected healthy downMbps > 10, got ${healthyRecs[0].downMbps}", healthyRecs[0].downMbps > 10.0)
        assertTrue(
            "core mobile data sample should rise after healthy write",
            learner.core.sample("mobile data")!!.mbps > afterStall.mbps,
        )

        // Also verify closing during lockout suppresses forceClosing RecordHealthy
        val clock2 = FakeClock()
        val t2 = VeraThroughput()
        val l2 = CoreLearner(clock = clock2)
        val e2 = PlaybackHealthEngine(throughput = t2, initialFileMbps = 20.0, learner = l2, clock = { clock2.nowMs }, nanoClock = { clock2.nanoNs })
        e2.onStarted(true, "mobile data", 303L)
        val ep2 = t2.onOpen(100L)
        e2.onIsPlayingChanged(true)
        feedThroughput(t2, clock2, ep2, mbps = 8.0, durationMs = 4_000L, includeWarmup = true)
        e2.onPlaybackStateChanged(PlaybackState.BUFFERING, playWhenReady = true)
        e2.onIsPlayingChanged(false)
        clock2.advance(500L)
        e2.onPlaybackStateChanged(PlaybackState.READY, playWhenReady = true)
        e2.onIsPlayingChanged(true)
        clock2.advance(5_000L) // only 5 s after stall
        val closeRes = e2.onClosing()
        assertFalse(
            "forceClosing must respect 15 s healthy lockout",
            closeRes.effects.any { it is PlaybackHealthEngine.Effect.RecordHealthy },
        )
    }

    // -----------------------------------------------------------------------------------------------
    // 3. Offline for 120 s -> FinishWithFailure; back online before 120 s -> Reopen + 60 s cooldown
    // -----------------------------------------------------------------------------------------------

    @Test
    fun offlineFor120sFinishesWithFailure() {
        val clock = FakeClock()
        val learner = CoreLearner(clock = clock)
        val engine = PlaybackHealthEngine(learner = learner, clock = { clock.nowMs }, nanoClock = { clock.nanoNs })
        engine.onStarted(true, "wifi", 1L)
        engine.onIsPlayingChanged(true)
        clock.advance(5_000L)

        val lostEffects = engine.onNetworkLost()
        assertEquals(listOf(PlaybackHealthEngine.Effect.EvictPool), lostEffects)
        assertFalse(engine.online)

        clock.advance(20_000L)
        val failed = engine.onFailed(isOwnFatal = true, isFatalTransient = true)
        assertTrue(failed.handled)
        assertTrue(engine.waiting)
        assertEquals(listOf(PlaybackHealthEngine.Effect.ScheduleGiveUp(100_000L)), failed.effects)

        // While waiting, UI shows "Waiting for the connection…" with Close button
        val tickRes = tickBuffering(engine, 5_000L)
        assertEquals("Waiting for the connection…", tickRes.ui.bannerText)
        assertTrue(tickRes.ui.showCloseButton)

        // In PiP, banner is suppressed
        val pipRes = tickBuffering(engine, 5_000L, inPip = true)
        assertNull(pipRes.ui.bannerText)
        assertFalse(pipRes.ui.showCloseButton)

        // 100 s later (120 s offline total): giveUp fires FinishWithFailure
        clock.advance(100_000L)
        val giveUpEffects = engine.onGiveUpTimeout()
        assertEquals(listOf(PlaybackHealthEngine.Effect.FinishWithFailure), giveUpEffects)
        assertFalse(engine.waiting)
        assertEquals("gave up", engine.stats()!!["outcome"])
    }

    @Test
    fun backOnlineBefore120sTriggersReopenWith60sCooldown() {
        val clock = FakeClock()
        val learner = CoreLearner(clock = clock)
        val engine = PlaybackHealthEngine(learner = learner, clock = { clock.nowMs }, nanoClock = { clock.nanoNs })
        engine.onStarted(true, "wifi", 1L)
        engine.onIsPlayingChanged(true)
        clock.advance(3_000L)

        engine.onEpisodeStarted(VeraCause.RESET, bufferedPositionMs = 15_000L, currentPositionMs = 10_000L)
        engine.onRetried()
        engine.onNetworkLost()
        clock.advance(10_000L)
        val failed = engine.onFailed(isOwnFatal = true, isFatalTransient = true)
        assertTrue(failed.handled)
        assertTrue(engine.waiting)

        // Network returns after 30 s total offline -> CancelGiveUp + Reopen
        clock.advance(20_000L)
        val backEffects = engine.onNetworkBack("wifi", 2L)
        assertFalse(engine.waiting)
        assertTrue(engine.online)
        assertTrue(backEffects.contains(PlaybackHealthEngine.Effect.EvictPool))
        assertTrue(backEffects.contains(PlaybackHealthEngine.Effect.CancelGiveUp))
        assertTrue(backEffects.contains(PlaybackHealthEngine.Effect.Reopen))

        // While reopening & buffering, UI says "Reconnecting…" without Close button
        val reconUi = tickBuffering(engine, 10_000L, bufMs = 15_000L)
        assertEquals("Reconnecting…", reconUi.ui.bannerText)
        assertFalse(reconUi.ui.showCloseButton)

        // Buffer advances past bufferedAtError + 1000 -> recovered with 60 s reopen cooldown
        clock.advance(2_000L)
        val recTick = tickPlaying(engine, 10_500L, bufMs = 20_000L)
        assertTrue(recTick.effects.contains(PlaybackHealthEngine.Effect.MarkRecovered))
        assertTrue(recTick.effects.contains(PlaybackHealthEngine.Effect.ScheduleReopenCooldown(60_000L)))
        assertNull(recTick.ui.bannerText)
        assertEquals("reopened", engine.stats()!!["outcome"])

        // Another failure BEFORE 60 s cooldown finishes is NOT reopened
        val tooSoon = engine.onFailed(isOwnFatal = true, isFatalTransient = true)
        assertFalse("reopen must be rate-limited during 60 s cooldown", tooSoon.handled)

        // After 60 s cooldown elapses, a later transient failure CAN reopen again
        engine.onReopenCooldownElapsed()
        val afterCooldown = engine.onFailed(isOwnFatal = true, isFatalTransient = true)
        assertTrue("reopen must work again after 60 s cooldown", afterCooldown.handled)
        assertTrue(afterCooldown.effects.contains(PlaybackHealthEngine.Effect.Reopen))
    }

    // -----------------------------------------------------------------------------------------------
    // 4. Late-subtitle onReloading() 60 s exemption prevents false bandwidth stall learning
    // -----------------------------------------------------------------------------------------------

    @Test
    fun reloading60sExemptionPreventsFalseStallAndBandwidthLearning() {
        val clock = FakeClock()
        val throughput = VeraThroughput()
        val learner = CoreLearner(clock = clock)
        val engine = PlaybackHealthEngine(
            throughput = throughput,
            qualities = defaultChoices,
            initialFileMbps = 24.0,
            learner = learner,
            clock = { clock.nowMs },
            nanoClock = { clock.nanoNs },
        )
        engine.onStarted(true, "wifi", 1L)
        val ep = throughput.onOpen(100L)
        engine.onIsPlayingChanged(true)
        feedThroughput(throughput, clock, ep, mbps = 6.0, durationMs = 3_000L, includeWarmup = true)

        // Late subtitle triggers reload (ExoPlayer pauses playback while buffering the rebuilt media item)
        engine.onReloading()
        engine.onPlaybackStateChanged(PlaybackState.BUFFERING, playWhenReady = true)
        engine.onIsPlayingChanged(false)
        clock.advance(12_000L)
        val reloadTick = tickBuffering(engine, 3_000L)
        assertTrue("reload buffering must not record stalls", reloadTick.effects.none { it is PlaybackHealthEngine.Effect.RecordStall })
        assertNull("reload buffering must not show downgrade pill", reloadTick.ui.downgradeChoice)
        assertEquals(0L, engine.stallSince)
        assertNull("learner must remain untouched during reload", learner.core.sample("wifi"))

        // STATE_READY clears reloadAt so a genuine stall afterward IS tracked
        engine.onPlaybackStateChanged(PlaybackState.READY, playWhenReady = true)
        engine.onIsPlayingChanged(true)
        assertEquals(0L, engine.reloadAt)
        feedThroughput(throughput, clock, ep, mbps = 6.0, durationMs = 3_000L)
        engine.onPlaybackStateChanged(PlaybackState.BUFFERING, playWhenReady = true)
        engine.onIsPlayingChanged(false)
        assertTrue("genuine stall after READY must start", engine.stallSince > 0L)
        clock.advance(2_500L)
        val realTick = tickBuffering(engine, 6_000L)
        assertTrue(realTick.effects.any { it is PlaybackHealthEngine.Effect.RecordStall })

        // Also verify 60 s expiry if STATE_READY never arrives
        engine.onPlaybackStateChanged(PlaybackState.READY, playWhenReady = true)
        engine.onIsPlayingChanged(true)
        engine.onReloading()
        engine.onIsPlayingChanged(false)
        clock.advance(PlaybackHealthEngine.RELOAD_MS + 1L)
        assertFalse(engine.reloadWait(clock.nowMs))
        engine.onPlaybackStateChanged(PlaybackState.BUFFERING, playWhenReady = true)
        assertTrue("stall after 60 s reload exemption must be tracked", engine.stallSince > 0L)
    }

    // -----------------------------------------------------------------------------------------------
    // 5. Downgrade pill (2 stalls / >=10 s stall), 30 s smooth auto-hide, dismissal, TV toast
    // -----------------------------------------------------------------------------------------------

    @Test
    fun downgradeOfferedAfterTwoStallsAutoHidesAfter30sSmoothAndDismissalSuppressesReoffer() {
        val clock = FakeClock()
        val throughput = VeraThroughput()
        val learner = CoreLearner(clock = clock)
        val engine = PlaybackHealthEngine(
            throughput = throughput,
            qualities = defaultChoices,
            initialFileMbps = 24.0,
            tv = false,
            learner = learner,
            clock = { clock.nowMs },
            nanoClock = { clock.nanoNs },
        )
        engine.onStarted(true, "wifi", 1L)
        val ep = throughput.onOpen(100L)
        engine.onIsPlayingChanged(true)
        // Sustained ~10 Mbit/s wire across a full 10 s window on a 24 Mbit/s 4K file
        feedThroughput(throughput, clock, ep, mbps = 10.5, durationMs = 10_000L, includeWarmup = true)

        // Stall #1 (3 s): writes to learner ONCE across multiple 500 ms ticks (VeraStallGate), no downgrade yet
        engine.onPlaybackStateChanged(PlaybackState.BUFFERING, playWhenReady = true)
        engine.onIsPlayingChanged(false)
        feedThroughput(throughput, clock, ep, mbps = 10.5, durationMs = 2_500L)
        val s1t1 = tickBuffering(engine, 10_000L)
        assertEquals(1, s1t1.effects.count { it is PlaybackHealthEngine.Effect.RecordStall })
        assertNull("no downgrade on single 2.5 s stall", s1t1.ui.downgradeChoice)

        feedThroughput(throughput, clock, ep, mbps = 10.5, durationMs = 500L)
        val s1t2 = tickBuffering(engine, 10_000L)
        assertEquals("stallGate prevents duplicate writes in same stall", 0, s1t2.effects.count { it is PlaybackHealthEngine.Effect.RecordStall })
        assertNull(s1t2.ui.downgradeChoice)

        engine.onPlaybackStateChanged(PlaybackState.READY, playWhenReady = true)
        engine.onIsPlayingChanged(true)
        feedThroughput(throughput, clock, ep, mbps = 10.5, durationMs = 10_000L)

        // Stall #2 (2.5 s): 2nd bandwidth stall triggers downgrade candidate (1080p 6 Mbit/s fits 60% of ~10.5 on a VPN, 70% on Wi-Fi)
        engine.onPlaybackStateChanged(PlaybackState.BUFFERING, playWhenReady = true)
        engine.onIsPlayingChanged(false)
        feedThroughput(throughput, clock, ep, mbps = 10.5, durationMs = 2_500L)
        val s2 = tickBuffering(engine, 20_000L)
        assertNotNull("2nd bandwidth stall must offer downgrade", s2.ui.downgradeChoice)
        assertEquals("#/player/1080-fit", s2.ui.downgradeChoice!!.link)

        // Resume smooth playback: pill stays visible for 29.5 s, then auto-hides at 30 s
        engine.onPlaybackStateChanged(PlaybackState.READY, playWhenReady = true)
        engine.onIsPlayingChanged(true)
        val smooth0 = tickPlaying(engine, 7_500L) // starts smoothSince
        assertNotNull(smooth0.ui.downgradeChoice)

        clock.advance(29_500L)
        val smooth29 = tickPlaying(engine, 37_000L)
        assertNotNull("pill stays visible before 30 s smooth", smooth29.ui.downgradeChoice)

        clock.advance(500L)
        val smooth30 = tickPlaying(engine, 37_500L)
        assertNull("pill auto-hides after 30 s smooth playback", smooth30.ui.downgradeChoice)

        // Stall #3 re-offers downgrade, then user dismisses it -> never re-offered again
        feedThroughput(throughput, clock, ep, mbps = 10.0, durationMs = 3_000L)
        engine.onPlaybackStateChanged(PlaybackState.BUFFERING, playWhenReady = true)
        clock.advance(2_500L)
        val s3 = tickBuffering(engine, 40_500L)
        assertNotNull(s3.ui.downgradeChoice)

        val dismissedUi = engine.onDowngradeDismissed()
        assertNull(dismissedUi.downgradeChoice)

        engine.onPlaybackStateChanged(PlaybackState.READY, playWhenReady = true)
        feedThroughput(throughput, clock, ep, mbps = 10.0, durationMs = 3_000L)
        engine.onPlaybackStateChanged(PlaybackState.BUFFERING, playWhenReady = true)
        clock.advance(11_000L)
        val s4 = tickBuffering(engine, 43_500L)
        assertNull("dismissal must permanently suppress re-offer", s4.ui.downgradeChoice)
    }

    @Test
    fun single10sStallOffersDowngradeAndTvEmitsOneShotToast() {
        val clock = FakeClock()
        val throughput = VeraThroughput()
        val learner = CoreLearner(clock = clock)
        val tvEngine = PlaybackHealthEngine(
            throughput = throughput,
            qualities = defaultChoices,
            initialFileMbps = 24.0,
            tv = true,
            learner = learner,
            clock = { clock.nowMs },
            nanoClock = { clock.nanoNs },
        )
        tvEngine.onStarted(true, "wifi", 1L)
        val ep = throughput.onOpen(100L)
        tvEngine.onIsPlayingChanged(true)
        feedThroughput(throughput, clock, ep, mbps = 10.5, durationMs = 10_000L, includeWarmup = true)

        tvEngine.onPlaybackStateChanged(PlaybackState.BUFFERING, playWhenReady = true)
        tvEngine.onIsPlayingChanged(false)
        // Sustained ~10.5 Mbit/s wire for 10 s while buffering a 24 Mbit/s file
        feedThroughput(throughput, clock, ep, mbps = 10.5, durationMs = 10_000L)
        val t10 = tickBuffering(tvEngine, 10_000L)
        assertNull("TV never renders phone downgrade pill", t10.ui.downgradeChoice)
        val toasts = t10.effects.filterIsInstance<PlaybackHealthEngine.Effect.ShowTvDowngradeToast>()
        assertEquals(1, toasts.size)
        assertEquals("#/player/1080-fit", toasts[0].choice.link)

        // Next tick does NOT re-emit the TV toast
        clock.advance(500L)
        val t10b = tickBuffering(tvEngine, 4_000L)
        assertTrue(t10b.effects.none { it is PlaybackHealthEngine.Effect.ShowTvDowngradeToast })
    }

    // -----------------------------------------------------------------------------------------------
    // 6. RetryEpisodeTracker (loader thread contract)
    // -----------------------------------------------------------------------------------------------

    @Test
    fun retryEpisodeTrackerEnforcesStartEpisodeOfflineLowAheadRetryAfterRefusedAndFatal() {
        val clock = FakeClock(nowMs = 1_000L)
        // Deterministic jitter returning ms + 123 so we can verify when jitter is applied
        val tracker = RetryEpisodeTracker(clock = { clock.nowMs }, jitter = { it + 123L })
        val ioErr = IOException("boom")

        // 1. Not playing yet: START_MS = 15 s
        val prePlay = RetrySnapshot(online = true, offlineSince = 0L, backAt = 0L, playing = false, aheadMs = 0L)
        val t1 = tracker.onLoadError(VeraCause.TIMEOUT, ioErr, loadTaskId = 1L, bytesLoaded = 0L, retryAfterMs = null, snapshot = prePlay)
        assertEquals(VeraCause.TIMEOUT, t1.episodeStarted)
        assertTrue(t1.evictPool)
        assertEquals(RetryDecision.RetryAfter(500L), t1.decision)
        assertTrue(tracker.shouldKeepRetrying())

        // Retry-After honored before playing
        clock.advance(1_000L)
        val t2 = tracker.onLoadError(VeraCause.HTTP_429, ioErr, loadTaskId = 1L, bytesLoaded = 0L, retryAfterMs = 7_000L, snapshot = prePlay)
        assertNull(t2.episodeStarted)
        assertFalse(t2.evictPool)
        assertEquals(RetryDecision.RetryAfter(7_000L), t2.decision)

        // Past START_MS (15 s) while not playing -> GiveUp
        clock.advance(15_001L)
        val t3 = tracker.onLoadError(VeraCause.TIMEOUT, ioErr, loadTaskId = 1L, bytesLoaded = 0L, retryAfterMs = null, snapshot = prePlay)
        assertEquals(RetryDecision.GiveUp, t3.decision)
        assertTrue(t3.fatal)
        assertEquals(true to true, tracker.matchFatal(ioErr))
        assertFalse(tracker.shouldKeepRetrying())

        // 2. Playing with high aheadMs vs LOW_AHEAD_MS across EPISODE_MS (60 s)
        tracker.reset()
        val highBuf = RetrySnapshot(online = true, offlineSince = 0L, backAt = 0L, playing = true, aheadMs = 20_000L)
        val expectedDelays = listOf(500L, 1000L, 2000L, 4000L, 8000L)
        for (i in expectedDelays.indices) {
            val out = tracker.onLoadError(VeraCause.RESET, ioErr, loadTaskId = 2L, bytesLoaded = 0L, retryAfterMs = null, snapshot = highBuf)
            assertEquals("try ${i + 1}", RetryDecision.RetryAfter(expectedDelays[i]), out.decision)
            assertTrue(out.evictPool)
            clock.advance(1_000L)
        }
        // Try 6 (> DELAYS.size) caps at DELAYS.last() (8000 ms) with jitter (+123 ms)
        val t6 = tracker.onLoadError(VeraCause.DNS, ioErr, loadTaskId = 2L, bytesLoaded = 0L, retryAfterMs = null, snapshot = highBuf)
        assertEquals(RetryDecision.RetryAfter(8123L), t6.decision)
        assertFalse(t6.evictPool)

        // Past EPISODE_MS (60 s), while aheadMs >= LOW_AHEAD_MS (5 s), keeps retrying capped at 8000 + jitter!
        clock.advance(25_000L) // < 30 s gap so same episode, advance in two steps past 60 s total
        tracker.onLoadError(VeraCause.DNS, ioErr, loadTaskId = 2L, bytesLoaded = 0L, retryAfterMs = null, snapshot = highBuf)
        clock.advance(25_000L)
        tracker.onLoadError(VeraCause.DNS, ioErr, loadTaskId = 2L, bytesLoaded = 0L, retryAfterMs = null, snapshot = highBuf)
        clock.advance(20_000L) // total episode age = 75 s > 60 s
        val stillHighBuf = tracker.onLoadError(VeraCause.DNS, ioErr, loadTaskId = 2L, bytesLoaded = 0L, retryAfterMs = null, snapshot = highBuf)
        assertEquals("buffer >= LOW_AHEAD_MS keeps retrying past EPISODE_MS", RetryDecision.RetryAfter(8123L), stillHighBuf.decision)

        // Retry-After overrides jitter even after DELAYS.size
        val withRetryAfter = tracker.onLoadError(VeraCause.HTTP_5XX, ioErr, loadTaskId = 2L, bytesLoaded = 0L, retryAfterMs = 12_000L, snapshot = highBuf)
        assertEquals(RetryDecision.RetryAfter(12_000L), withRetryAfter.decision)

        // Once aheadMs drops below LOW_AHEAD_MS (5 s) past EPISODE_MS -> GiveUp
        val lowBuf = highBuf.copy(aheadMs = 4_999L)
        val giveUpPlaying = tracker.onLoadError(VeraCause.DNS, ioErr, loadTaskId = 2L, bytesLoaded = 0L, retryAfterMs = null, snapshot = lowBuf)
        assertEquals(RetryDecision.GiveUp, giveUpPlaying.decision)
        assertTrue(giveUpPlaying.fatal)

        // 3. Offline: retries every 2 s up to OFFLINE_MS (120 s), then GiveUp
        tracker.reset()
        val offlineAt = clock.nowMs
        val offSnap = RetrySnapshot(online = false, offlineSince = offlineAt, backAt = 0L, playing = true, aheadMs = 0L)
        val off1 = tracker.onLoadError(VeraCause.DNS, ioErr, loadTaskId = 3L, bytesLoaded = 0L, retryAfterMs = null, snapshot = offSnap)
        assertEquals(RetryDecision.RetryAfter(2000L), off1.decision)
        clock.advance(RetryEpisodeTracker.OFFLINE_MS + 1L)
        val offLate = tracker.onLoadError(VeraCause.DNS, ioErr, loadTaskId = 3L, bytesLoaded = 0L, retryAfterMs = null, snapshot = offSnap)
        assertEquals(RetryDecision.GiveUp, offLate.decision)

        // 4. Refused (403/404/410/RANGE): single retry (1000 ms), then GiveUp
        tracker.reset()
        val onlineSnap = RetrySnapshot(online = true, offlineSince = 0L, backAt = 0L, playing = true, aheadMs = 10_000L)
        val ref1 = tracker.onLoadError(VeraCause.HTTP_403, ioErr, loadTaskId = 4L, bytesLoaded = 0L, retryAfterMs = null, snapshot = onlineSnap)
        assertEquals(RetryDecision.RetryAfter(1000L), ref1.decision)
        val ref2 = tracker.onLoadError(VeraCause.HTTP_403, ioErr, loadTaskId = 4L, bytesLoaded = 0L, retryAfterMs = null, snapshot = onlineSnap)
        assertEquals(RetryDecision.GiveUp, ref2.decision)
        assertEquals(true to false, tracker.matchFatal(ioErr))

        // 5. Fatal (401/416/TLS/UNREADABLE): immediate GiveUp
        tracker.reset()
        val fat = tracker.onLoadError(VeraCause.HTTP_401, ioErr, loadTaskId = 5L, bytesLoaded = 0L, retryAfterMs = null, snapshot = onlineSnap)
        assertEquals(RetryDecision.GiveUp, fat.decision)
        assertTrue(fat.fatal)

        // 6. Unknown non-transient (OTHER / HTTP_OTHER): DelegateDefault + shouldKeepRetrying() == false
        tracker.reset()
        val unk = tracker.onLoadError(VeraCause.OTHER, ioErr, loadTaskId = 6L, bytesLoaded = 0L, retryAfterMs = null, snapshot = onlineSnap)
        assertEquals(RetryDecision.DelegateDefault, unk.decision)
        assertFalse(tracker.shouldKeepRetrying())

        // 7. parseRetryAfterMs clamps 1..30 s
        assertEquals(1_000L, RetryEpisodeTracker.parseRetryAfterMs("0"))
        assertEquals(5_000L, RetryEpisodeTracker.parseRetryAfterMs(" 5 "))
        assertEquals(30_000L, RetryEpisodeTracker.parseRetryAfterMs("120"))
        assertNull(RetryEpisodeTracker.parseRetryAfterMs("Wed, 21 Oct 2026 07:28:00 GMT"))
        assertNull(RetryEpisodeTracker.parseRetryAfterMs(null))
    }

    // -----------------------------------------------------------------------------------------------
    // 7. gaveUpOnBandwidth(), trouble(), stats(), and closing outcomes
    // -----------------------------------------------------------------------------------------------

    // A broken file, or one the decoder can't play, isn't the connection's doing (StreamRetrySpec.lean, withSlowConnection)
    @Test
    fun aSlowConnectionIsNotBlamedForAFileThatDoesNotPlay() {
        listOf(
            PlaybackException.ERROR_CODE_PARSING_CONTAINER_MALFORMED, PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
            PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED, PlaybackException.ERROR_CODE_PARSING_MANIFEST_UNSUPPORTED,
            PlaybackException.ERROR_CODE_DECODER_INIT_FAILED, PlaybackException.ERROR_CODE_DECODING_FAILED,
            PlaybackException.ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES, PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED,
        ).forEach { assertFalse(PlaybackException.getErrorCodeName(it), veraBlamesConnection(it)) }
        listOf(
            PlaybackException.ERROR_CODE_UNSPECIFIED, PlaybackException.ERROR_CODE_TIMEOUT, PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
            PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_FAILED, PlaybackException.ERROR_CODE_IO_NETWORK_CONNECTION_TIMEOUT,
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
        ).forEach { assertTrue(PlaybackException.getErrorCodeName(it), veraBlamesConnection(it)) }
    }

    @Test
    fun gaveUpOnBandwidthTroubleAndStatsReportAccurateDiagnostics() {
        val clock = FakeClock()
        val throughput = VeraThroughput()
        val learner = CoreLearner(clock = clock)
        val engine = PlaybackHealthEngine(
            throughput = throughput,
            qualities = defaultChoices,
            initialFileMbps = 20.0,
            learner = learner,
            clock = { clock.nowMs },
            nanoClock = { clock.nanoNs },
        )
        engine.onStarted(true, "wifi", 1L)
        // Set exact file size + duration: 150 MB over 60 s = 20 Mbit/s
        engine.updateMediaInfo(fileSizeBytes = 150_000_000L, durationMs = 60_000L)
        assertEquals(20.0, engine.fileMbps(), 0.01)

        val ep = throughput.onOpen(420L)
        clock.advance(6_000L) // slow start > 5 s
        assertTrue("first frame > 5 s is trouble", engine.onFirstFrame())
        engine.onIsPlayingChanged(true)
        assertTrue(engine.trouble())
        assertFalse("no stall yet -> not gaveUpOnBandwidth", engine.gaveUpOnBandwidth())

        // Feed slow wire (~8 Mbit/s) and suffer a 3 s stall + error episode with 2 retries -> recovered
        feedThroughput(throughput, clock, ep, mbps = 8.0, durationMs = 4_000L, includeWarmup = true)
        engine.onEpisodeStarted(VeraCause.TIMEOUT, bufferedPositionMs = 18_000L, currentPositionMs = 10_000L)
        engine.onRetried()
        engine.onRetried()
        engine.onPlaybackStateChanged(PlaybackState.BUFFERING, playWhenReady = true)
        engine.onIsPlayingChanged(false)
        clock.advance(3_000L)
        tickBuffering(engine, 10_000L, bufMs = 18_000L, durationMs = 60_000L)
        engine.onPlaybackStateChanged(PlaybackState.READY, playWhenReady = true)
        engine.onIsPlayingChanged(true)
        tickPlaying(engine, 10_500L, bufMs = 25_000L, durationMs = 60_000L)

        assertTrue("online + slow stall < 90% of file -> gaveUpOnBandwidth", engine.gaveUpOnBandwidth())

        val s = engine.stats()
        assertNotNull(s)
        assertEquals(6, s!!["startSeconds"])
        assertEquals(1, s["stalls"])
        assertEquals(3, s["stallSeconds"])
        assertEquals(3, s["stallMax"])
        assertEquals(2, s["retries"])
        assertEquals(1, s["recoveries"])
        assertEquals("recovered", s["outcome"])
        assertEquals("timeout", s["cause"])
        assertEquals("wifi", s["network"])
        assertEquals(8, s["aheadSeconds"])
        assertEquals(20, s["mbps"])
        assertEquals(420, s["ttfbMs"])
        assertEquals(1, s["netCounted"])
        assertNotNull(s["downMbps"])
        assertNotNull(s["stallMbps"])
        assertNotNull(s["lineMbps"])

        // Offline makes gaveUpOnBandwidth false
        engine.onNetworkLost()
        assertFalse("offline playback must not report gaveUpOnBandwidth", engine.gaveUpOnBandwidth())

        // Closing while reconnecting stamps "closed while reconnecting"
        val clock2 = FakeClock()
        val e2 = PlaybackHealthEngine(learner = CoreLearner(clock = clock2), clock = { clock2.nowMs }, nanoClock = { clock2.nanoNs })
        e2.onStarted(true, "wifi", 1L)
        e2.onIsPlayingChanged(true)
        clock2.advance(1_000L)
        e2.onEpisodeStarted(VeraCause.RESET, bufferedPositionMs = 5_000L, currentPositionMs = 1_000L)
        e2.onRetried()
        val closing = e2.onClosing(durationMs = 120_000L)
        assertNotNull(closing.troubleStats)
        assertEquals("closed while reconnecting", closing.troubleStats!!["outcome"])
        assertEquals(1, closing.tallyPlayedSeconds)
    }

    // -----------------------------------------------------------------------------------------------
    // 8. The loading screen's offer (SlowStartSpec.lean)
    // -----------------------------------------------------------------------------------------------

    private class Loading(
        val clock: FakeClock,
        val throughput: VeraThroughput,
        val learner: CoreLearner,
        val engine: PlaybackHealthEngine,
    )

    private fun loading(tv: Boolean = false, fileMbps: Double = 24.0, network: String = "wifi", online: Boolean = true): Loading {
        val clock = FakeClock()
        val throughput = VeraThroughput()
        val learner = CoreLearner(clock = clock)
        val engine = PlaybackHealthEngine(
            throughput = throughput,
            qualities = defaultChoices,
            lighter = listOf(
                VeraQualityChoice("#/player/4k-web", "4K", 2160, 15.0, current = false),
                VeraQualityChoice("#/player/1080-web", "1080p", 1080, 5.0, current = false),
                VeraQualityChoice("#/player/720-web", "720p", 720, 2.0, current = false),
            ),
            initialFileMbps = fileMbps, tv = tv, learner = learner, clock = { clock.nowMs }, nanoClock = { clock.nanoNs },
        )
        engine.onStarted(online, network, 1L)
        throughput.onOpen(100L)
        return Loading(clock, throughput, learner, engine)
    }

    /** The second after which the loading screen offered something, and what; null after 40 */
    private fun Loading.offerAt(mbps: Double, seconds: Int = 40): Pair<Int, VeraQualityChoice>? {
        for (s in 1..seconds) {
            if (mbps > 0.0) feedThroughput(throughput, clock, 0, mbps, 1_000L) else clock.advance(1_000L)
            tickBuffering(engine, 0L).ui.downgradeChoice?.let { return s to it }
        }
        return null
    }

    @Test
    fun aFarTooSlowConnectionIsOfferedALighterStreamWithinSeconds() {
        val l = loading()
        val (at, choice) = l.offerAt(8.0)!!
        assertTrue("offered after $at s", at in 5..9)
        assertEquals("the best that fits 70% of 8 Mbit/s", "#/player/1080-web", choice.link)
        assertEquals(5.6, l.engine.offerBudgetMbps, 0.3)
        assertTrue(l.engine.offerFromStart)
        assertFalse(l.engine.sameResolution(choice))

        // A lighter copy in the same resolution, when that fits
        val same = loading(fileMbps = 60.0)
        val copy = same.offerAt(23.0)!!.second
        assertEquals("#/player/4k-web", copy.link)
        assertTrue(same.engine.sameResolution(copy))
    }

    @Test
    fun theLoadingScreenSaysNothingWithoutAReason() {
        assertNull("30 Mbit/s carries 24", loading().offerAt(30.0))
        assertNull("nothing received", loading().offerAt(0.0))
        assertNull("bitrate unknown", loading(fileMbps = 0.0).offerAt(3.0))
        assertNull("no network", loading(online = false).offerAt(3.0))
        assertNull("nothing fits", loading().offerAt(1.0))
        assertNull("a TV's one notice is for stops", loading(tv = true).offerAt(3.0))
        val told = loading()
        assertNotNull(told.offerAt(8.0))
        told.engine.onDowngradeDismissed()
        assertNull("dismissed", told.offerAt(3.0))
    }

    @Test
    fun theLoadingScreensOfferTeachesNothingAndCountsAsNoStop() {
        val l = loading()
        assertNotNull(l.offerAt(8.0))
        assertNull(l.learner.core.sample("wifi"))
        assertNull("no stop in the log", l.engine.stats()!!["stalls"])
        assertFalse(l.engine.gaveUpOnBandwidth())
        // The picture comes after all: the offer stays for a while, and goes once it plays smoothly
        l.engine.onIsPlayingChanged(true)
        assertNotNull(tickPlaying(l.engine, 1_000L).ui.downgradeChoice)
        l.clock.advance(30_000L)
        assertNull(tickPlaying(l.engine, 31_000L).ui.downgradeChoice)
    }

    /** The player draws its first picture as soon as it has it, long before it can play: that's still a slow start */
    @Test
    fun aFirstPictureThatDoesntMoveYetIsStillASlowStart() {
        val l = loading()
        feedThroughput(l.throughput, l.clock, 0, 3.0, 2_000L)
        assertTrue(l.engine.onFirstFrame())
        val (after, choice) = l.offerAt(3.0)!!
        assertTrue("offered ${after + 2} s after the start", after + 2 in 5..9)
        assertEquals("#/player/720-web", choice.link)
        assertTrue(l.engine.offerFromStart)

        // Loaded and waiting for the viewer, or playing: not a slow start any more
        val paused = loading()
        repeat(9) {
            feedThroughput(paused.throughput, paused.clock, 0, 3.0, 1_000L)
            assertNull(paused.engine.onTick(PlaybackHealthEngine.TickInput(PlaybackState.READY, false, 0L, 2_000L, 3_600_000L, false)).ui.downgradeChoice)
        }
        val playing = loading()
        playing.engine.onIsPlayingChanged(true)
        playing.clock.advance(500L)
        playing.engine.onIsPlayingChanged(false)
        assertNull("its stops have an offer of their own", playing.offerAt(3.0, seconds = 9))
    }

    /** One long stop: the offer comes at ten seconds, before the 15 s a stop now waits at most */
    @Test
    fun oneLongStopIsOfferedALighterStreamBeforeItEnds() {
        val l = loading()
        l.engine.onIsPlayingChanged(true)
        feedThroughput(l.throughput, l.clock, 0, 12.0, 4_000L)
        l.engine.onPlaybackStateChanged(PlaybackState.BUFFERING, playWhenReady = true)
        l.engine.onIsPlayingChanged(false)
        val (at, _) = l.offerAt(12.0)!!
        assertEquals(10, at)
        assertFalse("a stop's offer is the viewer's choice of stream", l.engine.offerFromStart)
    }

    /** The speed goes up and down while it waits: what the button says stays what a tap gets, until the next stop */
    @Test
    fun aStopKeepsItsOffer() {
        val clock = FakeClock()
        val throughput = VeraThroughput()
        val engine = PlaybackHealthEngine(
            throughput = throughput,
            lighter = listOf(
                VeraQualityChoice("#/player/8", "1080p", 1080, 8.0, current = false),
                VeraQualityChoice("#/player/3", "720p", 720, 3.0, current = false),
            ),
            initialFileMbps = 24.0, tv = false, learner = CoreLearner(clock = clock), clock = { clock.nowMs }, nanoClock = { clock.nanoNs },
        )
        engine.onStarted(true, "wifi", 1L)
        throughput.onOpen(100L)
        val l = Loading(clock, throughput, CoreLearner(clock = clock), engine)
        fun stop() {
            engine.onPlaybackStateChanged(PlaybackState.BUFFERING, playWhenReady = true)
            engine.onIsPlayingChanged(false)
        }
        engine.onIsPlayingChanged(true)
        feedThroughput(throughput, clock, 0, 14.0, 4_000L)
        stop()
        assertEquals("#/player/8", l.offerAt(14.0)!!.second.link)
        val budget = engine.offerBudgetMbps
        repeat(12) {
            feedThroughput(throughput, clock, 0, 5.0, 1_000L)
            assertEquals("#/player/8", tickBuffering(engine, 0L).ui.downgradeChoice?.link)
        }
        assertEquals(budget, engine.offerBudgetMbps, 0.0)
        engine.onPlaybackStateChanged(PlaybackState.READY, playWhenReady = true)
        engine.onIsPlayingChanged(true)
        feedThroughput(throughput, clock, 0, 5.0, 4_000L)
        stop()
        repeat(4) { feedThroughput(throughput, clock, 0, 5.0, 1_000L); tickBuffering(engine, 0L) }
        assertEquals("#/player/3", tickBuffering(engine, 0L).ui.downgradeChoice?.link)
    }
}
