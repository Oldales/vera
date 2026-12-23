package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.abs
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The travelling blow, the loose tuft, the leading eyes, the breath and the Spiral's loops. Rules in LumiLifeSpec.lean. */
class LumiLifeTest {
    /** When a part first moves and when it is furthest, in ms after the star touches the tuft. */
    private fun beat(value: (Float) -> Float): Pair<Int, Int> {
        var start = -1
        var peak = 0
        var most = 0f
        for (ms in 0..240) {
            val v = value(ms / 1000f)
            if (start < 0 && v > 0.0001f) start = ms
            if (v > most + 1e-6f) {
                most = v
                peak = ms
            }
        }
        return start to peak
    }

    private fun assertTravels(parts: List<Pair<Int, Int>>) {
        for ((a, b) in parts.zipWithNext()) {
            assertTrue("$parts start in order", a.first < b.first)
            assertTrue("$parts peak in order", a.second < b.second)
            assertTrue("$parts overlap", b.first < a.second)
        }
    }

    @Test
    fun theBlowGoesFromTheTuftToTheCheeks() {
        val c = LumiCatch()
        fun at(part: () -> Float) = beat { s -> c.sample(s, LumiBodySize.DEFAULT); part() }
        assertTravels(listOf(at { c.wick }, at { -c.sy }, at { c.face }, at { c.cheeks }))
        val f = LumiFlarePose()
        fun flare(part: () -> Float) = beat { s -> f.sample(LumiFlarePose.LAND + s, false); part() }
        assertTravels(listOf(flare { f.wickDy }, flare { 1f - f.sy }, flare { f.faceY }, flare { f.puff - 1f }))
        for (ms in -300..1500) {
            c.sample(ms / 1000f, LumiBodySize.DEFAULT)
            if (ms <= 110 || ms >= 440) assertEquals("$ms", 0f, c.hop, 0.001f) else assertTrue(c.hop > 0f)
            if (ms !in -45..820) assertEquals("$ms", 0f, abs(c.sx) + abs(c.sy) + abs(c.wick) + abs(c.tilt) + abs(c.face) + c.cheeks + c.shut, 0.001f)
        }
    }

    @Test
    fun peekAndSpiralShareOneLandingNearlyAsHeavyAsFlares() {
        val c = LumiCatch()
        val still = LumiSpiralChoreo.Pose()
        val out = LumiSpiralChoreo.Pose()
        for (size in LumiBodySize.entries) {
            val spiral = LumiSpiralChoreo(bodySize = size)
            val peek = LumiPeek(LumiCatalog.accessoryOf(null), size)
            for (ms in 0..840 step 5) {
                c.sample(ms / 1000f, size)
                spiral.pose(LumiSpiralChoreo.HOME + ms, out)
                assertEquals(1f + c.sx, out.sx, 0.0001f)
                assertEquals(1f + c.sy, out.sy, 0.0001f)
                peek.sample(957f + ms)
                sampleSpiralHop(957f + ms - 440f, still, size)
                assertEquals(still.sx + c.sx, peek.pose.sx, 0.0001f)
                assertEquals(still.sy + c.sy, peek.pose.sy, 0.0001f)
            }
        }
        val flare = LumiFlarePose()
        flare.sample(LumiFlarePose.LAND + 0.11f, false)
        c.sample(0.105f, LumiBodySize.DEFAULT)
        assertTrue("${c.sy} next to ${flare.sy - 1f}", -c.sy < 1f - flare.sy && -c.sy > 0.8f * (1f - flare.sy))
        // A hat that covers the tuft takes the blow for it.
        val fitted = LumiSpiralChoreo(LumiCatalog.accessoryOf("acorn"))
        fitted.pose(LumiSpiralChoreo.HOME + 50f, out)
        assertEquals(0f, out.wickDy, 0.0001f)
    }

    @Test
    fun theTuftTrailsSwingsPastAndSettles() {
        val t = LumiTuft()
        var now = 0f
        var most = 0f
        var past = 0f
        fun run(seconds: Float, x: (Float) -> Float) {
            val from = now
            while (now < from + seconds) {
                now += DT
                t.follow(now, x(now - from), -81f, 1f)
                most = minOf(most, t.x)
                past = maxOf(past, t.x)
            }
        }
        run(0.1f) { 0f }
        assertEquals(0f, t.x, 0f)
        run(0.25f) { 14f * smoothstep(it / 0.25f) }
        assertTrue("it is behind: $most", most < -1f)
        run(3f) { 14f }
        assertTrue("and then swings past: $past", past > 0.5f)
        assertEquals(0f, t.x, 0.02f)
        assertEquals(0f, t.y, 0.02f)
    }

