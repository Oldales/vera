package com.notdxbi.dxbi.tv

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.playback.CastMediaSpec

class CastMediaSpecTest {

    @Test
    fun resolvesContentTypesForAdaptiveAndProgressiveStreams() {
        val hls = CastMediaSpec.build(JSONObject().put("url", "https://cdn.example/master.m3u8?token=1"))
        assertNull(hls.refusalReason)
        assertEquals("application/x-mpegurl", hls.contentType)

        val hlsExtensionless = CastMediaSpec.build(
            JSONObject()
                .put("url", "https://proxy.example/play/abc")
                .put("mimeType", "application/vnd.apple.mpegurl"),
        )
        assertEquals("application/x-mpegurl", hlsExtensionless.contentType)

        val hlsFromHead = CastMediaSpec.build(
            JSONObject().put("url", "https://proxy.example/play/abc"),
            probedContentType = "text/plain",
            probedHead = "#EXTM3U\n#EXT-X-VERSION:3\n",
        )
        assertEquals("application/x-mpegurl", hlsFromHead.contentType)

        val dash = CastMediaSpec.build(JSONObject().put("url", "https://cdn.example/stream.mpd"))
        assertEquals("application/dash+xml", dash.contentType)

        val mkv = CastMediaSpec.build(JSONObject().put("url", "https://cdn.example/movie.mkv"))
        assertEquals("video/x-matroska", mkv.contentType)

        val webm = CastMediaSpec.build(JSONObject().put("url", "https://cdn.example/clip.webm?sig=2"))
        assertEquals("video/webm", webm.contentType)

        val mp4 = CastMediaSpec.build(JSONObject().put("url", "https://cdn.example/movie.mp4"))
        assertEquals("video/mp4", mp4.contentType)

        val opaque = CastMediaSpec.build(JSONObject().put("url", "https://proxy.example/stream/opaque123"))
        assertNull(opaque.contentType)
        assertTrue(CastMediaSpec.needsProbe(JSONObject().put("url", "https://proxy.example/stream/opaque123"), opaque))
        assertFalse(CastMediaSpec.needsProbe(JSONObject().put("url", "https://cdn.example/movie.mp4"), mp4))

        // Generic octet-stream does not suppress probing, and falls back to video/mp4 once probed
        val octetStream = JSONObject()
            .put("url", "https://proxy.example/stream/opaque123")
            .put("mimeType", "application/octet-stream")
        val beforeProbe = CastMediaSpec.build(octetStream)
        assertNull(beforeProbe.contentType)
        assertTrue(CastMediaSpec.needsProbe(octetStream, beforeProbe))
        val afterProbe = CastMediaSpec.build(octetStream, probedContentType = "application/octet-stream", probed = true)
        assertEquals("video/mp4", afterProbe.contentType)

        // Already probed by PlayerActivity (veraProbed=true) skips a duplicate probe and falls back to video/mp4
        val preProbed = JSONObject()
            .put("url", "https://proxy.example/stream/opaque123")
            .put("veraProbed", true)
        val preProbedSpec = CastMediaSpec.build(preProbed)
        assertEquals("video/mp4", preProbedSpec.contentType)
        assertFalse(CastMediaSpec.needsProbe(preProbed, preProbedSpec))
    }

