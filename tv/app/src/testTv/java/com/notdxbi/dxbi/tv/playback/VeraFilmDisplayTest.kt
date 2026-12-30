package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.TrackGroup
import androidx.media3.common.Tracks
import androidx.media3.exoplayer.Renderer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Proxy
import java.util.PriorityQueue

/** Exercises [VeraFilmCore], [VeraHeldRenderer] and [VeraStartGate] against a fake display that answers late, never, twice or flaps. */
class VeraFilmDisplayTest {
    private val modes4k = listOf(
        VeraMode(1, 3840, 2160, 60000),
        VeraMode(2, 3840, 2160, 59940),
        VeraMode(3, 3840, 2160, 50000),
        VeraMode(6, 3840, 2160, 25000),
        VeraMode(7, 3840, 2160, 24000),
        VeraMode(8, 3840, 2160, 23976),
    )

    private class FakePort(
        override val sdk: Int = 31,
        private var pref: Int = 2,
        var currentModes: List<VeraMode> = emptyList(),
        var currentId: Int = 1,
    ) : VeraFilmPort {
        override val displayId: Int = 0
        var clock: Long = 0L
        var windowPref: Int = 0
        var windowWrites: Int = 0
        var windowAlive: Boolean = true
        var listener: ((Int) -> Unit)? = null
        var listenCalls: Int = 0
        var unlistenCalls: Int = 0
        var noisyEnabled: Boolean = true
        val noisyChanges = mutableListOf<Boolean>()
        var shutterVisible: Boolean? = null
        val logs = mutableListOf<String>()

        private class Scheduled(val at: Long, val seq: Long, val action: Runnable) : Comparable<Scheduled> {
            override fun compareTo(other: Scheduled) = compareValuesBy(this, other, { it.at }, { it.seq })
        }
        private val queue = PriorityQueue<Scheduled>()
        private var seq = 0L

        override fun preference(): Int = pref
        override fun modes(homeId: Int): List<VeraMode> = currentModes
        override fun currentModeId(): Int = currentId
        override fun preferredModeId(): Int = windowPref
        override fun setPreferredModeId(id: Int) {
            windowPref = id
            windowWrites++
        }
        override fun canTouchWindow(): Boolean = windowAlive
        override fun listen(onChanged: (Int) -> Unit) {
            listenCalls++
            listener = onChanged
        }
        override fun unlisten() {
            unlistenCalls++
            listener = null
        }
        override fun now(): Long = clock
        override fun post(action: Runnable) {
            queue.add(Scheduled(clock, seq++, action))
        }
        override fun postDelayed(action: Runnable, delayMs: Long) {
            queue.add(Scheduled(clock + delayMs, seq++, action))
        }
        override fun removeCallbacks(action: Runnable) {
            queue.removeAll { it.action === action }
        }
        override fun removeAllCallbacks() {
            queue.clear()
        }
        override fun log(message: String) { logs += message }
        override fun sound(changing: Boolean) {
            noisyEnabled = !changing
            noisyChanges += !changing
        }
        override fun setShutterVisible(visible: Boolean) { shutterVisible = visible }

        fun pendingCount(): Int = queue.size

        fun displayChangesTo(modeId: Int) {
            currentId = modeId
            listener?.invoke(displayId)
        }

        /** Runs all callbacks due at or before [targetMs] in order. */
        fun advanceTo(targetMs: Long) {
            while (queue.isNotEmpty() && queue.peek()!!.at <= targetMs) {
                val next = queue.poll()!!
                clock = next.at
                next.action.run()
            }
            clock = maxOf(clock, targetMs)
        }
    }

    private fun core(port: FakePort, switch: Boolean = false, shared: VeraFilmShared = VeraFilmShared()) = VeraFilmCore(port, switch, shared)

