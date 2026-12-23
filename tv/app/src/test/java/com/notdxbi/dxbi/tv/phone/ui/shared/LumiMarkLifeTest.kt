package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What little Lumi does by itself, how it answers a finger, and the quicker launch. Rules in LumiMarkSpec.lean. */
class LumiMarkLifeTest {
    private val dt = 1f / 120f
    private val ns = 1_000_000L

    /** Runs little Lumi the way LumiMark does, asleep between its moves. [each] sees every frame. */
    private fun run(
        p: LumiMarkPhysics, mood: LumiMood, seconds: Float, at: Map<Float, () -> Unit> = emptyMap(),
        frame: () -> Float = { dt }, each: (Float) -> Unit = {},
    ): Float {
        val todo = at.toSortedMap()
        var t = 0f
        var awake = 0f
        while (t < seconds) {
            while (todo.isNotEmpty() && todo.firstKey() <= t) todo.remove(todo.firstKey())!!()
            val wait = minOf(p.idleWaitS(mood), (if (todo.isEmpty()) seconds else todo.firstKey()) - t)
            if (wait > 0f) {
                p.skipIdle(wait)
                t += wait
                continue
            }
            val passed = frame()
            p.step(passed, mood)
            each(t)
            t += passed
            awake += passed
        }
        return awake / seconds
    }

    /** Everything that is drawn, in artwork units: one frame must never move it far. */
    private fun drawn(p: LumiMarkPhysics) = floatArrayOf(
        p.pose.sx * 68f, p.pose.sy * 81f, p.pose.bodyDy, p.pose.leanDeg, p.faceX + p.eyeDx, p.pose.faceY + p.eyeDy,
        p.pose.starX, p.pose.starY + p.pose.bodyDy, p.pose.starAngle, p.pose.bend, p.pose.wickDy, p.pose.puff * 10f,
    )

    private fun assertSmooth(name: String, mood: LumiMood, seconds: Float, touches: LumiMarkPhysics.() -> Map<Float, () -> Unit>) {
        val p = LumiMarkPhysics(mood)
        var last: FloatArray? = null
        run(p, mood, seconds, p.touches()) { t ->
            val now = drawn(p)
            last?.let { before ->
                for (i in now.indices) {
                    var d = abs(now[i] - before[i])
                    if (i == 8) d = minOf(d % 360f, 360f - d % 360f)   // a full turn is no jump
                    // A finger's push and a hop are fast: about 3 units in a 120 Hz frame. A tossed star turns 6.4 degrees.
                    val most = if (i == 8) 8f else 4f
                    assertTrue("$name: part $i moves $d in the frame at $t", d < most)
                }
            }
            last = now
        }
    }

    @Test
    fun looksRestAndComeHomeBeforeLumiSleeps() {
        for (looks in listOf(LumiMarkLook.AROUND, LumiMarkLook.SEARCH)) {
            for ((i, look) in looks.withIndex()) {
                val next = looks[(i + 1) % looks.size]
                assertFalse(
                    "look $i twice",
                    look.x(200f, 0f, 95f) == next.x(200f, 0f, 95f) && look.y(200f, 0f, 95f) == next.y(200f, 0f, 95f) &&
                        look.blinks.contentEquals(next.blinks),
                )
                assertEquals(0f, look.x(look.length, 170f, 430f), 0f)
                assertEquals(0f, look.y(look.length, 170f, 430f), 0f)
                assertTrue(look.blinks.all { it + 190f <= look.length })
                assertTrue(look.gap >= 1500f)
            }
        }
        assertEquals(23_400f, LumiMarkLook.cycle(LumiMarkLook.AROUND), 0f)
    }

    @Test
    fun theEyesGoFirstThenTheFaceThenTheBody() {
        val p = LumiMarkPhysics()
        val start = floatArrayOf(-1f, -1f, -1f)
        run(p, LumiMood.Idle, 3f) { t ->
            val face = p.faceX / 4.9f
            // How far each has gone of its own way.
            val gone = floatArrayOf((p.eyeDx + p.faceX) / 6.4f, face, p.pose.leanDeg / 2.4f)
            for (i in 0..2) if (start[i] < 0f && gone[i] > .5f) start[i] = t
        }
        assertTrue(start.toList().toString(), start[0] in 1.8f..1.95f && start[0] < start[1] - .05f && start[1] < start[2] - .05f)
    }

