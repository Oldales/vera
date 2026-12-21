package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.MimeTypes
import java.net.URLDecoder
import java.util.Locale

/**
 * Pure-JVM adaptive media type detection (HLS / DASH) from URL, redirect target, HTTP Content-Type,
 * and leading response bytes. Shared by [PlayerActivity], [VeraPlayback], and Cast.
 */
object VeraMediaType {
    private val MPD_ROOT = Regex("""<(?:[\w-]+:)?MPD[\s>]""")
    private val PROXY_PARAM_KEYS = setOf("d", "url", "src", "u", "target", "stream", "file", "path", "uri", "link")
    private val PROGRESSIVE_EXTENSIONS = setOf(
        ".mp4", ".mkv", ".webm", ".avi", ".mov", ".m4v", ".ts", ".m2ts", ".mts",
        ".flv", ".wmv", ".mpg", ".mpeg", ".ogv", ".3gp", ".mp3", ".aac", ".flac",
        ".ogg", ".opus", ".wav", ".m4a",
    )

    /**
     * Returns [MimeTypes.APPLICATION_M3U8], [MimeTypes.APPLICATION_MPD], or `null` when the stream
     * should be treated as non-adaptive (progressive/unknown).
     */
    fun of(
        url: String?,
        contentType: String? = null,
        head: String = "",
        resolvedUrl: String? = null,
    ): String? {
        fromContentType(contentType)?.let { return it }
        fromHead(head)?.let { return it }
        fromUrl(resolvedUrl)?.let { return it }
        fromUrl(url)?.let { return it }
        return null
    }

    /**
     * True when [url] (and optional [resolvedUrl]) neither identifies an adaptive playlist nor has
     * a recognized progressive media file extension, so an HTTP probe is worthwhile before starting
     * playback.
     */
    fun needsProbe(url: String?, resolvedUrl: String? = null): Boolean {
        if (url.isNullOrBlank()) return false
        if (of(url, resolvedUrl = resolvedUrl) != null) return false
        if (hasProgressiveExtension(resolvedUrl) || hasProgressiveExtension(url)) return false
        return true
    }

    /** Extracts a known progressive extension (`".mkv"`, `".webm"`, `".mp4"`, …) from [url], if any. */
    fun progressiveExtension(url: String?): String? {
        if (url.isNullOrBlank()) return null
        for (candidate in candidatePaths(url)) {
            val lower = candidate.lowercase(Locale.US)
            val ext = PROGRESSIVE_EXTENSIONS.firstOrNull { lower.endsWith(it) }
            if (ext != null) return ext
        }
        return null
    }

    fun hasProgressiveExtension(url: String?): Boolean = progressiveExtension(url) != null

    fun fromContentType(contentType: String?): String? {
        if (contentType.isNullOrBlank()) return null
        val base = contentType.substringBefore(';').trim().lowercase(Locale.US)
        if (base.isEmpty()) return null
        return when {
            base == "application/vnd.apple.mpegurl" ||
                base == "application/x-mpegurl" ||
                base == "audio/mpegurl" ||
                base == "audio/x-mpegurl" ||
                base == "application/mpegurl" -> MimeTypes.APPLICATION_M3U8
            base == "application/dash+xml" -> MimeTypes.APPLICATION_MPD
            else -> null
        }
    }

    fun fromHead(head: String?): String? {
        if (head.isNullOrEmpty()) return null
        val trimmed = head.trimStart('\uFEFF', ' ', '\t', '\r', '\n')
        if (trimmed.isEmpty()) return null
        if (trimmed.startsWith("#EXTM3U")) {
            val next = trimmed.getOrNull(7)
            if (next == null || next == '\r' || next == '\n' || next == ' ' || next == '\t') {
                return MimeTypes.APPLICATION_M3U8
            }
        }
        val lower = trimmed.lowercase(Locale.US)
        if (lower.startsWith("<!doctype html") || lower.startsWith("<html")) return null
        if (MPD_ROOT.containsMatchIn(trimmed)) return MimeTypes.APPLICATION_MPD
        return null
    }

    fun fromUrl(url: String?): String? {
        if (url.isNullOrBlank()) return null
        for (candidate in candidatePaths(url)) {
            val lower = candidate.lowercase(Locale.US)
            if (lower.endsWith(".m3u8")) return MimeTypes.APPLICATION_M3U8
            if (lower.endsWith(".mpd")) return MimeTypes.APPLICATION_MPD
        }
        return null
    }

    private fun candidatePaths(rawUrl: String): List<String> {
        val out = ArrayList<String>(4)
        val noFrag = rawUrl.trim().substringBefore('#')
        val qIdx = noFrag.indexOf('?')
        val pathPart = if (qIdx >= 0) noFrag.substring(0, qIdx) else noFrag
        val queryPart = if (qIdx >= 0) noFrag.substring(qIdx + 1) else ""

        addDecodedPath(out, pathPart)

        // Path-style proxy parameters such as `/proxy/d=https%3A%2F%2Fcdn.example%2Fmaster.m3u8`
        for (seg in pathPart.split('/')) {
            val eq = seg.indexOf('=')
            if (eq > 0) {
                val key = seg.substring(0, eq).lowercase(Locale.US)
                val value = seg.substring(eq + 1)
                if (key in PROXY_PARAM_KEYS && value.isNotEmpty()) {
                    addEmbeddedUrlPaths(out, value)
                }
            }
        }

        if (queryPart.isNotEmpty()) {
            for (pair in queryPart.split('&')) {
                if (pair.isEmpty()) continue
                val eq = pair.indexOf('=')
                val key = (if (eq >= 0) pair.substring(0, eq) else "").lowercase(Locale.US)
                val value = if (eq >= 0) pair.substring(eq + 1) else pair
                if (value.isEmpty()) continue
                val decoded = decodeRepeated(value)
                if (key in PROXY_PARAM_KEYS ||
                    decoded.startsWith("http://", ignoreCase = true) ||
                    decoded.startsWith("https://", ignoreCase = true) ||
                    decoded.startsWith("/")
                ) {
                    addEmbeddedUrlPaths(out, value)
                }
            }
        }
        return out
    }

    private fun addEmbeddedUrlPaths(out: MutableList<String>, rawValue: String) {
        val decoded = decodeRepeated(rawValue).substringBefore('#')
        if (decoded.isEmpty()) return
        val innerPath = decoded.substringBefore('?')
        addDecodedPath(out, innerPath)
    }

    private fun addDecodedPath(out: MutableList<String>, rawPath: String) {
        if (rawPath.isEmpty()) return
        out += rawPath
        val decoded = decodeOnce(rawPath)
        if (decoded != rawPath && decoded.isNotEmpty()) out += decoded
    }

    private fun decodeRepeated(value: String): String {
        var cur = value
        repeat(2) {
            val next = decodeOnce(cur)
            if (next == cur) return cur
            cur = next
        }
        return cur
    }

    private fun decodeOnce(value: String): String = try {
        URLDecoder.decode(value.replace("+", "%2B"), "UTF-8")
    } catch (_: Exception) {
        value
    }
}
