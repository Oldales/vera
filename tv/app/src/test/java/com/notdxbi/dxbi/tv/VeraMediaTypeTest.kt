package com.notdxbi.dxbi.tv

import androidx.media3.common.MimeTypes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.playback.VeraMediaType

class VeraMediaTypeTest {

    @Test
    fun detectsPlainAndQueryM3u8AndMpd() {
        assertEquals(MimeTypes.APPLICATION_M3U8, VeraMediaType.of("https://cdn.example/master.m3u8"))
        assertEquals(MimeTypes.APPLICATION_M3U8, VeraMediaType.of("https://cdn.example/master.M3U8?token=abc&exp=123"))
        assertEquals(MimeTypes.APPLICATION_M3U8, VeraMediaType.of("https://cdn.example/master.m3u8#frag"))
        assertEquals(MimeTypes.APPLICATION_MPD, VeraMediaType.of("https://cdn.example/stream/manifest.mpd"))
        assertEquals(MimeTypes.APPLICATION_MPD, VeraMediaType.of("https://cdn.example/stream/manifest.mpd?sig=xyz"))
        assertNull(VeraMediaType.of("https://cdn.example/movie.mp4"))
        assertNull(VeraMediaType.of("https://cdn.example/movie.mkv?token=1"))
    }

    @Test
    fun detectsEncodedPlaylistInsideProxyQueryAndPath() {
        assertEquals(
            MimeTypes.APPLICATION_M3U8,
            VeraMediaType.of("https://proxy.example/proxy?d=https%3A%2F%2Fcdn.example%2Fhls%2Fmaster.m3u8%3Ftoken%3D1"),
        )
        assertEquals(
            MimeTypes.APPLICATION_M3U8,
            VeraMediaType.of("https://proxy.example/stream?url=https%3A%2F%2Fcdn.example%2Flive.m3u8"),
        )
        assertEquals(
            MimeTypes.APPLICATION_MPD,
            VeraMediaType.of("https://proxy.example/proxy?d=https%3A%2F%2Fcdn.example%2Fdash%2Fmanifest.mpd%3Fkey%3D2"),
        )
        assertEquals(
            MimeTypes.APPLICATION_M3U8,
            VeraMediaType.of("http://127.0.0.1:11470/proxy/d=https%3A%2F%2Fcdn.example%2Findex.m3u8"),
        )
        assertNull(
            VeraMediaType.of("https://proxy.example/proxy?d=https%3A%2F%2Fcdn.example%2Fvideo.mp4"),
        )
    }

    @Test
    fun detectsFromContentTypeHeaders() {
        val url = "https://proxy.example/stream/abc123"
        assertEquals(MimeTypes.APPLICATION_M3U8, VeraMediaType.of(url, contentType = "application/vnd.apple.mpegurl"))
        assertEquals(MimeTypes.APPLICATION_M3U8, VeraMediaType.of(url, contentType = "application/vnd.apple.mpegurl; charset=utf-8"))
        assertEquals(MimeTypes.APPLICATION_M3U8, VeraMediaType.of(url, contentType = "application/x-mpegurl"))
        assertEquals(MimeTypes.APPLICATION_M3U8, VeraMediaType.of(url, contentType = "application/x-mpegURL"))
        assertEquals(MimeTypes.APPLICATION_MPD, VeraMediaType.of(url, contentType = "application/dash+xml"))
        assertEquals(MimeTypes.APPLICATION_MPD, VeraMediaType.of(url, contentType = "application/dash+xml; charset=UTF-8"))
        assertNull(VeraMediaType.of(url, contentType = "video/mp4"))
        assertNull(VeraMediaType.of(url, contentType = "text/plain"))
        assertNull(VeraMediaType.of(url, contentType = "application/octet-stream"))
    }

    @Test
    fun detectsFromHeadBytesEvenWithGenericContentType() {
        val url = "https://proxy.example/stream/token99"
        assertEquals(
            MimeTypes.APPLICATION_M3U8,
            VeraMediaType.of(url, contentType = "text/plain", head = "#EXTM3U\n#EXT-X-VERSION:3\n"),
        )
        assertEquals(
            MimeTypes.APPLICATION_M3U8,
            VeraMediaType.of(url, contentType = "application/octet-stream", head = "\uFEFF  \r\n#EXTM3U\r\n"),
        )
        assertEquals(
            MimeTypes.APPLICATION_MPD,
            VeraMediaType.of(
                url,
                contentType = "text/plain",
                head = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<MPD xmlns=\"urn:mpeg:dash:schema:mpd:2011\" type=\"static\">",
            ),
        )
        assertEquals(
            MimeTypes.APPLICATION_MPD,
            VeraMediaType.of(url, contentType = "application/octet-stream", head = "<mpd:MPD type=\"dynamic\">"),
        )
        assertNull(
            VeraMediaType.of(url, contentType = "text/html", head = "<!DOCTYPE html><html><body><MPD>nope</MPD></body></html>"),
        )
    }

    @Test
    fun detectsFromRedirectResolvedUrl() {
        assertEquals(
            MimeTypes.APPLICATION_M3U8,
            VeraMediaType.of(
                url = "https://debrid.example/play/opaque-id",
                resolvedUrl = "https://cdn.example/hls/master.m3u8?exp=999",
            ),
        )
        assertEquals(
            MimeTypes.APPLICATION_MPD,
            VeraMediaType.of(
                url = "https://debrid.example/play/opaque-id",
                resolvedUrl = "https://cdn.example/dash/stream.mpd",
            ),
        )
    }

    @Test
    fun needsProbeSkipsKnownContainersAndPlaylists() {
        assertTrue(VeraMediaType.needsProbe("https://proxy.example/play/abc123"))
        assertTrue(VeraMediaType.needsProbe("https://proxy.example/stream.php?id=42"))
        assertFalse(VeraMediaType.needsProbe("https://cdn.example/movie.mkv"))
        assertFalse(VeraMediaType.needsProbe("https://cdn.example/movie.mp4?token=1"))
        assertFalse(VeraMediaType.needsProbe("https://cdn.example/master.m3u8"))
        assertFalse(VeraMediaType.needsProbe("https://proxy.example/proxy?d=https%3A%2F%2Fcdn.example%2Fmovie.mkv"))
        assertFalse(VeraMediaType.needsProbe("https://proxy.example/play/123", resolvedUrl = "https://cdn.example/video.mp4"))
    }
}
