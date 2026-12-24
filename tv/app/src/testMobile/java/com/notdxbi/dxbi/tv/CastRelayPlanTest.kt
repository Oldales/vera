package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastRelayPlan
import com.notdxbi.dxbi.tv.playback.CastSoundGrid
import com.notdxbi.dxbi.tv.playback.CastStereo
import java.net.Inet4Address
import java.net.InetAddress
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The same rules as `CastRelaySpec.lean`, and the sound's own */
class CastRelayPlanTest {
    private fun seconds(vararg s: Double) = s.map { (it * 1e6).toLong() }.toLongArray()

    @Test fun partsBeginAtKeyframesSomeSecondsApart() {
        assertArrayEquals(seconds(0.0, 6.0, 13.0, 19.5), CastRelayPlan.cuts(seconds(0.0, 2.0, 5.9, 6.0, 8.0, 13.0, 19.0 - 0.1, 19.5), 6_000_000))
        val plan = CastRelayPlan.of(seconds(0.0, 7.0, 14.0), 20_500_000, 0)!!
        assertEquals(listOf(0, 0, 1, 1, 2, 2), listOf(0L, 6_999_999, 7_000_000, 13_999_999, 14_000_000, 99_000_000).map(plan::part))
        assertEquals("an index a rounding away", 1, plan.partOfKeyframe(6_999_000))
        assertEquals(
            "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-INDEPENDENT-SEGMENTS\n#EXT-X-TARGETDURATION:7\n#EXT-X-MAP:URI=\"init.mp4\"\n" +
                "#EXTINF:7.000000,\n0.m4s\n#EXTINF:7.000000,\n1.m4s\n#EXTINF:6.500000,\n2.m4s\n#EXT-X-ENDLIST\n",
            plan.playlist(),
        )
    }

    @Test fun everySoundFrameIsInOnePart() {
        val plan = CastRelayPlan.of(seconds(0.042, 7.007, 14.1), 20_500_000, 0)!!
        for (rate in listOf(44_100, 48_000, 32_000)) {
            assertEquals(0, plan.firstFrame(rate, 0))
            for (k in 0 until plan.firstFrame(rate, 3)) {
                val part = (0..2).single { k >= plan.firstFrame(rate, it) && k < plan.firstFrame(rate, it + 1) }
                assertEquals(plan.part(k * 1024 * 1_000_000 / rate), part)
            }
        }
    }

    @Test fun aBigPictureHasShorterParts() {
        val hour = 3_600_000_000L
        assertEquals(6_000_000, CastRelayPlan.gapUs(4_000_000_000, hour)) // 9 Mbit/s
        assertEquals(2_000_000, CastRelayPlan.gapUs(36_000_000_000, hour)) // 80 Mbit/s
        assertEquals(6_000_000, CastRelayPlan.gapUs(-1, hour))
    }

    @Test fun aFileWithoutAUsableIndexIsLeftAlone() {
        assertNull(CastRelayPlan.of(LongArray(0), 60_000_000, 0))
        assertNull(CastRelayPlan.of(seconds(0.0), 600_000_000, 0))
        assertNull(CastRelayPlan.of(seconds(0.0, 5.0), 0, 0))
    }

    private fun track(id: String, language: String, kind: String, main: Boolean = false, label: String? = null) =
        CastRelayPlan.Companion.Track(id, language, label, main, kind)

    @Test fun theSoundsToChooseFromAreNamedAsInThePlayer() {
        val list = CastRelayPlan.sounds(listOf(track("2", "en", "dolby"), track("3", "en", "plain", label = "Commentary"), track("4", "und", "plain")))
        assertEquals(listOf("2", "3", "4"), list.map { it.id })
        assertEquals("Commentary", list[1].name.substringAfter(" · "))
        assertEquals(list[0].name, list[1].name.substringBefore(" · "))
        assertTrue(list.none { it.chosen })
    }

