package com.notdxbi.dxbi.tv.playback

import com.notdxbi.dxbi.tv.playback.VeraStandIn.Why
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

/** A notice clip told from the video (StandInSpec.lean) */
class VeraStandInTest {
    private val mib = 1_048_576L

    private fun bySize(total: Long, listed: Long, titled: Boolean, contentType: String?, start: String = "") =
        VeraStandIn.bySize(total, listed, titled, contentType) { start }

    @Test fun everyAddonsClipIsCaughtByItsSize() {
        // (bytes, measured 2027-01-01: AIOStreams, StremThru, Torrentio, Comet, MediaFusion)
        for (size in listOf(29_947L, 19_856L, 18_847L, 118_743L, 433_923L, 107_701L)) for (listed in listOf(0L, 300_000_000L, 5_000_000_000L)) {
            assertTrue("$size of $listed", bySize(size, listed, true, contentType = "video/mp4"))
        }
    }

    @Test fun realFilesPlay() {
        assertFalse("no size from the server", bySize(-1L, 5_000_000_000L, true, "video/mp4"))
        assertFalse("as small as the addon said", bySize(1_500_000L, 1_500_000L, true, "video/mp4"))
        assertFalse("20 MB or more", bySize(20 * mib, 5_000_000_000L, true, "video/mp4"))
        assertTrue(bySize(20 * mib - 1, 5_000_000_000L, true, "video/mp4"))
        assertFalse("nothing listed, 2 MB", bySize(2 * mib, 0L, true, null))
        assertFalse("no film or episode", bySize(30_000L, 0L, false, "video/mp4"))
        for (type in listOf("application/vnd.apple.mpegurl", "application/x-mpegURL", "application/dash+xml", "audio/mpeg", "text/html; charset=utf-8", "application/json")) {
            assertFalse(type, bySize(30_000L, 5_000_000_000L, true, type))
        }
    }

    @Test fun aPlaylistSentWithoutItsTypePlays() {
        for (start in listOf("#EXTM3U\n#EXT-X-VERSION:3", "\n #EXTM3U", "<?xml version=\"1.0\"?><MPD xmlns=\"urn:mpeg:dash\">", "<dash:MPD >")) {
            for (type in listOf("application/octet-stream", "video/mp4", null)) assertFalse("$start as $type", bySize(900L, 5_000_000_000L, true, type, start))
        }
        assertTrue(bySize(30_000L, 5_000_000_000L, true, "application/octet-stream", "\u0000\u0000\u0000 ftypisom"))
        // (a file that isn't small isn't read for it)
        assertFalse(VeraStandIn.bySize(5_000_000_000L, 5_000_000_000L, true, "video/mp4") { error("read") })
    }

    @Test fun lengthCountsOnlyWithoutASize() {
        assertTrue("AIOStreams' two minutes", VeraStandIn.byLength(false, 120_000L, 45 * 60L))
        assertFalse("its size is known", VeraStandIn.byLength(true, 120_000L, 45 * 60L))
        assertFalse("how long the title runs isn't", VeraStandIn.byLength(false, 120_000L, 0L))
        assertFalse("a short episode", VeraStandIn.byLength(false, 120_000L, 7 * 60L))
        assertFalse("over three minutes", VeraStandIn.byLength(false, 180_001L, 120 * 60L))
        assertFalse("its length isn't known", VeraStandIn.byLength(false, Long.MIN_VALUE + 1, 45 * 60L))
    }

    @Test fun aLinkThatHadTheFilmMayHaveOnlyAClipAfterALostConnection() {
        val answers = VeraStandInAnswers(5_000_000_000L, true, 90 * 60L)
        assertFalse(answers.clip(5_000_000_000L, "video/mp4") { "" })
        assertFalse("the film", answers.clipByLength(120_000L))
        assertTrue("told by its size", answers.clip(29_947L, "video/mp4") { "" })
        assertFalse("no size this time", answers.clip(-1L, "video/mp4") { "" })
        assertTrue("so its length tells", answers.clipByLength(120_000L))
        assertFalse("the film again", answers.clipByLength(90 * 60_000L))
        assertFalse(answers.clip(5_000_000_000L, "video/mp4") { "" })
        assertFalse(answers.clipByLength(120_000L))
    }

    @Test fun theClipsNameSaysWhy() {
        mapOf(
            "/static/downloading.mp4" to Why.DOWNLOADING, "/videos/downloading_v3.mp4" to Why.DOWNLOADING, "/a/MEDIA_NOT_CACHED_YET.mp4" to Why.DOWNLOADING,
            "/static/store_limit_exceeded.mp4" to Why.LIMIT, "/static/429.mp4" to Why.LIMIT, "/static/content_proxy_limit_reached.mp4" to Why.LIMIT,
            "/static/401.mp4" to Why.ACCOUNT, "/static/403.mp4" to Why.ACCOUNT, "/static/payment_required.mp4" to Why.ACCOUNT, "/videos/failed_access_v3.mp4" to Why.ACCOUNT,
            "/static/unavailable_for_legal_reasons.mp4" to Why.BLOCKED, "/videos/failed_infringement_v3.mp4" to Why.BLOCKED,
            "/static/download_failed.mp4" to Why.UNKNOWN, "/static/500.mp4" to Why.UNKNOWN, "/static/no_matching_file.mp4" to Why.UNKNOWN,
            "/playback/abc/downloading" to Why.UNKNOWN, "" to Why.UNKNOWN, null to Why.UNKNOWN,
        ).forEach { (path, why) -> assertEquals(path, why, VeraStandIn.whyOf(path)) }
    }

    @Test fun itIsFoundUnderThePlayersOwnErrors() {
        val clip = VeraStandIn(Why.DOWNLOADING)
        assertSame(clip, VeraStandIn.of(RuntimeException(IOException(clip))))
        assertNull(VeraStandIn.of(IOException("cut off")))
        assertNull(VeraStandIn.of(null))
        assertEquals(VeraCause.CLIP, veraCause(IOException(clip)))
        assertTrue("asked once, then the next stream", VeraCause.CLIP.fatal)
    }
}