    @Test
    fun lumiSleepsBetweenItsMovesAndWakesForEveryOne() {
        val most = mapOf(LumiMood.Idle to .5f, LumiMood.Empty to .57f, LumiMood.Error to .7f, LumiMood.Party to .15f)
        for ((mood, share) in most) {
            val p = LumiMarkPhysics(mood)
            var moved = 0
            var before = 0f
            val awake = run(p, mood, 60f) {
                val now = abs(p.faceX) + abs(p.pose.faceY) + p.pose.lids
                if (before < .3f && now >= .3f) moved++
                before = now
            }
            println("$mood awake $awake, $moved moves in a minute")
            assertTrue("$mood is awake $awake", awake < share)
            assertTrue("$mood moved $moved times", moved >= if (mood == LumiMood.Error) 1 else 12)
        }
        assertEquals(0f, LumiMarkPhysics(LumiMood.Loading).idleWaitS(LumiMood.Loading), 0f)
    }

    @Test
    fun loadingTossesTheStarAndCatchesIt() {
        val p = LumiMarkPhysics(LumiMood.Loading)
        val sides = mutableListOf<Boolean>()
        var highest = 0f
        var turned = 0f
        var restY = Float.NaN
        run(p, LumiMood.Loading, 6f) { t ->
            val u = t % 1.5f
            if (restY.isNaN()) restY = p.pose.starY
            if (abs(u - .54f) < .001f || (u >= .54f && u < .54f + dt)) sides += p.pose.starX > 9.67f
            highest = minOf(highest, p.pose.starY - restY)
            turned = maxOf(turned, abs(p.pose.starAngle))
            // Never lower than its tuft.
            assertTrue("$t", p.pose.starY + 37f * p.pose.starSize <= (-81f + p.pose.wickDy) * p.pose.sy - 3.9f)
        }
        assertEquals(listOf(false, true, true, false), sides.take(4))
        assertTrue("$highest", highest < -7f)
        assertTrue("$turned", turned > 330f)
    }

    @Test
    fun aSighGoesTheOtherWayNextTime() {
        val p = LumiMarkPhysics(LumiMood.Error)
        val at = FloatArray(2)
        run(p, LumiMood.Error, 13f) { t ->
            if (t in 2.5f..2.52f) at[0] = p.faceX
            if (t in 9.3f..9.32f) at[1] = p.faceX
        }
        assertTrue(at.toList().toString(), at[0] < -1.5f && at[1] > 3.5f)
        // The calm picture is the frown it always was.
        assertEquals(LumiMarkPhysics(LumiMood.Error, lively = false).faceX, LumiMarkPhysics(LumiMood.Error).faceX, 0f)
    }

    @Test
    fun theBodyGivesAsTheFingerLandsAndComesBackFromAScroll() {
        val p = LumiMarkPhysics()
        p.onPress(1f)
        assertEquals("a finger wakes it", 0f, p.idleWaitS(LumiMood.Idle), 0f)
        repeat(8) { p.step(dt, LumiMood.Idle) }
        assertTrue("${p.pose.sy}", p.pose.sy < .97f && p.pose.sx > 1.02f && p.pose.leanDeg < -1f)
        // The finger scrolls on: no hop, no smile.
        p.onRelease()
        repeat(120) {
            p.step(dt, LumiMood.Idle)
            assertEquals(0f, p.pose.joy, 0f)
            assertEquals(0f, p.pose.round, 0f)
        }
        assertEquals(1f, p.pose.sy, .003f)
    }

    @Test
    fun aPressedLumiLeavesTheGroundSooner() {
        fun leaves(pressed: Boolean): Int {
            val p = LumiMarkPhysics()
            if (pressed) {
                p.onPress(0f)
                repeat(10) { p.step(dt, LumiMood.Idle) }
            }
            p.onTap(10_000 * ns)
            p.onRelease()
            for (i in 1..60) {
                p.step(dt, LumiMood.Idle)
                if (p.pose.bodyDy + p.pose.drop * p.pose.sy < -1f) return i
            }
            return -1
        }
        assertTrue("${leaves(true)} ${leaves(false)}", leaves(true) in 1..(leaves(false) - 5))
    }

