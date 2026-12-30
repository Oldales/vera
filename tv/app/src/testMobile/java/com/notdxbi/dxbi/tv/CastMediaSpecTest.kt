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
import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.playback.CastMediaSpec

class CastMediaSpecTest {

    @Test
    fun refusesBothThePageHintAndANewerProbeWithAnAdultDestination() {
        val stream = JSONObject().put("url", "https://cdn.example/play?key=xxx")
        val marked = "https://cdn.example/%58%58%58/movie.mkv"
        assertNull(CastMediaSpec.refusalReason(stream))
        assertNotNull(CastMediaSpec.build(stream, probedResolvedUrl = marked, probed = true).refusalReason)
        stream.put("resolvedUrl", marked)
        assertNotNull(CastMediaSpec.refusalReason(stream))
        stream.put("veraAdultTitle", "xXx")
        assertNull(CastMediaSpec.refusalReason(stream))
    }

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

        // Cast.takeOver when user turned subtitles off sends none: one listed can keep the video from starting (CORS)
        val subsOff = CastMediaSpec.build(
            stream,
            selectedSubtitle = null,
            hasExplicitSubtitleSelection = true,
        )
        assertTrue(subsOff.tracks.isEmpty())
        assertArrayEquals(longArrayOf(), subsOff.activeTrackIds)

