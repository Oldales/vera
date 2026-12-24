package com.notdxbi.dxbi.tv

import com.google.android.gms.cast.TextTrackStyle
import com.notdxbi.dxbi.tv.playback.CastRelayPlan
import com.notdxbi.dxbi.tv.playback.CastSubtitleEntry
import com.notdxbi.dxbi.tv.playback.CastSubtitleLook
import com.notdxbi.dxbi.tv.playback.CastSubtitleRegistry
import com.notdxbi.dxbi.tv.playback.CastSubtitleStyle
import com.notdxbi.dxbi.tv.playback.CastSubtitleWatchdog
import com.notdxbi.dxbi.tv.playback.VeraSubtitles
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.Inet4Address
import java.net.InetAddress

class CastSubtitleTracksTest {

    private fun entry(
        url: String,
        lang: String? = "eng",
        label: String? = "English",
        source: Int = VeraSubtitles.FROM_ADDON,
        forced: Boolean = false,
    ) = CastSubtitleEntry(url, lang, label, source, forced)

    @Test
    fun assignsStableIdsAcrossReloadsAndLateAddonSubtitles() {
        val reg = CastSubtitleRegistry(preferredLanguages = listOf("eng", "fre"))
        val url1 = "https://subs.example/en.srt"
        val url2 = "https://subs.example/fr.ass"
        val lateUrl = "http://127.0.0.1:11470/subtitles/late-es.vtt"

        val id1 = reg.register(entry(url1, "eng", "English"))
        val id2 = reg.register(entry(url2, "fre", "French"))
        assertEquals(1L, id1)
        assertEquals(2L, id2)

        // Duplicate registration keeps the exact same ID.
        assertEquals(1L, reg.register(entry("  $url1  ", "eng", "English duplicate")))

        // Non-http(s) URLs are rejected.
        assertNull(reg.register(entry("file:///etc/passwd", "eng", "Local file")))
        assertNull(reg.register(entry("javascript:alert(1)", "eng", "Bad scheme")))

        // Late addon subtitles (including loopback URLs) receive new monotonic IDs without shifting earlier IDs.
        reg.registerAll(listOf(entry(lateUrl, "spa", "Spanish")))
        val lateId = reg.idOf(lateUrl)
        assertEquals(3L, lateId)
        assertEquals(1L, reg.idOf(url1))
        assertEquals(2L, reg.idOf(url2))

        // Switching active track across reloads keeps every track's ID identical.
        val firstLoad = reg.select(activeUrl = url1, directLink = true) { id -> "http://192.168.1.5:8080/sec/$id.vtt?offset=0" }
        val secondLoad = reg.select(activeUrl = lateUrl, directLink = true) { id -> "http://192.168.1.5:8080/sec/$id.vtt?offset=250" }

        assertEquals(1L, firstLoad.first { it.active }.id)
        assertEquals(3L, secondLoad.first { it.active }.id)
        assertEquals(1L, secondLoad.first { it.name == "English" }.id)
        assertEquals(2L, secondLoad.first { it.name == "French" }.id)
    }