    @Test fun `display answers late and twice keeps settle anchored to first answer`() {
        val port = FakePort(currentModes = modes4k)
        val film = core(port)
        assertTrue(film.may)
        assertFalse(film.gate.open)
        // (nothing is changed on the player before the TV is asked for something)
        assertTrue(port.noisyChanges.isEmpty())
        film.onRenderedFirstFrame()
        assertEquals(true, port.shutterVisible)

        // MKV reports 23.976
        film.frameTime!!(1, 41_708_333L)
        port.advanceTo(0)
        assertEquals(8, port.windowPref)
        assertFalse(film.gate.open)
        assertFalse(port.noisyEnabled)

        // Display answers at 900 ms, then answers a second time at 1500 ms
        port.advanceTo(900)
        port.displayChangesTo(8)
        assertFalse(film.gate.open)
        port.advanceTo(1500)
        port.displayChangesTo(8)
        assertFalse(film.gate.open)

        // Must stay closed at 2899 ms, open at 2900 ms (900 + 2000), not 3500
        port.advanceTo(2899)
        assertFalse(film.gate.open)
        assertEquals(true, port.shutterVisible)

        port.advanceTo(2900)
        assertTrue(film.gate.open)
        assertEquals(false, port.shutterVisible)
        assertEquals(8, port.windowPref)
        assertFalse(port.noisyEnabled)

        // Audio-becoming-noisy turns back on 1000 ms after gate opens
        port.advanceTo(3899)
        assertFalse(port.noisyEnabled)
        port.advanceTo(3900)
        assertTrue(port.noisyEnabled)
    }

    @Test fun `display never answers refuses at 3s and blacklists mode for next player`() {
        val port = FakePort(currentModes = modes4k)
        val shared = VeraFilmShared()
        val film = core(port, shared = shared)
        film.frameTime!!(1, 41_708_333L)
        port.advanceTo(0)
        assertEquals(8, port.windowPref)

        port.advanceTo(2999)
        assertFalse(film.gate.open)
        assertEquals(8, port.windowPref)

        port.advanceTo(3000)
        assertTrue(film.gate.open)
        assertEquals(0, port.windowPref)
        assertTrue(8 in shared.refused)
        assertNull(shared.held)
        assertTrue(port.logs.any { it.contains("refused") })
        film.release()

        // Next player with same 23.976 skips the refused mode (picks 24 fps mode 7 instead)
        val port2 = FakePort(currentModes = modes4k).also { it.clock = 4000 }
        val film2 = core(port2, shared = shared)
        film2.frameTime!!(1, 41_708_333L)
        port2.advanceTo(4000)
        assertEquals(7, port2.windowPref)

        // (that one doesn't come either: a TV that never changes isn't waited for a third time)
        port2.advanceTo(7000)
        assertTrue(film2.gate.open)
        film2.release()
        val port3 = FakePort(currentModes = modes4k).also { it.clock = 8000 }
        val film3 = core(port3, shared = shared)
        film3.frameTime!!(1, 40_000_000L)
        port3.advanceTo(8000)
        assertTrue(film3.gate.open)
        assertEquals(0, port3.windowWrites)
        assertTrue(port3.noisyChanges.isEmpty())
    }

    @Test fun `display that loses mode after 3s refuses immediately per refused_lets_go`() {
        val port = FakePort(currentModes = modes4k)
        val shared = VeraFilmShared()
        val film = core(port, shared = shared)
        film.frameTime!!(1, 41_708_333L)
        port.advanceTo(0)

        port.advanceTo(500); port.displayChangesTo(8)
        port.advanceTo(1500); port.displayChangesTo(1)
        port.advanceTo(2900); port.displayChangesTo(8)
        port.advanceTo(3999)
        assertFalse(film.gate.open)

        // Dropping back to mode 1 after CHANGE_MS (3000 ms) refuses immediately
        port.advanceTo(4000); port.displayChangesTo(1)
        port.advanceTo(4000)
        assertTrue(film.gate.open)
        assertEquals(0, port.windowPref)
        assertTrue(8 in shared.refused)
    }

    @Test fun `display that flaps within 3s and settles late finishes within 5s limit`() {
        val port = FakePort(currentModes = modes4k)
        val film = core(port)
        film.frameTime!!(1, 41_708_333L)
        port.advanceTo(0)

        port.advanceTo(500); port.displayChangesTo(8)
        port.advanceTo(1500); port.displayChangesTo(1)
        port.advanceTo(2999); port.displayChangesTo(8)
        port.advanceTo(4998)
        assertFalse(film.gate.open)

        port.advanceTo(4999)
        assertTrue(film.gate.open)
        assertEquals(8, port.windowPref)
    }

    /** The same modes under new numbers, as Android gives them to a TV that was off or unplugged */
    private val renumbered = modes4k.map { it.copy(id = it.id + 100) }