        // Cast.takeOver when user had an SRT selected leaves activeTrackIds empty (never sends SRT)
        val selectedSrt = CastMediaSpec.build(
            stream,
            selectedSubtitle = SelectedSubtitle("https://subs.example/en.srt", "eng", "English SRT"),
            hasExplicitSubtitleSelection = true,
        )
        assertTrue(selectedSrt.tracks.isEmpty())
        assertArrayEquals(longArrayOf(), selectedSrt.activeTrackIds)
    }

    @Test
    fun foreignOnlySubtitlesStartOnCastFromTheTitlesOwnLanguage() {
        fun active(original: String, foreign: Boolean = true) = CastMediaSpec.build(JSONObject()
            .put("url", "https://cdn.example/movie.mp4")
            .put("subtitlesForeign", foreign)
            .put("subtitleMenuLanguage", "eng")
            .put("subtitleLanguage2", "fre")
            .put("originalLanguage", original)
            .put("subtitles", JSONArray()
                .put(JSONObject().put("url", "https://subs.example/fr.vtt").put("lang", "fre").put("label", "French"))
                .put(JSONObject().put("url", "https://subs.example/en.vtt").put("lang", "eng").put("label", "English")))).activeTrackIds
        assertArrayEquals(longArrayOf(2L), active("ja"))
        assertArrayEquals(longArrayOf(), active("en"))
        assertArrayEquals(longArrayOf(), active(""))
        assertArrayEquals(longArrayOf(), active("ja", foreign = false))
    }

    /** Nothing saved, foreign audio: the full subtitle, wherever the signs-only one is listed; the first language still first */
    @Test
    fun aCastStartsWithTheFullSubtitleBeforeASignsOnlyOne() {
        fun starts(vararg subs: Triple<String, String, String>): String? {
            val spec = CastMediaSpec.build(JSONObject().put("url", "https://cdn.example/movie.mp4")
                .put("subtitlesForeign", true).put("subtitleMenuLanguage", "eng").put("subtitleLanguage2", "fre").put("originalLanguage", "ja")
                .put("subtitles", JSONArray(subs.map { (file, lang, label) ->
                    JSONObject().put("url", "https://subs.example/$file").put("lang", lang).put("label", label)
                })))
            return spec.activeTrackIds.singleOrNull()?.let { id -> spec.tracks.single { it.id == id }.url.substringAfterLast('/') }
        }
        val signs = Triple("signs.vtt", "eng", "Signs & Songs")
        val full = Triple("full.vtt", "eng", "English")
        val french = Triple("fr.vtt", "fre", "French")
        assertEquals("full.vtt", starts(signs, full))
        assertEquals("full.vtt", starts(full, signs))
        assertEquals("signs.vtt", starts(signs))
        assertEquals("signs.vtt", starts(french, signs))
        assertEquals("fr.vtt", starts(Triple("fr-signs.vtt", "fre", "French (Forced)"), french))
    }

    /** What the viewer last chose for the title decides, over the page's "start" one and the setting */
    @Test
    fun theChoiceSavedForTheTitleDecidesWhatACastStartsWith() {
        fun sub(file: String, lang: String, label: String, source: String = "addon") = JSONObject()
            .put("url", "https://subs.example/$file").put("lang", lang).put("label", label).put("source", source)
        fun stream(vararg subs: JSONObject) = JSONObject().put("url", "https://cdn.example/movie.mp4").put("subtitles", JSONArray(subs.toList()))
        /** The file a cast starts with (null: none); every castable one is listed with it, and none without */
        fun starts(stream: JSONObject, saved: String?): String? {
            val spec = CastMediaSpec.build(stream, savedSubtitles = saved)
            val castable = (0 until stream.getJSONArray("subtitles").length()).map { stream.getJSONArray("subtitles").getJSONObject(it).getString("url") }
                .filter { it.endsWith(".vtt") }
            assertEquals(if (spec.activeTrackIds.isEmpty()) emptyList<String>() else castable, spec.tracks.map { it.url })
            assertEquals(spec, CastMediaSpec.build(stream, savedSubtitles = saved, probed = true))
            return spec.activeTrackIds.singleOrNull()?.let { id -> spec.tracks.single { it.id == id }.url.substringAfterLast('/') }
        }
        fun always() = stream(
            sub("en.vtt", "eng", "English").put("start", true),
            sub("fr.srt", "fre", "French"),
            sub("fr.vtt", "fre", "French 2"),
            sub("fr-stream.vtt", "fr", "French", source = "stream"),
        ).put("subtitleLanguage", "eng").put("subtitleMenuLanguage", "eng")
        fun foreign(original: String) = always().put("subtitleLanguage", "").put("subtitlesForeign", true).put("originalLanguage", original)
            .also { it.getJSONArray("subtitles").getJSONObject(0).remove("start") }

        for (stream in listOf(always(), foreign("ja"))) {
            assertEquals("en.vtt", starts(stream, null))
            assertNull(starts(stream, "off"))
            assertEquals("fr.vtt", starts(stream, "on:fre|addon"))
            assertEquals("fr-stream.vtt", starts(stream, "on:fra|stream"))
            assertEquals("fr-stream.vtt", starts(stream, "on:fre")) // (older values: the stream's own first)
            assertNull(starts(stream, "on:spa|addon")) // none in that language: not another one
            assertEquals("en.vtt", starts(stream, "on:")) // on, in the language the setting asks for
        }
        assertNull(starts(foreign("en"), null))
        assertEquals("fr.vtt", starts(foreign("en"), "on:fre|addon"))

        // On without a language where subtitles start off: an untagged one from there, else the viewer's language, else any
        assertEquals("en.vtt", starts(foreign("en"), "on:|addon"))
        val untagged = foreign("en").also { it.getJSONArray("subtitles").put(sub("untagged.vtt", "", "Track")) }
        assertEquals("untagged.vtt", starts(untagged, "on:|addon"))
        assertEquals("en.vtt", starts(untagged, "on:|file"))
        assertEquals("fr.vtt", starts(stream(sub("fr.vtt", "fre", "French")).put("subtitlesStartOff", true).put("subtitleMenuLanguage", "eng"), "on:|file"))

        // Signs only when those were picked, or when there's nothing else in the language
        val signs = stream(sub("signs.vtt", "eng", "Signs & Songs"), sub("full.vtt", "eng", "English"))
        assertEquals("full.vtt", starts(signs, "on:eng|addon"))
        assertEquals("signs.vtt", starts(signs, "on:eng|addon|signs"))
        assertEquals("signs.vtt", starts(stream(sub("signs.vtt", "eng", "Signs & Songs")), "on:eng|addon"))

        // The player's own hand-over says what shows right now, whatever is saved
        val handedOver = CastMediaSpec.build(always(), hasExplicitSubtitleSelection = true, savedSubtitles = "on:fre|addon")
        assertArrayEquals(longArrayOf(), handedOver.activeTrackIds)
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

    /** Asked with what the list of streams knows, before the cast there is makes room (refusedPlayLeavesTheCast) */
    @Test
    fun aStreamTheTvCantPlayIsRefusedFromTheList() {
        fun refusal(o: JSONObject) = DevicePlatform.castRefusal(StreamOption.from(0, o))
        assertNull(refusal(JSONObject().put("castable", true)))
        assertNull("a page that doesn't say", refusal(JSONObject()))
        assertEquals(CastMediaSpec.REFUSE_TORRENT, refusal(JSONObject().put("torrent", true).put("castable", false)))
        assertNotNull(refusal(JSONObject().put("castable", false)))
    }

    /** With the phone in between any kind of subtitle will do; without it only WebVTT the TV can open itself */
    @Test
    fun theSubtitleACastStartsWith() {
        val stream = JSONObject().put("url", "https://cdn.example/movie.mp4").put(
            "subtitles",
            JSONArray()
                .put(JSONObject().put("url", "content://phone/file.srt").put("lang", "eng").put("start", true))
                .put(JSONObject().put("url", "http://127.0.0.1:11470/en.srt").put("lang", "eng").put("start", true))
                .put(JSONObject().put("url", "https://subs.example/en.vtt").put("lang", "eng").put("start", true)),
        )
        fun start(any: Boolean, saved: String? = null) =
            CastMediaSpec.startingSubtitle(stream, saved = saved, any = any)
        assertEquals("http://127.0.0.1:11470/en.srt", start(any = true))
        assertEquals("https://subs.example/en.vtt", start(any = false))
        assertNull("turned off for this title", start(any = true, saved = "off"))
    }

    /** A slow addon's subtitles never carry the page's "start" */
    @Test
    fun aSubtitleThatCameLateStartsInTheLanguagesOfTheSettings() {
        fun late(vararg languages: String) = org.json.JSONArray(languages.map { JSONObject().put("url", "https://subs.example/$it.srt").put("lang", it).put("start", false) })
        val always = JSONObject().put("subtitleLanguage", "eng").put("subtitleLanguage2", "fre")
        fun start(stream: JSONObject, vararg languages: String) = CastMediaSpec.startingSubtitle(stream.put("subtitles", late(*languages)), saved = null, any = true)
        assertEquals("https://subs.example/eng.srt", start(always, "ger", "fre", "eng"))
        assertEquals("https://subs.example/fre.srt", start(always, "ger", "fre"))
        assertNull(start(always, "ger"))
        assertNull("they don't start", start(JSONObject().put("subtitleMenuLanguage", "eng"), "eng"))
    }

    @Test
    fun aSubtitleIsWantedByWhatWasSavedAndElseByTheSettings() {
        val always = JSONObject().put("subtitleLanguage", "eng")
        val foreign = JSONObject().put("subtitlesForeign", true).put("subtitleMenuLanguage", "eng")
        assertTrue(CastMediaSpec.wantsSubtitle(always, null))
        assertFalse(CastMediaSpec.wantsSubtitle(always, "off"))
        assertFalse(CastMediaSpec.wantsSubtitle(JSONObject(), null))
        assertTrue(CastMediaSpec.wantsSubtitle(JSONObject(), "on:eng|addon"))
        assertFalse("on, in no language: none would start", CastMediaSpec.wantsSubtitle(JSONObject(), "on:|addon"))
        assertTrue(CastMediaSpec.wantsSubtitle(JSONObject().put("subtitlesStartOff", true), "on:|addon"))
        assertTrue(CastMediaSpec.wantsSubtitle(foreign.put("originalLanguage", "ko"), null))
        assertFalse(CastMediaSpec.wantsSubtitle(foreign.put("originalLanguage", "en"), null))
    }
}
