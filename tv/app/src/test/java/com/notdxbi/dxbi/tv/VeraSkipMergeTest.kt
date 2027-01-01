package com.notdxbi.dxbi.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Late skip times: Stremio's skip gaps come last, whichever answers first (veraMergeSkips, PhoneHooks.kt) */
class VeraSkipMergeTest {
    private val introDb = Segment("intro", 10.0, 95.0)
    private val gapIntro = Segment("intro", 12.0, 90.0)
    private val gapCredits = Segment("credits", 1300.0, -1.0)
    private val aniCredits = Segment("credits", 1310.0, 1390.0)

    /** The player's handling: segments and the parts that are Stremio's, after each command in turn */
    private fun play(vararg commands: Pair<List<Segment>, Boolean>): Pair<List<Segment>, Set<String>> {
        var segments = emptyList<Segment>()
        val gaps = mutableSetOf<String>()
        for ((incoming, fromGaps) in commands) {
            veraMergeSkips(segments, gaps, incoming, fromGaps)?.let { (merged, types) ->
                segments = merged
                if (fromGaps) gaps += types else gaps -= types
            }
        }
        return segments to gaps
    }

    @Test
    fun theIntroDbFirstKeepsItsIntroOverStremiosLaterOne() {
        val (segments, gaps) = play(listOf(introDb) to false, listOf(gapIntro, gapCredits) to true)
        assertEquals(listOf(introDb, gapCredits), segments)
        assertEquals(setOf("credits"), gaps)
    }

    @Test
    fun stremioFirstIsReplacedByTheIntroDbAndAniSkipLater() {
        val (segments, gaps) = play(listOf(gapIntro, gapCredits) to true, listOf(introDb) to false, listOf(aniCredits) to false)
        assertEquals(listOf(introDb, aniCredits), segments)
        assertEquals(emptySet<String>(), gaps)
    }

    @Test
    fun theIntroDbTimesStayFirstComeAndNothingNewIsNull() {
        val (segments, _) = play(listOf(introDb) to false, listOf(Segment("intro", 0.0, 5.0)) to false)
        assertEquals(listOf(introDb), segments)
        assertNull(veraMergeSkips(listOf(introDb), emptySet(), listOf(gapIntro), fromGaps = true))
        assertNull(veraMergeSkips(emptyList(), emptySet(), listOf(Segment("preview", 1.0, 9.0)), fromGaps = false))
    }

    @Test
    fun threeSourcePrecedenceIsStrictRegardlessOfArrivalOrder() {
        val chIntro = Segment("intro", 15.0, 88.0)
        val chCredits = Segment("credits", 1320.0, 1390.0)
        fun playRanked(vararg commands: Pair<List<Segment>, VeraSkipSource>): Pair<List<Segment>, Map<String, VeraSkipSource>> {
            var segs = emptyList<Segment>()
            val srcs = mutableMapOf<String, VeraSkipSource>()
            for ((incoming, source) in commands) {
                veraMergeSkips(segs, srcs, incoming, source)?.let { (merged, types) ->
                    segs = merged
                    for (t in types) srcs[t] = source
                }
            }
            return segs to srcs
        }

        // Chapters -> Stremio -> Primary: each higher rank replaces lower
        val (s1, src1) = playRanked(
            listOf(chIntro, chCredits) to VeraSkipSource.CHAPTERS,
            listOf(gapIntro) to VeraSkipSource.STREMIO,
            listOf(introDb) to VeraSkipSource.PRIMARY,
        )
        assertEquals(listOf(introDb, chCredits), s1)
        assertEquals(mapOf("intro" to VeraSkipSource.PRIMARY, "credits" to VeraSkipSource.CHAPTERS), src1)

        // Primary -> Stremio -> Chapters: lower ranks never replace higher
        val (s2, src2) = playRanked(
            listOf(introDb) to VeraSkipSource.PRIMARY,
            listOf(gapIntro, gapCredits) to VeraSkipSource.STREMIO,
            listOf(chIntro, chCredits) to VeraSkipSource.CHAPTERS,
        )
        assertEquals(listOf(introDb, gapCredits), s2)
        assertEquals(mapOf("intro" to VeraSkipSource.PRIMARY, "credits" to VeraSkipSource.STREMIO), src2)

        // Stremio -> Chapters -> Primary: chapters rejected for Stremio types, primary replaces Stremio
        val (s3, src3) = playRanked(
            listOf(gapIntro) to VeraSkipSource.STREMIO,
            listOf(chIntro, chCredits) to VeraSkipSource.CHAPTERS,
            listOf(aniCredits) to VeraSkipSource.PRIMARY,
        )
        assertEquals(listOf(gapIntro, aniCredits), s3)
        assertEquals(mapOf("intro" to VeraSkipSource.STREMIO, "credits" to VeraSkipSource.PRIMARY), src3)
    }