    @Test fun `a TV that comes back with new numbers for its modes is recognized`() {
        val port = FakePort(currentModes = modes4k)
        val film = core(port)
        film.frameTime!!(1, 41_708_333L)
        port.advanceTo(400)
        port.currentModes = renumbered
        port.displayChangesTo(108)
        assertEquals(108, port.windowPref)
        port.advanceTo(2399)
        assertFalse(film.gate.open)
        port.advanceTo(2400)
        assertTrue(film.gate.open)
        assertEquals(108, port.windowPref)

        // Off for the night: other numbers again, and the film still asks for its own mode
        film.leave()
        assertEquals(0, port.windowPref)
        port.currentModes = modes4k.map { it.copy(id = it.id + 200) }
        port.displayChangesTo(201)
        port.advanceTo(90_000)
        film.back()
        assertEquals(208, port.windowPref)
    }

    @Test fun `background drops the request, and coming back asks and waits again`() {
        val port = FakePort(currentModes = modes4k)
        val shared = VeraFilmShared()
        val film = core(port, shared = shared)
        film.frameTime!!(1, 41_708_333L)
        port.advanceTo(0)
        assertEquals(8, port.windowPref)

        port.advanceTo(200); port.displayChangesTo(8)
        port.advanceTo(300)
        film.leave()
        assertEquals(0, port.windowPref)
        assertTrue(film.gate.open)
        assertNull(shared.held)

        port.advanceTo(1300)
        assertTrue(port.noisyEnabled)
        port.advanceTo(1500); port.displayChangesTo(1)

        // (sound that starts while HDMI is gone would fail the stream)
        port.advanceTo(5000)
        film.back()
        assertEquals(8, port.windowPref)
        assertFalse(film.gate.open)
        assertFalse(port.noisyEnabled)
        assertEquals(1 to 8, shared.held)
        port.advanceTo(5600); port.displayChangesTo(8)
        port.advanceTo(7599)
        assertFalse(film.gate.open)
        port.advanceTo(7600)
        assertTrue(film.gate.open)
        port.advanceTo(8600)
        assertTrue(port.noisyEnabled)
    }

    @Test fun `a TV too slow to wake up starts the film without its mode, and the next film asks again`() {
        val port = FakePort(currentModes = modes4k)
        val shared = VeraFilmShared()
        val film = core(port, shared = shared)
        film.frameTime!!(1, 41_708_333L)
        port.advanceTo(500); port.displayChangesTo(8)
        port.advanceTo(2500)
        film.leave()
        port.displayChangesTo(1)
        port.advanceTo(9000)
        film.back()
        port.advanceTo(12_000)
        assertTrue(film.gate.open)
        assertEquals(0, port.windowPref)
        assertTrue(shared.refused.isEmpty())
    }

    @Test fun `coming back to a film without a request waits for nothing`() {
        val port = FakePort(currentModes = modes4k)
        val film = core(port)
        film.frameTime!!(1, 16_666_667L)
        port.advanceTo(0)
        film.leave()
        port.currentId = 2
        port.listener!!(0)
        film.back()
        assertTrue(film.gate.open)
        assertEquals(0, port.windowWrites)
        assertTrue(port.noisyChanges.isEmpty())
    }

    @Test fun `left before the rate is known, the film asks and waits on return`() {
        val port = FakePort(currentModes = modes4k)
        val film = core(port)
        film.leave()
        film.frameTime!!(1, 41_708_333L)
        port.advanceTo(0)
        assertEquals(0, port.windowPref)
        assertTrue(film.gate.open)
        film.back()
        assertEquals(8, port.windowPref)
        assertFalse(film.gate.open)
    }

    @Test fun `a second stream while the TV still changes keeps the request, so the TV changes once`() {
        val shared = VeraFilmShared()
        val p1 = FakePort(currentModes = modes4k)
        val f1 = core(p1, shared = shared)
        f1.frameTime!!(1, 41_708_333L)
        p1.advanceTo(300)
        f1.release()

        // The TV hasn't changed yet
        val p2 = FakePort(currentModes = modes4k).also { it.clock = 500 }
        val f2 = core(p2, shared = shared)
        assertEquals(8, p2.windowPref)
        p2.advanceTo(900); p2.displayChangesTo(8)
        f2.frameTime!!(1, 41_708_333L)
        p2.advanceTo(1200)
        // (it has the mode, but no picture yet)
        assertFalse(f2.gate.open)
        p2.advanceTo(2899)
        assertFalse(f2.gate.open)
        p2.advanceTo(2900)
        assertTrue(f2.gate.open)
        assertEquals(1, p2.windowWrites)
        f2.release()

        // Long after: the TV went home, and nothing is asked before the file says its rate
        val p3 = FakePort(currentModes = modes4k).also { it.clock = 60_000 }
        val f3 = core(p3, shared = shared)
        assertEquals(0, p3.windowPref)
        f3.release()
    }