    @Test
    fun ranksActiveFirstThenPreferredLanguagesByVeraSubtitlesAndCapsAtSix() {
        val reg = CastSubtitleRegistry(preferredLanguages = listOf("eng", "fre"))
        val spanishActive = "https://subs.example/es.srt"
        val enSigns = "https://subs.example/en-signs.ass"
        val enAddon1 = "https://subs.example/en-addon-1.srt"
        val enStream = "https://subs.example/en-stream.srt"
        val enAddon2 = "https://subs.example/en-addon-2.srt"
        val enAddon3 = "https://subs.example/en-addon-3.srt"
        val frAddon1 = "https://subs.example/fr-addon-1.srt"
        val frStream = "https://subs.example/fr-stream.srt"
        val deAddon = "https://subs.example/de.srt"
        val itAddon = "https://subs.example/it.srt"

        reg.registerAll(
            listOf(
                entry(deAddon, "deu", "German"),
                entry(itAddon, "ita", "Italian"),
                entry(enSigns, "eng", "English Signs & Songs", VeraSubtitles.WITH_STREAM),
                entry(enAddon1, "eng", "English Addon 1", VeraSubtitles.FROM_ADDON),
                entry(enStream, "eng", "English Stream", VeraSubtitles.WITH_STREAM),
                entry(enAddon2, "eng", "English Addon 2", VeraSubtitles.FROM_ADDON),
                entry(enAddon3, "eng", "English Addon 3", VeraSubtitles.FROM_ADDON),
                entry(frAddon1, "fre", "French Addon", VeraSubtitles.FROM_ADDON),
                entry(frStream, "fra", "French Stream", VeraSubtitles.WITH_STREAM),
                entry(spanishActive, "spa", "Spanish Active", VeraSubtitles.FROM_ADDON),
            ),
        )

        val tracks = reg.select(activeUrl = spanishActive, directLink = true) { id -> "http://192.168.1.5:9000/s/$id.vtt?offset=0" }
        assertEquals(CastSubtitleRegistry.MAX_TRACKS, tracks.size)
        assertEquals(6, tracks.size)

        // Active track is always first and the only active track.
        assertEquals("Spanish Active", tracks[0].name)
        assertTrue(tracks[0].active)
        assertTrue(tracks.drop(1).none { it.active })

        // VeraSubtitles.top ranks preferred language #1 (eng: stream before addon) ahead of #2 (fre: stream before addon).
        val names = tracks.map { it.name }
        assertEquals("English Stream", tracks[1].name)
        assertEquals("English Addon 1", tracks[2].name)
        assertEquals("French Stream", tracks[3].name)
        assertEquals("French Addon", tracks[4].name)

        // Unrequested languages (German, Italian) are never attached while preferred languages fill slots.
        assertTrue(tracks.none { it.name == "German" || it.name == "Italian" })

        // Signs-only ranks after full tracks in the same language.
        assertTrue(names.indexOf("English Stream") < names.indexOf("English Addon 1"))
        if ("English Signs & Songs" in names) {
            assertTrue(names.indexOf("English Addon 1") < names.indexOf("English Signs & Songs"))
        }
    }

    @Test
    fun directLinkWithSubtitlesOffAttachesNoneWhileRelayedAttachesPreferred() {
        val reg = CastSubtitleRegistry(preferredLanguages = listOf("eng"))
        reg.register(entry("https://subs.example/en.srt", "eng", "English"))
        reg.register(entry("https://subs.example/fr.srt", "fre", "French"))

        // Direct link + subtitles OFF -> empty list (#54 CORS safety).
        assertTrue(reg.select(activeUrl = null, directLink = true) { "http://192.168.1.5:9000/s/$it.vtt" }.isEmpty())

        // Relayed video + subtitles OFF -> preferred tracks attached (all inactive).
        val relayedOff = reg.select(activeUrl = null, directLink = false) { "http://192.168.1.5:9000/s/$it.vtt" }
        assertEquals(1, relayedOff.size)
        assertEquals("English", relayedOff[0].name)
        assertFalse(relayedOff[0].active)
    }

    @Test
    fun enforcesTrackPayloadBudgetWellUnderCastMessageLimit() {
        val reg = CastSubtitleRegistry(preferredLanguages = listOf("eng"))
        val giantLabel = "A".repeat(20_000)
        for (i in 1..10) {
            reg.register(entry("https://subs.example/en-$i.srt", "eng", "$giantLabel-$i"))
        }

        val tracks = reg.select(activeUrl = "https://subs.example/en-1.srt", directLink = true) { id ->
            "http://192.168.1.5:9000/${"a".repeat(32)}/$id.vtt?offset=0&line=95"
        }
        assertEquals(6, tracks.size)
        for (t in tracks) {
            assertTrue("Track name must be capped", t.name.length <= CastSubtitleRegistry.MAX_NAME_CHARS)
        }
        val estimatedTotalBytes = tracks.sumOf { CastSubtitleRegistry.estimateTrackJsonBytes(it) }
        assertTrue("Serialized tracks ($estimatedTotalBytes B) must stay well under 65,536 B", estimatedTotalBytes < CastSubtitleRegistry.MAX_TRACKS_PAYLOAD_BYTES)

        // Even with a very tight byte budget, active track is kept and secondary tracks stop before exceeding budget.
        val tight = reg.select(
            activeUrl = "https://subs.example/en-1.srt",
            directLink = true,
            maxPayloadBytes = 500,
        ) { id -> "http://192.168.1.5:9000/${"a".repeat(32)}/$id.vtt?offset=0&line=95" }
        assertTrue(tight.isNotEmpty())
        assertTrue(tight[0].active)
        assertTrue(tight.size < 6)
    }