    @Test fun theSoundHeardIsTheOneSent() {
        val tracks = listOf(track("2", "jpn", "plain", main = true), track("3", "eng", "dolby", label = "Commentary"), track("4", "eng", "dolby"))
        assertEquals("3", CastRelayPlan.heard(tracks, "3", listOf("jpn"))?.id) // the player's
        assertEquals("4", CastRelayPlan.heard(tracks, null, listOf("en"))?.id)
        assertEquals("2", CastRelayPlan.heard(tracks, null, listOf("fr"))?.id)
        assertEquals("2", CastRelayPlan.tvs(tracks, "video/mp4")?.id)
        assertTrue(CastRelayPlan.convert(tracks[2], tracks[0]))
        assertTrue(CastRelayPlan.convert(tracks[0], tracks[2])) // the TV would play the other one, silently
        assertFalse(CastRelayPlan.convert(tracks[0], tracks[0]))
        assertFalse(CastRelayPlan.convert(null, null))
        assertFalse(CastRelayPlan.look("plain", asksLanguage = false))
        assertTrue(CastRelayPlan.look("plain", asksLanguage = true))
        for (said in listOf("", "dolby", "dts")) assertTrue(CastRelayPlan.look(said, asksLanguage = false))
    }

    /** Anime with an English dub first, both sounds AAC: the TV would start the dub */
    @Test fun aSoundInTheViewersLanguageIsSentWhenTheTvWouldPlayAnother() {
        val dual = listOf(track("1", "eng", "plain", main = true), track("2", "jpn", "plain"))
        fun sent(vararg languages: String) = CastRelayPlan.heard(dual, null, languages.toList()).let { it?.id to CastRelayPlan.convert(it, CastRelayPlan.tvs(dual, "video/x-matroska")) }
        assertEquals("2" to true, sent("jpn", "eng"))
        assertEquals("the TV's own", "1" to false, sent("eng"))
        assertEquals("in neither", "1" to false, sent("kor", "fre"))
        assertEquals("no language set", "1" to false, sent())
    }

    /** Google's receiver reads the file's own mark for its main sound in MP4 only, and starts an MKV's first */
    @Test fun theTvsOwnSoundGoesByTheKindOfFile() {
        val dubFirst = listOf(track("1", "eng", "plain"), track("2", "jpn", "plain", main = true))
        assertEquals("1", CastRelayPlan.tvs(dubFirst, "video/x-matroska")?.id)
        assertEquals("1", CastRelayPlan.tvs(dubFirst, "video/webm")?.id)
        assertEquals("2", CastRelayPlan.tvs(dubFirst, "video/mp4")?.id)
        assertEquals("none marked", "1", CastRelayPlan.tvs(dubFirst.map { it.copy(main = false) }, "video/mp4")?.id)
        assertEquals(null, CastRelayPlan.tvs(emptyList(), "video/mp4"))
    }

    @Test fun ofSeveralInALanguageTheFilesMainOneIsHeard() {
        val described = listOf(track("1", "eng", "plain", label = "Audio Description"), track("2", "eng", "plain", main = true), track("3", "jpn", "plain"))
        assertEquals("2", CastRelayPlan.heard(described, null, listOf("eng"))?.id)
        assertEquals("3", CastRelayPlan.heard(described, null, listOf("jpn", "eng"))?.id)
        assertFalse("already the TV's", CastRelayPlan.convert(CastRelayPlan.heard(described, null, listOf("eng")), CastRelayPlan.tvs(described, "video/mp4")))
    }

    @Test fun theAddressOnTheTvsNetwork() {
        fun ip(s: String) = InetAddress.getByName(s) as Inet4Address
        val mine = listOf(ip("10.0.0.4") to 24, ip("192.168.1.20") to 24, ip("100.90.1.2") to 32)
        assertEquals(ip("192.168.1.20"), CastRelayPlan.address(mine, ip("192.168.1.77")))
        assertEquals(ip("10.0.0.4"), CastRelayPlan.address(mine, null))
        assertNull(CastRelayPlan.address(listOf(ip("100.90.1.2") to 32), ip("192.168.1.77")))
    }