    @Test
    fun theTuftStaysOnTheHeadAndOnTheClock() {
        val t = LumiTuft()
        for (i in 0..400) {
            t.follow(i * DT, if (i / 7 % 2 == 0) 60f else -60f, if (i / 5 % 2 == 0) -40f else -110f, 1f)
            assertTrue(abs(t.x) <= LumiTuft.SIDE && abs(t.y) <= LumiTuft.DOWN + 0.1f * LumiTuft.SIDE)
        }
        val x = t.x
        val y = t.y
        t.follow(400 * DT, 900f, 900f, 1f)
        assertEquals("the second screen of a handover changes nothing", x, t.x, 0f)
        assertEquals(y, t.y, 0f)
        t.follow(400 * DT + 2f, 30f, -81f, 1f)
        assertEquals("after a gap in the clock it hangs still", 0f, abs(t.x) + abs(t.y), 0f)

        // 60 and 120 frames a second show the same swing.
        fun sway(hz: Int): Float {
            val s = LumiTuft()
            for (i in 0..hz) s.follow(i / hz.toFloat(), 9f * sin(i * 6f / hz), -81f, 1f)
            return s.x
        }
        assertEquals(sway(120), sway(60), 0.35f)
    }

    @Test
    fun theStarRidesTheLooseTuftUnlessAHatCoversIt() {
        fun widest(hatId: String, place: (LumiAccessoryPreset, Float, LumiTuft?) -> Triple<Float, Float, Float>): Float {
            val hat = LumiCatalog.accessoryOf(hatId)
            val tuft = LumiTuft()
            var most = 0f
            for (i in 0..240) {
                val now = i * DT
                val still = place(hat, now, null)
                val loose = place(hat, now, tuft)
                val bent = loose.third - still.third
                // The star goes where the tip goes, and the tip leans to the trailing side.
                assertEquals("$hatId at $now", bent, loose.first - still.first, 0.35f + 0.25f * abs(bent))
                most = maxOf(most, abs(bent))
            }
            return most
        }
        // Dragged from side to side on the spot.
        fun side(now: Float) = 10f * sin(now * 9f)
        val peek = { hat: LumiAccessoryPreset, now: Float, tuft: LumiTuft? ->
            val p = LumiPeek(hat).apply { sample(3000f, shift = side(now), tuft = tuft, clock = now) }.pose
            Triple(p.starX, p.starY, p.bend)
        }
        val spiral = { hat: LumiAccessoryPreset, now: Float, tuft: LumiTuft? ->
            val p = LumiSpiralChoreo.Pose()
            LumiSpiralChoreo(hat).pose(4200f, p, extraDx = side(now), tuft = tuft, clock = now)
            Triple(p.starX, p.starY, p.bend)
        }
        for (screen in listOf(peek, spiral)) {
            assertTrue(widest("none", screen) > 1.5f)
            assertTrue(widest("beret", screen) > 1.5f)
            assertEquals(0f, widest("acorn", screen), 0f)
            assertEquals(0f, widest("sailor", screen), 0f)
        }
        val tuft = LumiTuft()
        for (i in 0..30) tuft.follow(i * DT, i * 1f, -81f, 1f)
        val flare = LumiFlarePose().apply { sample(6f, false) }
        val x = flare.wickX
        flare.trail(tuft)
        assertTrue("behind a head that moves right", flare.wickX < x - 1f)
    }

    @Test
    fun theEyesAreCalmOnSlowFramesAndNeverTurnBackOnTheWay() {
        for (hz in listOf(120, 60, 40, 30, 25)) {
            val s = settled("lumi")
            s.pointerActive = true
            s.pointerX = 1f
            var last = s.eyeX
            repeat((0.16f * hz).toInt()) {
                s.step(1f / hz)
                assertTrue("$hz fps: ${s.eyeX} after $last", s.eyeX > last)
                last = s.eyeX
            }
            assertTrue("$hz fps", last > 0.8f)
        }
    }

    @Test
    fun lumiOnlyBlinksWithALookItMakes() {
        /** How many big looks across there were in five minutes, and how many of them came with a blink. */
        fun looks(held: Boolean): Pair<Int, Int> {
            val s = settled("lumi")
            var big = 0
            var blinked = 0
            repeat(300 * 120) {
                s.pointerActive = held
                s.pointerX = 0.4f
                val was = s.saccadeX
                val open = s.blinkClose == 0f
                s.step(DT)
                if (open && abs(s.saccadeX - was) > 0.5f) {
                    big++
                    if (s.blinkClose > 0f) blinked++
                }
            }
            return big to blinked
        }
        val (big, blinked) = looks(held = false)
        assertTrue("$big", big > 10)
        assertEquals(big, blinked)
        // One of its ordinary blinks may start in the same frame: about one look in 400.
        val (hidden, chance) = looks(held = true)
        assertTrue("$chance of $hidden", hidden > 10 && chance <= 3)
    }