    @Test
    fun parsesStreamSubtitlesIncludingLoopbackLinks() {
        val stream = JSONObject().put(
            "subtitles",
            JSONArray()
                .put(JSONObject().put("url", "http://127.0.0.1:11470/sub/1.srt").put("lang", "eng").put("label", "Local").put("source", "stream"))
                .put(JSONObject().put("url", "https://subs.example/2.ass").put("lang", "jpn").put("label", "Japanese"))
                .put(JSONObject().put("url", "file:///sdcard/bad.srt").put("lang", "eng").put("label", "File")),
        )
        val entries = CastSubtitleEntry.fromStream(stream)
        assertEquals(2, entries.size)
        assertEquals("http://127.0.0.1:11470/sub/1.srt", entries[0].url)
        assertEquals(VeraSubtitles.WITH_STREAM, entries[0].source)
        assertEquals("https://subs.example/2.ass", entries[1].url)
        assertEquals(VeraSubtitles.FROM_ADDON, entries[1].source)
    }

    @Test
    fun watchdogFiresOnceAfterFiveSecondsOfPlayingWithoutSubtitleRequest() {
        var firedCount = 0
        val wd = CastSubtitleWatchdog(onSilentFailure = { firedCount++ })

        // Load with active subtitle, not yet playing.
        wd.onLoad(hasActiveSubtitle = true, playing = false, nowMs = 0L)
        assertFalse(wd.tick(10_000L))
        assertEquals(0, firedCount)

        // Starts playing at t=10_000 for 2 s, then buffers/pauses for 20 s -> must NOT fire.
        assertFalse(wd.onPlaybackState(playing = true, nowMs = 10_000L))
        assertEquals(5_000L, wd.remainingMs(10_000L))
        assertFalse(wd.tick(12_000L))
        assertEquals(3_000L, wd.remainingMs(12_000L))
        assertFalse(wd.onPlaybackState(playing = false, nowMs = 12_000L))
        assertFalse(wd.tick(32_000L))
        assertEquals(3_000L, wd.remainingMs(32_000L))

        // Resumes playing at t=32_000: 2.999 s later (4.999 s total) still false; at 5.000 s fires ONCE.
        assertFalse(wd.onPlaybackState(playing = true, nowMs = 32_000L))
        assertFalse(wd.tick(34_999L))
        assertEquals(0, firedCount)
        assertTrue(wd.tick(35_000L))
        assertEquals(1, firedCount)
        assertNull(wd.remainingMs(35_000L))

        // Further ticks never fire a second time for the same load.
        assertFalse(wd.tick(40_000L))
        assertFalse(wd.tick(60_000L))
        assertEquals(1, firedCount)

        // A new load resets the watchdog; a request before 5 s suppresses it completely.
        wd.onLoad(hasActiveSubtitle = true, playing = false, nowMs = 60_000L)
        wd.onSubtitleRequested()
        assertNull(wd.remainingMs(60_500L))
        assertFalse(wd.onPlaybackState(playing = true, nowMs = 61_000L))
        assertFalse(wd.tick(80_000L))
        assertEquals(1, firedCount)

        // Subtitles OFF never fires.
        wd.onLoad(hasActiveSubtitle = false, playing = true, nowMs = 90_000L)
        assertNull(wd.remainingMs(90_000L))
        assertFalse(wd.tick(120_000L))
        assertEquals(1, firedCount)
    }