    @Test fun `a gate that opened by itself still gives picture and sound back`() {
        val port = FakePort(currentModes = modes4k)
        val film = core(port)
        film.onRenderedFirstFrame()
        assertFalse(film.gate.lets())
        // The main thread stands still for 9 s, then says the rate and goes on
        port.clock = 9000
        assertTrue(film.gate.lets())
        film.onTracksChanged(Tracks(listOf(video(-1f))))
        assertEquals(false, port.shutterVisible)
        assertTrue(film.gate.open)
    }

    private fun video(rate: Float) = Tracks.Group(
        TrackGroup(Format.Builder().setId("1").setSampleMimeType("video/avc").setFrameRate(rate).build()), false, intArrayOf(C.FORMAT_HANDLED), booleanArrayOf(true),
    )

    @Test fun `sound only, and a video without a rate, start at once`() {
        val sound = Tracks.Group(TrackGroup(Format.Builder().setId("1").setSampleMimeType("audio/mp4a-latm").build()), false, intArrayOf(C.FORMAT_HANDLED), booleanArrayOf(true))
        for (group in listOf(sound, video(-1f))) {
            val port = FakePort(currentModes = modes4k)
            val film = core(port)
            film.onTracksChanged(Tracks.EMPTY)
            assertFalse(film.gate.open)
            film.onTracksChanged(Tracks(listOf(group)))
            assertTrue(film.gate.open)
            assertEquals(0, port.windowWrites)
        }
    }

    @Test fun `release mid-wait cancels every timer, opens gate and ignores late display changes`() {
        val port = FakePort(currentModes = modes4k)
        val film = core(port)
        film.frameTime!!(1, 41_708_333L)
        port.advanceTo(0)
        assertFalse(film.gate.open)
        assertTrue(port.pendingCount() > 0)

        film.release()
        assertTrue(film.gate.open)
        assertEquals(0, port.pendingCount())
        assertEquals(1, port.unlistenCalls)

        val writes = port.windowWrites
        port.advanceTo(10_000)
        film.onDisplayChanged(0)
        assertEquals(writes, port.windowWrites)
    }

    @Test fun `next episode same rate keeps mode without waiting, different switches straight, unknown clears old window`() {
        val shared = VeraFilmShared()

        // Episode 1: 23.976 (mode 8)
        val p1 = FakePort(currentModes = modes4k)
        val f1 = core(p1, shared = shared)
        f1.frameTime!!(1, 41_708_333L)
        p1.advanceTo(0)
        p1.advanceTo(500); p1.displayChangesTo(8)
        p1.advanceTo(2500)
        assertTrue(f1.gate.open)
        f1.release()

        // Episode 2: same 23.976 -> requests 8 from init, no wait
        val p2 = FakePort(currentModes = modes4k, currentId = 8)
        val f2 = core(p2, shared = shared)
        assertEquals(8, p2.windowPref)
        f2.frameTime!!(1, 41_708_333L)
        p2.advanceTo(0)
        assertEquals(8, p2.windowPref)
        assertTrue(f2.gate.open)
        f2.release()

        // Episode 3: 25 fps (mode 6) -> straight from 8 to 6, home stays 1
        val p3 = FakePort(currentModes = modes4k, currentId = 8)
        val f3 = core(p3, shared = shared)
        assertEquals(8, p3.windowPref)
        f3.frameTime!!(1, 40_000_000L)
        p3.advanceTo(0)
        assertEquals(6, p3.windowPref)
        assertFalse(f3.gate.open)
        p3.advanceTo(600); p3.displayChangesTo(6)
        p3.advanceTo(2600)
        assertTrue(f3.gate.open)
        assertEquals(1 to 6, shared.held)
        f3.release()

        // Episode 4: unknown rate -> clears Ep 3's window, waits for home (1) + 2s
        val p4 = FakePort(currentModes = modes4k, currentId = 6)
        val f4 = core(p4, shared = shared)
        f4.onTracksChanged(Tracks(listOf(Tracks.Group(TrackGroup(Format.Builder().setId("1").setSampleMimeType("video/avc").build()), false, intArrayOf(C.FORMAT_HANDLED), booleanArrayOf(true)))))
        assertEquals(0, p4.windowPref)
        assertEquals(0, p3.windowPref)
        assertFalse(f4.gate.open)
        assertNull(shared.held)
        p4.advanceTo(700); p4.displayChangesTo(1)
        p4.advanceTo(2699)
        assertFalse(f4.gate.open)
        p4.advanceTo(2700)
        assertTrue(f4.gate.open)
    }