    @Test
    fun includesOnlyCastableVttTracksAndSelectsActiveTrack() {
        val subs = JSONArray()
            .put(JSONObject().put("url", "https://subs.example/en.srt").put("lang", "eng").put("label", "English SRT").put("start", true))
            .put(JSONObject().put("url", "https://subs.example/en.ass").put("lang", "eng").put("label", "English ASS"))
            .put(JSONObject().put("url", "http://127.0.0.1:11470/local.vtt").put("lang", "eng").put("label", "Local VTT"))
            .put(JSONObject().put("url", "https://subs.example/en.vtt?sig=1").put("lang", "eng").put("label", "English VTT").put("start", true))
            .put(JSONObject().put("url", "https://subs.example/fr.vtt").put("lang", "fre").put("label", "French VTT"))

        val stream = JSONObject()
            .put("url", "https://cdn.example/movie.mp4")
            .put("subtitles", subs)

        // Initial Cast.play selects the launch-time start=true VTT track
        val initial = CastMediaSpec.build(stream)
        assertEquals(2, initial.tracks.size)
        assertEquals("https://subs.example/en.vtt?sig=1", initial.tracks[0].url)
        assertEquals("text/vtt", initial.tracks[0].contentType)
        assertEquals("eng", initial.tracks[0].language)
        assertEquals("English VTT", initial.tracks[0].name)
        assertEquals("https://subs.example/fr.vtt", initial.tracks[1].url)
        assertArrayEquals(longArrayOf(1L), initial.activeTrackIds)

        // Cast.takeOver after user switched to French VTT selects track 2
        val switchedToFr = CastMediaSpec.build(
            stream,
            selectedSubtitle = SelectedSubtitle("https://subs.example/fr.vtt", "fre", "French VTT"),
            hasExplicitSubtitleSelection = true,
        )
        assertEquals(2, switchedToFr.tracks.size)
        assertArrayEquals(longArrayOf(2L), switchedToFr.activeTrackIds)

        // Cast.takeOver after user attached a late VTT subtitle appends and activates it
        val lateVtt = CastMediaSpec.build(
            stream,
            selectedSubtitle = SelectedSubtitle("https://subs.example/late-es.vtt", "spa", "Spanish Late"),
            hasExplicitSubtitleSelection = true,
        )
        assertEquals(3, lateVtt.tracks.size)
        assertEquals("https://subs.example/late-es.vtt", lateVtt.tracks[2].url)
        assertArrayEquals(longArrayOf(3L), lateVtt.activeTrackIds)

        // Cast.takeOver when user turned subtitles off sends tracks available but no active track
        val subsOff = CastMediaSpec.build(
            stream,
            selectedSubtitle = null,
            hasExplicitSubtitleSelection = true,
        )
        assertEquals(2, subsOff.tracks.size)
        assertArrayEquals(longArrayOf(), subsOff.activeTrackIds)

        // Cast.takeOver when user had an SRT selected leaves activeTrackIds empty (never sends SRT)
        val selectedSrt = CastMediaSpec.build(
            stream,
            selectedSubtitle = SelectedSubtitle("https://subs.example/en.srt", "eng", "English SRT"),
            hasExplicitSubtitleSelection = true,
        )
        assertEquals(2, selectedSrt.tracks.size)
        assertArrayEquals(longArrayOf(), selectedSrt.activeTrackIds)
    }

    @Test
    fun refusesTorrentsAndCustomHeaderStreamsForBothPlayAndTakeOver() {
        val torrent = JSONObject().put("url", "http://127.0.0.1:11470/file.mkv").put("torrent", true)
        assertEquals(CastMediaSpec.REFUSE_TORRENT, CastMediaSpec.refusalReason(torrent))
        assertEquals(CastMediaSpec.REFUSE_TORRENT, CastMediaSpec.build(torrent).refusalReason)

        val withHeaders = JSONObject()
            .put("url", "https://cdn.example/movie.mp4")
            .put("headers", JSONObject().put("Referer", "https://site.example/"))
        assertTrue(CastMediaSpec.hasCustomHeaders(withHeaders))
        assertEquals(CastMediaSpec.REFUSE_CUSTOM_HEADERS, CastMediaSpec.refusalReason(withHeaders))
        val refused = CastMediaSpec.build(withHeaders, hasExplicitSubtitleSelection = true)
        assertNotNull(refused.refusalReason)
        assertTrue(refused.tracks.isEmpty())
        assertArrayEquals(longArrayOf(), refused.activeTrackIds)

        // Empty headers object does not refuse
        val emptyHeaders = JSONObject()
            .put("url", "https://cdn.example/movie.mp4")
            .put("headers", JSONObject())
        assertFalse(CastMediaSpec.hasCustomHeaders(emptyHeaders))
        assertNull(CastMediaSpec.refusalReason(emptyHeaders))
    }
}