    /** A chapter named "Credits" says where to draw and what the button skips, not when an episode is over */
    @Test
    fun creditsOfAChapterNeverStartUpNextOrEndTheEpisode() {
        val credits = listOf(Segment("credits", 1320.0, -1.0))
        val dur = 1_440_000L
        assertEquals(0.0, veraCreditsStart(credits, mapOf("credits" to VeraSkipSource.CHAPTERS), dur), 0.0)
        assertEquals(1320.0, veraCreditsStart(credits, mapOf("credits" to VeraSkipSource.STREMIO), dur), 0.0)
        assertEquals(1320.0, veraCreditsStart(credits, mapOf("credits" to VeraSkipSource.PRIMARY), dur), 0.0)
        assertEquals(0.0, veraCreditsStart(credits, mapOf("credits" to VeraSkipSource.PRIMARY), 0L), 0.0)

        for (mode in listOf("all", "intro", "off"))
            assertFalse(mode, veraAutoSkips(mode, "credits", VeraSkipSource.CHAPTERS, runsToEnd = true, armed = true))
        assertTrue(veraAutoSkips("all", "credits", VeraSkipSource.CHAPTERS, runsToEnd = false, armed = false))
        assertTrue(veraAutoSkips("intro", "intro", VeraSkipSource.CHAPTERS, runsToEnd = false, armed = false))
        // (every other source as before)
        assertTrue(veraAutoSkips("all", "credits", VeraSkipSource.PRIMARY, runsToEnd = true, armed = true))
        assertFalse(veraAutoSkips("all", "credits", VeraSkipSource.PRIMARY, runsToEnd = true, armed = false))
        assertFalse(veraAutoSkips("intro", "credits", VeraSkipSource.PRIMARY, runsToEnd = false, armed = true))
        assertFalse(veraAutoSkips("off", "intro", VeraSkipSource.PRIMARY, runsToEnd = false, armed = true))
    }

    @Test
    fun veraValidSegmentRejectsBogusAndAcceptsValidSegments() {
        val dur682 = 682_000L // 11:22 episode (e.g. MAD)
        // Degenerate EOF credits within 5 s of end are rejected; exactly 5 s before end is accepted
        assertFalse(veraValidSegment(Segment("credits", 681.966, -1.0), dur682))
        assertFalse(veraValidSegment(Segment("credits", 677.1, -1.0), dur682))
        assertTrue(veraValidSegment(Segment("credits", 677.0, -1.0), dur682))
        // Credits up to 60% are rejected (two episodes in one file have the first one's at half)
        assertFalse(veraValidSegment(Segment("credits", 409.2, -1.0), dur682))
        assertTrue(veraValidSegment(Segment("credits", 409.3, -1.0), dur682))
        assertFalse(veraValidSegment(Segment("credits", 672.0, 705.0), 1_340_000L))
        assertTrue(veraValidSegment(Segment("credits", 630.0, 680.0), dur682))
        // Preview uses the same second-half & 5 s-before-end rules
        assertFalse(veraValidSegment(Segment("preview", 300.0, 320.0), dur682))
        assertFalse(veraValidSegment(Segment("preview", 678.0, 682.0), dur682))
        assertTrue(veraValidSegment(Segment("preview", 650.0, 675.0), dur682))
        // Intros & recaps: reject open-ended, > 40% duration, or ending within 5 s of end
        val dur200 = 200_000L
        assertFalse(veraValidSegment(Segment("intro", 10.0, -1.0), dur200))
        assertFalse(veraValidSegment(Segment("recap", 0.0, -1.0), dur200))
        assertFalse(veraValidSegment(Segment("intro", 10.0, 91.0), dur200)) // 81 s > 80 s (40%)
        assertTrue(veraValidSegment(Segment("intro", 10.0, 90.0), dur200)) // exactly 40%
        assertFalse(veraValidSegment(Segment("intro", 150.0, 195.0), dur200)) // end >= dur - 5
        assertTrue(veraValidSegment(Segment("recap", 0.0, 30.0), dur200))
        // Bad bounds, non-finite values, <= 1 s length, or non-positive duration
        assertFalse(veraValidSegment(Segment("intro", 10.0, 11.0), dur200))
        assertFalse(veraValidSegment(Segment("intro", -1.0, 20.0), dur200))
        assertFalse(veraValidSegment(Segment("intro", 200.0, 220.0), dur200))
        assertFalse(veraValidSegment(Segment("credits", Double.NaN, -1.0), dur682))
        assertFalse(veraValidSegment(Segment("credits", 600.0, Double.NaN), dur682))
        assertFalse(veraValidSegment(Segment("intro", 10.0, 50.0), 0L))

        val filtered = veraValidSegments(
            listOf(
                Segment("intro", 5.0, 40.0),
                Segment("intro", 0.0, 400.0),
                Segment("credits", 681.966, -1.0),
                Segment("credits", 630.0, -1.0),
            ),
            dur682,
        )
        assertEquals(listOf(Segment("intro", 5.0, 40.0), Segment("credits", 630.0, -1.0)), filtered)
        assertEquals(emptyList<Segment>(), veraValidSegments(listOf(Segment("intro", 5.0, 40.0)), 0L))
    }