    @Test
    fun mapsSubtitleSettingsToTextTrackStyleValuesAndLinePercent() {
        // Defaults when subtitleStyle is null
        val defaults = CastSubtitleStyle.from(null)
        assertEquals(1.0f, defaults.fontScale, 0.001f)
        assertEquals(0xFFFFFFFF.toInt(), defaults.foregroundColor)
        assertEquals(0x00000000, defaults.backgroundColor)
        assertEquals(TextTrackStyle.EDGE_TYPE_OUTLINE, defaults.edgeType)
        assertEquals(0xFF000000.toInt(), defaults.edgeColor)
        assertEquals(TextTrackStyle.WINDOW_TYPE_NONE, defaults.windowType)
        assertEquals(0x00000000, defaults.windowColor)
        assertEquals(TextTrackStyle.FONT_FAMILY_SANS_SERIF, defaults.fontGenericFamily)
        assertEquals(TextTrackStyle.FONT_STYLE_NORMAL, defaults.fontStyle)
        assertEquals(95, defaults.linePercent)

        // Custom size, #RRGGBBAA colour + opacity, semi-transparent box, transparent outline, bold, height=20
        val custom = CastSubtitleStyle.from(
            JSONObject()
                .put("size", 125)
                .put("text", "#FFFF00FF") // opaque yellow in CSS #RRGGBBAA
                .put("opacity", 50)
                .put("background", "#00000080") // 50% black box
                .put("outline", "#00000000") // outline disabled
                .put("bold", true)
                .put("offset", 20),
            sizeFactor = 1.3f,
        )
        assertEquals(1.625f, custom.fontScale, 0.001f)
        assertEquals(0x7FFFFF00, custom.foregroundColor) // (255 * 0.5).toInt() = 127 = 0x7F
        assertEquals(0x80000000.toInt(), custom.backgroundColor)
        assertEquals(TextTrackStyle.EDGE_TYPE_NONE, custom.edgeType)
        assertEquals(0x00000000, custom.edgeColor)
        assertEquals(TextTrackStyle.FONT_STYLE_BOLD, custom.fontStyle)
        assertEquals(80, custom.linePercent)

        // 6-digit #RRGGBB colors + clamping extremes
        val clamped = CastSubtitleStyle.from(
            JSONObject()
                .put("size", 999)
                .put("text", "#112233")
                .put("outline", "#445566")
                .put("offset", 99),
            sizeFactor = 2.0f,
        )
        assertEquals(3.0f, clamped.fontScale, 0.001f)
        assertEquals(0xFF112233.toInt(), clamped.foregroundColor)
        assertEquals(TextTrackStyle.EDGE_TYPE_OUTLINE, clamped.edgeType)
        assertEquals(0xFF445566.toInt(), clamped.edgeColor)
        assertEquals(60, clamped.linePercent)

        // Cast SDK TextTrackStyle conversion carries every field
        val sdkStyle = custom.toTextTrackStyle()
        assertNotNull(sdkStyle)
        assertEquals(custom.fontScale, sdkStyle.fontScale, 0.001f)
        assertEquals(custom.foregroundColor, sdkStyle.foregroundColor)
        assertEquals(custom.backgroundColor, sdkStyle.backgroundColor)
        assertEquals(custom.edgeType, sdkStyle.edgeType)
        assertEquals(custom.edgeColor, sdkStyle.edgeColor)
        assertEquals(custom.fontStyle, sdkStyle.fontStyle)
    }

    @Test
    fun leavesVpnInterfacesOutForLanServing() {
        fun ip(s: String) = InetAddress.getByName(s) as Inet4Address


        assertTrue(CastRelayPlan.usableInterface("wlan0", isUp = true, isLoopback = false, isPointToPoint = false))
        assertTrue(CastRelayPlan.usableInterface("eth0", isUp = true, isLoopback = false, isPointToPoint = false))
        assertFalse(CastRelayPlan.usableInterface("tun0", isUp = true, isLoopback = false, isPointToPoint = false))
        assertFalse(CastRelayPlan.usableInterface("tailscale0", isUp = true, isLoopback = false, isPointToPoint = false))
        assertFalse(CastRelayPlan.usableInterface("wg0", isUp = true, isLoopback = false, isPointToPoint = false))
        assertFalse(CastRelayPlan.usableInterface("lo", isUp = true, isLoopback = true, isPointToPoint = false))
        assertFalse(CastRelayPlan.usableInterface("wlan0", isUp = false, isLoopback = false, isPointToPoint = false))

        // A Wi-Fi in 100.64.0.0/10 with the TV on it is served; without a TV known, such an address is no guess
        assertEquals(ip("100.90.1.2"), CastRelayPlan.address(listOf(ip("100.90.1.2") to 24), ip("100.90.1.5")))
        assertNull(CastRelayPlan.address(listOf(ip("100.90.1.2") to 32), null))
        assertEquals(
            ip("192.168.1.20"),
            CastRelayPlan.address(listOf(ip("100.90.1.2") to 10, ip("192.168.1.20") to 24), ip("192.168.1.77")),
        )
    }

    /** The screen's size and colours go over the viewer's settings, which keep the rest */
    @Test
    fun aLookGoesOverTheSettings() {
        val settings = JSONObject().put("size", 150).put("text", "#FFFF00").put("background", "#00000080").put("bold", true)
        val own = CastSubtitleStyle.from(settings, CastSubtitleLook())
        assertEquals(CastSubtitleStyle.from(settings), own)
        val large = CastSubtitleStyle.from(settings, CastSubtitleLook(size = 1.4f, background = 0))
        assertEquals(2.1f, large.fontScale, 0.001f)
        assertEquals(own.copy(fontScale = large.fontScale, backgroundColor = 0), large)
    }
}
