package com.notdxbi.dxbi.tv.playback

import java.util.Random
import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A copy that was cut differently, or runs at another speed (`vera/proofs/BorrowPiecesSpec.lean`) */
class BorrowPiecesTest {
    private val s = 1_000_000L
    private fun p(from: Long, to: Long, later: Long) = BorrowMap.Piece(if (from < 0) -BorrowMap.FAR else from * s, if (to < 0) BorrowMap.FAR else to * s, later * s)

    // ---- Where the copy is heard

    @Test fun oneShiftIsOnePiece() {
        val map = BorrowMap.shift(-10 * s)
        assertTrue(map.simple && map.known(0) && map.whole(0, 100 * s))
        assertEquals(30 * s, map.toFile(20 * s))
        assertEquals(20 * s, map.toVideo(30 * s))
        assertEquals(-10 * s, map.laterAt(20 * s))
        assertEquals(5 * s, BorrowMap.NONE.toFile(5 * s))
    }

    @Test fun whatTheCopyHasMoreOfIsLeftOut() {
        // (three seconds more, at a minute)
        val map = BorrowMap.of(listOf(p(-1, 60, 0), p(60, -1, -3)))
        assertFalse(map.simple)
        assertEquals(59 * s, map.toFile(59 * s))
        assertEquals(63 * s, map.toFile(60 * s))
        assertNull("the video hasn't got it", map.toVideo(61 * s))
        assertEquals(63 * s, map.fileFrom(map.next(61 * s)!!))
        assertEquals(60 * s, map.toVideo(63 * s))
        assertTrue("without a break in the video", map.known(60 * s - 1) && map.known(60 * s))
        assertFalse(map.whole(59 * s, 61 * s))
    }

    @Test fun whatTheCopyLacksIsUnknown() {
        val map = BorrowMap.of(listOf(p(-1, 60, 0), p(62, -1, 2)))
        assertFalse(map.known(61 * s))
        assertEquals("it goes on with the next", 60 * s, map.toFile(61 * s))
        assertEquals(62 * s, map.toVideo(60 * s))
        assertEquals(60 * s - 1, map.toVideo(60 * s - 1))
    }

    @Test fun nothingOfTheCopyIsHeardTwice() {
        // (the second would begin with two seconds the first had)
        val map = BorrowMap.of(listOf(p(-1, 60, 0), p(60, -1, 2)))
        assertFalse(map.known(61 * s))
        assertTrue(map.known(62 * s))
        var last = Long.MIN_VALUE
        for (t in 0..200) if (map.known(t * s)) map.toFile(t * s).let { assertTrue(it > last); last = it }
    }

    @Test fun anotherSpeedGoesThereAndBack() {
        val map = BorrowMap.of(listOf(p(-1, 1800, 0), p(1800, -1, -5)), 1001, 1000)
        assertEquals(1001 * s, map.toFile(1000 * s))
        val random = Random(5)
        repeat(2000) {
            val t = (random.nextDouble() * 5000 * s).toLong()
            assertTrue(abs(map.toVideo(map.toFile(t))!! - t) <= 1)
        }
        assertFalse(map.same(BorrowMap.of(listOf(p(-1, 1800, 0), p(1800, -1, -5))), 0, s))
        assertTrue(map.same(BorrowMap.of(listOf(p(-1, -1, 0)), 1001, 1000), 0, 1700 * s))
        assertFalse(map.same(BorrowMap.of(listOf(p(-1, -1, 0)), 1001, 1000), 0, 1900 * s))
    }

    // ---- Finding it out

    /** A copy with [cuts]: from there on in the video it's that much later. [lie]: what a look says, whatever is so. */
    private class Copy(val videoMs: Long, val cuts: List<Pair<Long, Long>>, val slope: Int = 0, val deaf: (Long) -> Boolean = { false }, val lie: (Long) -> Long? = { null }) : BorrowAsk {
        /** A cut is anywhere around where it is, this far */
        var vague = 0L
        var looks = 0
        val asked = ArrayList<Long>()
        fun off(ms: Long) = cuts.last { it.first <= ms }.second + slope * ms / 1000
        override fun look(placeMs: Long, longMs: Long, reachMs: Long, aroundMs: Long): BorrowFitRules.Look {
            looks++
            asked += placeMs
            assertTrue(placeMs >= 0 && placeMs + longMs <= videoMs)
            val off = lie(placeMs) ?: if (deaf(placeMs) || abs(off(placeMs) - off(placeMs + longMs)) > 40) null else off(placeMs)
            return BorrowFitRules.Look(off?.takeIf { abs(it - aroundMs) <= reachMs })
        }
        override fun cut(fromMs: Long, toMs: Long, leftMs: Long, rightMs: Long): LongRange? {
            looks++
            val between = cuts.filter { it.first in fromMs..toMs }
            if (between.size != 1 || abs(off(fromMs) - leftMs) > 100) return null
            val at = between[0].first - (cuts[cuts.indexOf(between[0]) - 1].second - between[0].second).coerceAtLeast(0)
            return (at - vague).coerceIn(fromMs, toMs)..(at + vague).coerceIn(fromMs, toMs)
        }
    }