    // ---- the sound

    private fun wave(hz: Double, rate: Int, channels: Int, moments: Int, only: Int) =
        ShortArray(moments * channels) { if (it % channels == only) (10_000 * sin(2 * PI * hz * (it / channels) / rate)).toInt().toShort() else 0 }

    private fun loudest(s: ShortArray, side: Int) = s.filterIndexed { i, _ -> i % 2 == side && i > 400 }.maxOf { abs(it.toInt()) }

    @Test fun surroundIsHeardOnTheRightSides() {
        val heard = (0 until 6).map { c -> CastStereo(48_000, 6, 48_000).mix(wave(400.0, 48_000, 6, 4_800, c)).let { loudest(it, 0) to loudest(it, 1) } }
        assertEquals(listOf(true to false, false to true, true to true, false to false, true to false, false to true), heard.map { (l, r) -> (l > 1_000) to (r > 1_000) })
        assertEquals(heard[2].first, heard[2].second)
        val stereo = wave(400.0, 48_000, 2, 4_800, 0)
        assertArrayEquals("stereo is left as it is", stereo, CastStereo(48_000, 2, 48_000).mix(stereo))
    }

    @Test fun soundTooLoudTogetherIsntTorn() {
        val all = ShortArray(6 * 100) { 32_767 }
        for (v in CastStereo(48_000, 6, 48_000).mix(all)) assertTrue(v in 30_000..32_767)
    }

    @Test fun fasterSoundIsSlowedInAnyPieces() {
        for ((rate, out) in listOf(96_000 to 48_000, 192_000 to 48_000, 88_200 to 44_100, 44_100 to 48_000)) {
            val whole = CastStereo(rate, 2, out).mix(wave(1_000.0, rate, 2, rate / 10, 0))
            assertEquals("$rate", out / 10, whole.size / 2, 1)
            assertTrue("$rate", loudest(whole, 0) in 9_700..10_050)
            val inPieces = CastStereo(rate, 2, out)
            val source = wave(1_000.0, rate, 2, rate / 10, 0)
            val made = source.toList().chunked(2 * 357).flatMap { inPieces.mix(it.toShortArray()).toList() }
            assertEquals(whole.toList(), made)
            if (rate > 48_000) assertTrue("what can't be heard isn't turned into noise", loudest(CastStereo(rate, 2, out).mix(wave(rate / 2.0 - 3_000, rate, 2, rate / 10, 0)), 0) < 150)
        }
    }

    private fun assertEquals(what: String, expected: Int, actual: Int, give: Int) = assertTrue("$what: $actual, not $expected", abs(expected - actual) <= give)

    @Test fun soundGoesWhereItsTimeSays() {
        val frames = ArrayList<ShortArray>()
        val grid = CastSoundGrid(48_000, 1_024) { frames += it.copyOf() }
        fun part(n: Int, v: Int) = ShortArray(n * 2) { v.toShort() }
        grid.put(0, part(1_536, 1)) // (from before the start: only what's after it stays)
        assertEquals(1_536, grid.next)
        grid.put(32_400, part(1_536, 2)) // (0.4 ms off: a rounding)
        assertEquals(3_072, grid.next)
        grid.put(1_000_000, part(1_024, 3)) // a gap
        assertEquals(49_024, grid.next)
        grid.silence(51_200)
        val all = frames.flatMap { f -> f.filterIndexed { i, _ -> i % 2 == 0 } }
        assertEquals(50_176, all.size)
        assertEquals(mapOf(1 to 512, 2 to 1_536, 0 to 50_176 - 512 - 1_536 - 1_024, 3 to 1_024), all.groupingBy { it.toInt() }.eachCount())
        assertEquals(3, all[48_000 - 1_024].toInt())
        assertEquals(0, all[48_000 - 1_025].toInt())
    }
}