    @Test
    fun veraUpNextCardWindowScalesContinuouslyAcrossDurations() {
        val card = 50_000L
        val cd = 10_000L
        assertEquals(0L, veraUpNextCardWindowMs(29_000L, card, cd))
        assertEquals(10_000L, veraUpNextCardWindowMs(30_000L, card, cd))
        assertEquals(10_000L, veraUpNextCardWindowMs(120_000L, card, cd))
        assertEquals(11_000L, veraUpNextCardWindowMs(180_000L, card, cd))
        assertEquals(15_000L, veraUpNextCardWindowMs(420_000L, card, cd))
        assertEquals(19_000L, veraUpNextCardWindowMs(660_000L, card, cd))
        assertEquals(23_000L, veraUpNextCardWindowMs(900_000L, card, cd))
        assertEquals(60_000L, veraUpNextCardWindowMs(1_200_000L, 60_000L, cd))
        assertEquals(60_000L, veraUpNextCardWindowMs(1_200_000L, 60_000L, 2_500L)) // played at half speed
        assertEquals(0L, veraUpNextCardWindowMs(682_000L, 0L, cd))
        // Respects smaller cardMs cap and durSec / 3 cap at higher playback speeds
        assertEquals(15_000L, veraUpNextCardWindowMs(600_000L, 15_000L, cd))
        assertEquals(10_000L, veraUpNextCardWindowMs(30_000L, card, 15_000L))
        assertEquals(15_000L, veraUpNextCardWindowMs(120_000L, card, 15_000L))
    }

    @Test
    fun upNextWaitsWhileTheScreenIsLockedOrSomethingIsOverTheVideo() {
        assertEquals(true, veraUpNextCanShow(controlsVisible = false, locked = false, sheetOpen = false, guideOpen = false))
        assertEquals(false, veraUpNextCanShow(controlsVisible = false, locked = true, sheetOpen = false, guideOpen = false))
        assertEquals(false, veraUpNextCanShow(controlsVisible = true, locked = false, sheetOpen = false, guideOpen = false))
        assertEquals(false, veraUpNextCanShow(controlsVisible = false, locked = false, sheetOpen = true, guideOpen = false))
        assertEquals(false, veraUpNextCanShow(controlsVisible = false, locked = false, sheetOpen = false, guideOpen = true))
    }

    @Test
    fun veraClosedInCreditsCountsTheSecondsBeforeThemAndOnlyRealCredits() {
        val dur = 2_880_000L // 48 min, credits at 41:00
        assertEquals(true, veraClosedInCredits(2_460_000L, dur, 2460.0))
        assertEquals(true, veraClosedInCredits(2_452_000L, dur, 2460.0))
        assertEquals(false, veraClosedInCredits(2_445_000L, dur, 2460.0))
        assertEquals(false, veraClosedInCredits(2_000_000L, dur, 600.0))
        assertEquals(false, veraClosedInCredits(2_878_000L, dur, 2878.0))
        assertEquals(false, veraClosedInCredits(0L, dur, 2460.0))
        assertEquals(false, veraClosedInCredits(2_460_000L, 0L, 2460.0))
        assertEquals(false, veraClosedInCredits(2_460_000L, dur, Double.NaN))
        assertEquals(false, veraClosedInCredits(100L, 20_000L, 13.0))
        assertEquals(false, veraClosedInCredits(12_500L, 20_000L, 13.0))
        assertEquals(true, veraClosedInCredits(13_000L, 20_000L, 13.0))
        assertEquals(false, veraClosedInCredits(11_500L, 20_000L, 11.0))
    }
}