    @Test
    fun noTouchMakesLumiJump() {
        fun LumiMarkPhysics.press(at: Float, up: Float, x: Float = .3f, clock: Long = (at * 1000).toLong() * ns) = mapOf(
            at to { onPress(x) }, up to { onTap(10_000_000_000L + clock); onRelease() },
        )
        for (mood in listOf(LumiMood.Idle, LumiMood.Empty, LumiMood.Loading, LumiMood.Error, LumiMood.Party)) {
            assertSmooth("$mood alone", mood, 30f) { emptyMap() }
            // Every moment of a hop, and every moment of what it does by itself.
            for (gap in 0..18) assertSmooth("$mood, again after ${gap * 50} ms", mood, 5f) {
                val first = 1.55f + gap * .11f
                press(first, first + .08f) + press(first + .1f + gap * .05f, first + .15f + gap * .05f, -.5f)
            }
            assertSmooth("$mood, held", mood, 6f) {
                mapOf(
                    2f to { onPress(-.4f) }, 2.4f to { onHoldStart(-.4f) }, 2.9f to { onHoldMove(.6f) },
                    3.4f to { onHoldEnd(true); onRelease() }, 4.1f to { onPress(.5f) }, 4.2f to { onRelease() },
                )
            }
        }
    }

    @Test
    fun theCheerStartsAndEndsWithoutAJump() {
        for (mood in LumiMood.entries) for (gap in (5..27).map { it * .02f } + listOf(1f, 1.1f, 1.2f)) {
            val p = LumiMarkPhysics(mood)
            var last: FloatArray? = null
            // Two cheers, the second in the first or right after it.
            val touches = (0..5).associate { i -> 2f + i * gap to { p.onPress(0f); p.onTap((10_000 + (i * gap * 1000).toLong()) * ns); p.onRelease() } }
            run(p, mood, 9f, touches) { t ->
                val now = drawn(p)
                // The star spins and pops in the cheer, as it always did. The body, face and tuft don't snap.
                last?.let { b -> for (i in listOf(0, 1, 2, 3, 4, 5, 9, 10)) assertTrue("$mood, gap $gap, part $i at $t: ${b[i]} to ${now[i]}", abs(now[i] - b[i]) < 4f) }
                last = now
            }
        }
    }

    /** 120 Hz with a slow frame now and then, as on a busy phone. */
    private fun uneven(seed: Int): () -> Float {
        val r = java.util.Random(seed.toLong())
        return { if (r.nextInt(12) == 0) floatArrayOf(.017f, .025f, .033f, .05f, .1f)[r.nextInt(5)] else dt }
    }

    @Test
    fun theStarStaysOnTopOfItsTuftAndInsideItsSlotHoweverUnevenTheFrames() {
        val smallest = mutableMapOf<Boolean, Float>()
        for (lively in listOf(false, true)) for (size in LumiBodySize.entries) for (hat in listOf("none", "sailor", "acorn", "nightcap")) {
            val look = LumiAppearance(sizeId = size.id, accessoryId = hat)
            for (mood in listOf(LumiMood.Idle, LumiMood.Loading, LumiMood.Error)) for (seed in 0..11) {
                val p = LumiMarkPhysics(mood, look, lively)
                // Single taps, taps close enough for a cheer, and taps right through one.
                val pace = listOf(.37f, .29f, .21f)[seed % 3]
                val apart = if (seed % 2 == 0) 1500L else (pace * 1000).toLong()
                val taps = (0..15).associate { i -> 1f + i * pace to { p.onPress(if (i % 2 == 0) 1f else -1f); p.onTap((10_000 + i * apart) * ns); p.onRelease() } }
                run(p, mood, 9f, taps, if (seed < 3) ({ dt }) else uneven(seed)) { t ->
                    val a = p.pose
                    val tip = (-81f + a.wickDy - look.accessory.liftAt(a.sy)) * a.sy
                    val name = "lively $lively $size $hat $mood $seed at $t"
                    if (p.comboTimer <= 0f) smallest[lively] = minOf(smallest[lively] ?: 1f, a.starSize)
                    assertTrue("$name: ${a.starSize}", a.starSize > .45f)
                    if (hat == "none") assertTrue("$name: ${tip + a.bodyDy}", -(tip + a.bodyDy) <= 106f)
                    assertTrue(name, a.starY + 37f * a.starSize < tip)
                    assertTrue(name, 67.5f + a.bodyDy + a.starY - 37f * a.starSize >= -look.artworkWidth / 2)
                    assertTrue(name, abs(p.eyeDx) <= 3.8f && abs(p.eyeDy) <= 3f)
                }
            }
        }
        println("smallest star $smallest")
    }

    @Test
    fun aSlowFrameNeverThrowsTheStar() {
        for (slow in listOf(.017f, .025f, .033f, .05f, .1f)) for (moment in 0..175 step 5) {
            fun highest(late: Boolean): Float {
                val p = LumiMarkPhysics(LumiMood.Loading)
                var n = 0
                var most = 0f
                run(p, LumiMood.Loading, 3f, frame = { if (late && n++ == 60 + moment) slow else dt }) {
                    most = maxOf(most, (-81f + p.pose.wickDy) * p.pose.sy - p.pose.starY - 37f * p.pose.starSize)
                }
                return most
            }
            assertEquals("$slow after $moment frames", highest(false), highest(true), 2.5f)
        }
    }