    private val hour = 3_600_000L

    /** Nothing that's wrong is heard, but for the last [near] ms before and after a cut */
    private fun wrong(map: BorrowMap, copy: Copy, near: Long = 1_000): List<Long> = (1_000 until copy.videoMs step 500).filter { t ->
        map.known(t * 1000) && abs(map.toFile(t * 1000) / 1000 - t - copy.off(t)) > 100 && copy.cuts.drop(1).none { t in it.first - near..it.first + near }
    }
    private fun known(map: BorrowMap, copy: Copy) = (0 until copy.videoMs step 500).count { map.known(it * 1000) } * 500.0 / copy.videoMs

    private fun all(pieces: BorrowPieces, copy: Copy) { while (pieces.step(copy, 0, copy.videoMs)) Unit }

    @Test fun anotherSpeedIsKnownAfterAFewLooks() {
        for (slope in listOf(1, -1)) {
            val copy = Copy(hour, listOf(0L to 240L), slope)
            val pieces = BorrowPieces(hour, 5_000)
            assertTrue(pieces.start(copy))
            assertEquals(slope, pieces.slope)
            assertTrue("${copy.looks}", copy.looks <= 12)
            assertEquals(1000 + slope, pieces.map.num)
            all(pieces, copy)
            assertEquals(emptyList<Long>(), wrong(pieces.map, copy))
            assertEquals(1.0, known(pieces.map, copy), 0.001)
        }
    }

    @Test fun cutsAreFoundWhereTheyAre() {
        // (as The Bear was: three breaks the copy lacks)
        val copy = Copy(hour / 2, listOf(0L to 0L, 500_000L to -2_100L, 900_000L to -4_600L, 1_400_000L to -6_900L))
        val pieces = BorrowPieces(copy.videoMs, 5_000)
        assertTrue(pieces.start(copy))
        all(pieces, copy)
        assertEquals(emptyList<Long>(), wrong(pieces.map, copy))
        assertTrue("${known(pieces.map, copy)}", known(pieces.map, copy) > 0.99)
        assertTrue("${copy.looks}", copy.looks < 70)
        assertFalse(pieces.asks(0, copy.videoMs))
        for ((at, _) in copy.cuts.drop(1)) assertFalse("what it lacks isn't made up", pieces.map.known((at - 500) * 1000))
    }

    @Test fun aroundTheViewerFirst() {
        val copy = Copy(hour, listOf(0L to 0L, 1_000_000L to 3_000L, 2_500_000L to -4_000L))
        val pieces = BorrowPieces(hour, 5_000)
        assertFalse(pieces.begun)
        assertTrue(pieces.start(copy) && pieces.begun)
        copy.asked.clear()
        while (pieces.step(copy, 2_000_000, 2_060_000)) Unit
        assertTrue(pieces.map.known(2_000_000_000) && pieces.map.known(2_060_000_000))
        assertTrue("nobody is at the first cut: ${copy.asked}", pieces.asks(0, 1_000_000))
        assertFalse(pieces.asks(2_000_000, 2_060_000))
        assertEquals(emptyList<Long>(), wrong(pieces.map, copy))
    }

    @Test fun oneThatFitsAndHasTwoCutsThatCancelIsFoundOutLater() {
        // (all three places of the check agree)
        val copy = Copy(hour, listOf(0L to 0L, 700_000L to 6_000L, 1_300_000L to 0L))
        val fit = BorrowFitRules.check(hour, hour, true) { place, reach, around -> copy.look(place, 5_000, reach, around) }
        assertEquals(BorrowFit.Fits(0), fit)
        val pieces = BorrowPieces(hour, 5_000, BorrowFitRules.PLACES.associate { (hour * it).toLong() to 0L }, fits = true)
        assertTrue("as good as known until then", pieces.begun && pieces.map.simple)
        all(pieces, copy)
        assertFalse(pieces.map.simple)
        assertEquals(emptyList<Long>(), wrong(pieces.map, copy))
    }