    @Test
    fun theEyesArriveBeforeTheFaceAndTheFaceBeforeTheBody() {
        val s = settled("lumi")
        s.pointerActive = true
        s.pointerX = 1f
        s.pointerY = 0f
        val arrived = FloatArray(3) { -1f }
        var at = 0f
        while (at < 2f) {
            s.step(DT)
            at += DT
            listOf(s.eyeX, s.faceX, s.leanX).forEachIndexed { i, v -> if (arrived[i] < 0f && v > 0.8f) arrived[i] = at }
        }
        assertTrue(arrived.toList().toString(), arrived[0] > 0f && arrived[0] < 0.6f * arrived[1] && arrived[1] < 0.85f * arrived[2])
    }

    @Test
    fun theEyesNeverLeaveTheFace() {
        for (style in listOf("lumi", "lumi_flare", "lumi_spiral")) {
            val s = LumiStagePhysics.forStyle(style)
            for (i in 0..4000) {
                s.step(DT)
                s.pointerActive = i / 90 % 3 == 1
                s.pointerX = if (i / 45 % 2 == 0) 1f else -1f
                s.pointerY = if (i / 60 % 2 == 0) -1f else 0.68f
                for (live in listOf(0f, 0.5f, 1f)) {
                    assertTrue(abs(s.eyeDx(live, 40f)) <= LumiEyes.REACH_X)
                    assertTrue(abs(s.eyeDy(live, -40f)) <= LumiEyes.REACH_Y)
                }
            }
        }
    }

    @Test
    fun lumiLooksUpAtTheStarOnceAndNeverOverAFinger() {
        for (style in listOf("lumi", "lumi_flare")) {
            val from = if (style == "lumi") 1.95f else 3.95f
            val s = LumiStagePhysics.forStyle(style)
            var looks = 0
            var looking = false
            while (s.introElapsed < from + 2.4f) {
                s.step(DT)
                if (s.nap.glancing && !looking) looks++
                looking = s.nap.glancing
                if (s.introElapsed < from) assertFalse("$style not before the smile is over", looking)
            }
            assertEquals(style, 1, looks)

            val held = LumiStagePhysics.forStyle(style)
            while (held.introElapsed < from - 0.05f) held.step(DT)
            held.pressBody(0f)
            repeat(30) { held.step(DT) }
            held.releaseBody(lifted = false)
            repeat(120) {
                held.step(DT)
                assertFalse("$style: the moment has passed", held.nap.glancing)
            }
            val dressing = LumiStagePhysics.forStyle(style).apply { naps = false }
            repeat(720) {
                dressing.step(DT)
                assertFalse(dressing.nap.glancing)
            }
        }
    }

    @Test
    fun theBreathNeverStopsOrJumpsAndTheFaceIsLate() {
        val s = settled("lumi")
        var last = s.empty()
        var lastFace = s.empty(0.20f)
        repeat((3.8f / DT).toInt()) {
            s.step(DT)
            val now = s.empty()
            val face = s.empty(0.20f)
            assertTrue(now in 0f..1f)
            assertTrue(abs(now - last) < 0.02f && abs(face - lastFace) < 0.02f)
            last = now
            lastFace = face
        }
        // The face is where the chest was .20 s ago.
        val then = s.empty()
        repeat((0.20f / DT).toInt()) { s.step(DT) }
        assertEquals(then, s.empty(0.20f), 0.02f)
        s.pressBody(0f)
        repeat((1f / DT).toInt()) { s.step(DT) }
        assertEquals("deeper under a hand", 1.35f, s.depth, 0f)
    }

    @Test
    fun noTwoLoopsInARowAreAlikeAndEachComesHome() {
        val choreo = LumiSpiralChoreo()
        val p = LumiSpiralChoreo.Pose()
        fun trace(cycle: Int): List<Float> {
            val loop = LumiSpiralChoreo.loopAt((cycle + 0.5f) * LumiSpiralChoreo.CYCLE_MS / 1000f)
            return listOf(1500f, 1875f, 2200f, LumiSpiralChoreo.HOME + 300f).flatMap {
                choreo.pose(it, p, loop = loop)
                listOf(p.starX, p.starY, p.joy)
            }
        }
        for (cycle in 0..11) assertTrue("$cycle", trace(cycle) != trace(cycle + 1))
        assertEquals("the first is the one people know", 0, LumiSpiralChoreo.loopAt(0f))
        val same = LumiSpiralChoreo.Pose()
        for (loop in 0..4) for (ms in listOf(0f, 429f, LumiSpiralChoreo.HOME + 1f, LumiSpiralChoreo.HOME + 900f)) {
            choreo.pose(ms, p, loop = loop)
            choreo.pose(ms, same)
            assertEquals("$loop at $ms", same.starX, p.starX, 0.2f)
            assertEquals("$loop at $ms", same.starY, p.starY, 0.2f)
        }
    }

    private fun settled(style: String): LumiStagePhysics {
        val s = LumiStagePhysics.forStyle(style).apply { naps = false }
        while (s.introElapsed < 5f) s.step(DT)
        return s
    }

    private companion object {
        const val DT = 1f / 120f
    }
}