    @Test fun `not allowed leaves window, listener, extractors and renderers completely untouched`() {
        for (port in listOf(
            FakePort(sdk = 31, pref = 0, currentModes = modes4k), // Never
            FakePort(sdk = 31, pref = 1, currentModes = modes4k), // Seamless only
            FakePort(sdk = 30, pref = 2, currentModes = modes4k), // API < 31 with switch off
            FakePort(sdk = 31, pref = 2, currentModes = listOf(VeraMode(1, 3840, 2160, 60000))), // Single mode
        )) {
            val film = core(port, switch = false)
            assertFalse(film.may)
            assertNull(film.frameTime)
            assertEquals(0, port.windowWrites)
            assertEquals(0, port.listenCalls)
            val renderer = fakeRenderer(C.TRACK_TYPE_AUDIO).first
            assertSame(renderer, film.held(renderer))
            assertTrue(port.noisyChanges.isEmpty())
            film.release()
            assertEquals(0, port.unlistenCalls)
        }
    }

    @Test fun `garbage default duration on track 1 does not suppress valid track 2`() {
        val port = FakePort(currentModes = modes4k)
        val film = core(port)
        film.frameTime!!(1, 100L) // nonsense (< 4ms)
        port.advanceTo(0)
        assertEquals(0, port.windowPref)
        film.frameTime!!(2, 41_708_333L)
        port.advanceTo(0)
        assertEquals(8, port.windowPref)
    }

    @Test fun `a film the TV already suits changes nothing on the player`() {
        val port = FakePort(currentModes = modes4k)
        val film = core(port)
        film.frameTime!!(1, 16_666_667L) // 60 fps, already at mode 1
        port.advanceTo(0)
        assertTrue(film.gate.open)
        assertEquals(0, port.windowPref)
        port.advanceTo(5000)
        assertTrue(port.noisyChanges.isEmpty())
    }

    @Test fun `start gate opens after 8s even when clock starts at 0`() {
        var now = 0L
        val gate = VeraStartGate(open = false, clock = { now })
        assertFalse(gate.lets())
        now = 7999L
        assertFalse(gate.lets())
        now = 8000L
        assertTrue(gate.lets())
        assertTrue(gate.open)
    }

    @Test fun `held audio skips render while closed, held video still renders first frame but is not ready`() {
        var now = 0L
        val gate = VeraStartGate(open = false, clock = { now })
        val (audioRaw, audioCalls) = fakeRenderer(C.TRACK_TYPE_AUDIO, ready = true)
        val (videoRaw, videoCalls) = fakeRenderer(C.TRACK_TYPE_VIDEO, ready = true)
        val audio = VeraHeldRenderer(audioRaw, gate)
        val video = VeraHeldRenderer(videoRaw, gate)

        audio.render(0L, 0L)
        assertFalse(audio.isReady)
        assertEquals(0, audioCalls.count { it == "render" })

        video.render(0L, 0L)
        assertFalse(video.isReady)
        assertEquals(1, videoCalls.count { it == "render" })

        // Self-opening fallback at 8 s
        now = 8000L
        assertTrue(audio.isReady)
        assertTrue(video.isReady)
        audio.render(1000L, 8_000_000L)
        assertEquals(1, audioCalls.count { it == "render" })
        assertNotNull(audio)
    }

    private fun fakeRenderer(trackType: Int, ready: Boolean = true): Pair<Renderer, MutableList<String>> {
        val calls = mutableListOf<String>()
        val r = Proxy.newProxyInstance(Renderer::class.java.classLoader, arrayOf(Renderer::class.java)) { _, m, _ ->
            calls += m.name
            when (m.name) {
                "getTrackType" -> trackType
                "isReady" -> ready
                "isEnded" -> false
                "getState" -> Renderer.STATE_STARTED
                "supportsFormat" -> 0
                "getName" -> "FakeRenderer"
                "getReadingPositionUs" -> C.TIME_END_OF_SOURCE
                else -> null
            }
        } as Renderer
        return r to calls
    }
}