    @Test
    fun aTouchStopsTheTossedStarsTurnTheShortWay() {
        for (moment in 0..20) {
            val p = LumiMarkPhysics(LumiMood.Loading)
            // The fourth toss turns, from 4.69 to 5.39 s.
            val down = 4.3f + moment * .055f
            var before = Float.NaN
            var after = 0f
            run(p, LumiMood.Loading, 9f, mapOf(down to { p.onPress(0f); p.onHoldStart(0f) })) { t ->
                val angle = p.pose.starAngle
                if (!before.isNaN()) {
                    val d = abs(angle - before) % 360f
                    assertTrue("down at $down: $d at $t", minOf(d, 360f - d) < 12f)
                }
                before = angle
                if (t > down + 1f) after = maxOf(after, abs(angle + 6f))
            }
            assertTrue("still turning under the hand: $after", after < 6f)
        }
    }

    @Test
    fun aFrownIsBackBeforeLumiSleepsAgain() {
        for (hat in listOf("none", "sailor", "acorn")) {
            val p = LumiMarkPhysics(LumiMood.Error, LumiAppearance(accessoryId = hat))
            repeat(3) { p.onTap((10_000 + it * 200L) * ns) }
            repeat(200) { p.step(dt, LumiMood.Error); if (p.idleWaitS(LumiMood.Error) > 0f) assertEquals(hat, .62f, p.concern, .01f) }
        }
    }

    @Test
    fun aTapDuringTheCheerLeavesNoHalfAHopBehind() {
        for (mood in LumiMood.entries) for (late in listOf(.2f, .5f, .8f, .95f, 1.1f, 1.2f)) {
            val p = LumiMarkPhysics(mood)
            val touches = (0..2).associate { i -> 2f + i * .25f to { p.onPress(0f); p.onTap((10_000 + i * 250L) * ns); p.onRelease() } } +
                (2.5f + late to { p.onPress(.3f); p.onTap(12_500 * ns); p.onRelease() })
            var last: FloatArray? = null
            run(p, mood, 6f, touches) { t ->
                val now = drawn(p)
                last?.let { b -> for (i in listOf(0, 1, 2, 3, 4, 5, 9, 10)) assertTrue("$mood, tap $late into it, part $i at $t: ${b[i]} to ${now[i]}", abs(now[i] - b[i]) < 4f) }
                last = now
            }
        }
    }

    @Test
    fun theFlightIsQuickerAndTheHopIsNot() {
        fun end(step: Double, lively: Boolean): Double {
            var t = 0.0
            var ran = 0.0
            while (t < LaunchIntro.DIM_END) {
                val next = LaunchIntro.after(t, step, lively)
                assertTrue(next > t)
                if (ran + step <= LaunchIntro.LAND) assertEquals(ran + step, next, 1e-6)
                t = next
                ran += step
                if (lively) assertEquals(ran, LaunchIntro.ranFor(t), 1e-6) else assertEquals(ran, t, 1e-6)
            }
            return ran
        }
        // At any frame rate, and over the landing in the middle of a frame.
        for (step in listOf(1000.0 / 120, 1000.0 / 60, 1000.0 / 24, 50.0)) {
            assertEquals(1931.25, end(step, true), step)
            assertEquals(2290.0, end(step, false), step)
        }
    }

    @Test
    fun theLaunchLandingTravelsAndIsOverBeforeTheScreenFills() {
        val film = LaunchIntro.Motion()
        val plain = LaunchIntro.Motion(lively = false)
        fun peak(from: Int, part: (LumiSpiralChoreo.Pose) -> Float): Int =
            (from..from + 260).maxByOrNull { part(film.sample(it.toDouble(), 1535.0)) - part(plain.sample(it.toDouble(), 1535.0)) }!!
        for (land in listOf(650, 1535 + 328)) {
            val order = listOf(peak(land) { it.wickDy }, peak(land) { it.faceY }, peak(land) { it.puff })
            assertEquals("$land", order.sorted(), order)
            assertEquals(3, order.toSet().size)
        }
        for (ms in 0..650) {
            val a = film.sample(ms.toDouble(), 1535.0)
            val b = plain.sample(ms.toDouble(), 1535.0)
            assertEquals(b.wickDy, a.wickDy, 0f)
            assertEquals(b.puff, a.puff, 0f)
        }
    }
}