    @Test fun aSingleWrongFindIsntBelieved() {
        val copy = Copy(hour, listOf(0L to 0L), lie = { if (it in 900_000..1_100_000 && it % 7 < 2) 17_000 + it % 1000 else null })
        val pieces = BorrowPieces(hour, 5_000, BorrowFitRules.PLACES.associate { (hour * it).toLong() to 0L }, fits = true)
        all(pieces, copy)
        assertEquals(emptyList<Long>(), wrong(pieces.map, copy))
    }

    @Test fun whatCantBeToldStaysUnknown() {
        val copy = Copy(hour, listOf(0L to 0L, 1_000_000L to 5_000L), deaf = { it in 700_000..1_300_000 })
        val pieces = BorrowPieces(hour, 5_000)
        assertTrue(pieces.start(copy))
        all(pieces, copy)
        assertEquals(emptyList<Long>(), wrong(pieces.map, copy))
        assertFalse(pieces.map.known(1_000_000_000))
        assertFalse("another film", BorrowPieces(hour, 5_000).start(Copy(hour, listOf(0L to 0L), deaf = { true })))
    }

    @Test fun aCutThatCouldBeInSeveralPlacesIsntGuessed() {
        for (more in listOf(3_000L, -3_000L)) {
            val copy = Copy(hour, listOf(0L to 0L, 1_000_000L to more)).also { it.vague = 2_500 }
            val pieces = BorrowPieces(hour, 5_000)
            pieces.start(copy)
            all(pieces, copy)
            assertEquals("not even close to it", emptyList<Long>(), wrong(pieces.map, copy, near = 0))
            assertFalse(pieces.map.known((1_000_000 + minOf(more, 0)) * 1000))
            assertTrue(known(pieces.map, copy) > 0.997)
        }
    }

    @Test fun nothingWrongIsHeardWhateverWasCut() {
        val random = Random(11)
        var share = 0.0
        repeat(300) { n ->
            val video = 1_200_000L + random.nextInt(3_000_000)
            var off = random.nextInt(4_000) - 2_000L
            val cuts = arrayListOf(0L to off)
            var at = 60_000L + random.nextInt(400_000)
            while (at < video - 60_000 && cuts.size < 5) {
                off += (300 + random.nextInt(9_000)) * if (random.nextBoolean()) 1 else -1
                cuts += at to off
                at += 90_000 + random.nextInt(900_000)
            }
            val copy = Copy(video, cuts, deaf = { it / 10_000 % 7 == n % 7L })
            val pieces = BorrowPieces(video, if (n % 2 == 0) 5_000 else 15_000)
            if (!pieces.start(copy)) return@repeat
            all(pieces, copy)
            assertTrue(pieces.looks <= BorrowPieces.MOST_LOOKS + 20)
            // (a shift that's there for less than the places are apart can be missed: that isn't what this is about)
            val seen = cuts.zipWithNext().all { (a, b) -> b.first - a.first > BorrowPieces.EVERY_MS + 60_000 } && video - cuts.last().first > 240_000 && (cuts.size < 2 || cuts[1].first > 120_000)
            if (seen) {
                assertEquals("$n: $cuts", emptyList<Long>(), wrong(pieces.map, copy))
                share += known(pieces.map, copy)
            } else share += 1
            val again = BorrowPieces.restore(video, pieces.save())!!
            assertEquals(pieces.save(), again.save())
            assertTrue(again.map.same(pieces.map, 0, video * 1000))
            assertFalse(again.asks(0, video))
        }
        assertTrue("$share", share / 300 > 0.93)
    }

    @Test fun whatWasKeptGoesOnWhereItWas() {
        val copy = Copy(hour, listOf(0L to 0L, 1_000_000L to 3_000L))
        val pieces = BorrowPieces(hour, 5_000)
        pieces.start(copy)
        repeat(3) { pieces.step(copy, 0, hour) }
        val saved = BorrowFitRules.save(BorrowFit.Moves, pieces)
        val again = BorrowFitRules.saved(saved, hour)!!
        assertEquals(BorrowFit.Moves, again.fit)
        assertTrue(again.pieces!!.begun)
        all(again.pieces!!, copy)
        assertEquals(emptyList<Long>(), wrong(again.pieces!!.map, copy))
        val fits = BorrowFitRules.saved("fits:250", hour)!!
        assertNotNull("one that was kept before this was known can be looked at further", fits.pieces)
        assertEquals(-250_000L, fits.pieces!!.map.laterAt(0))
    }
}
