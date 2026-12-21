package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.MimeTypes
import org.json.JSONObject
import java.util.Locale
import com.notdxbi.dxbi.tv.SelectedSubtitle
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp

/**
 * Pure-JVM Chromecast media descriptor built from a Vera stream JSON object.
 * Tested directly in plain JUnit tests without Android/Cast SDK stubs.
 */
data class CastSubtitleTrackSpec(
    val id: Long,
    val url: String,
    val language: String?,
    val name: String,
    val contentType: String = "text/vtt",
)

data class CastMediaSpec(
    val url: String,
    val contentType: String?,
    val tracks: List<CastSubtitleTrackSpec>,
    val activeTrackIds: LongArray,
    val refusalReason: String?,
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is CastMediaSpec) return false
        return url == other.url &&
            contentType == other.contentType &&
            tracks == other.tracks &&
            activeTrackIds.contentEquals(other.activeTrackIds) &&
            refusalReason == other.refusalReason
    }

    override fun hashCode(): Int {
        var result = url.hashCode()
        result = 31 * result + (contentType?.hashCode() ?: 0)
        result = 31 * result + tracks.hashCode()
        result = 31 * result + activeTrackIds.contentHashCode()
        result = 31 * result + (refusalReason?.hashCode() ?: 0)
        return result
    }

    companion object {
        const val REFUSE_TORRENT = "Torrents can't be cast. Pick a debrid or direct stream."
        const val REFUSE_CUSTOM_HEADERS =
            "This stream needs custom headers that Chromecast can't send. Play it on your phone or pick another stream."

        fun hasCustomHeaders(stream: JSONObject): Boolean {
            val headers = stream.optJSONObject("headers") ?: return false
            val keys = headers.keys()
            while (keys.hasNext()) {
                val key = keys.next().trim()
                if (key.isNotEmpty() && headers.optString(key).isNotEmpty()) return true
            }
            return false
        }

        fun refusalReason(stream: JSONObject): String? {
            if (stream.optBoolean("torrent") || stream.optString("url").isEmpty()) return REFUSE_TORRENT
            if (hasCustomHeaders(stream)) return REFUSE_CUSTOM_HEADERS
            return null
        }

        fun needsProbe(stream: JSONObject, spec: CastMediaSpec): Boolean {
            if (spec.refusalReason != null || spec.contentType != null) return false
            if (stream.optBoolean("veraProbed", false)) return false
            val streamMime = stream.optString("mimeType").substringBefore(';').trim().lowercase(Locale.US)
            if (streamMime.startsWith("video/") || streamMime.startsWith("audio/")) return false
            val url = stream.optString("url")
            if (!url.startsWith("http://", ignoreCase = true) && !url.startsWith("https://", ignoreCase = true)) return false
            if (VeraHttp.isLoopbackUrl(url)) return false
            val resolved = stream.optString("resolvedUrl").ifEmpty { null }
            return VeraMediaType.needsProbe(url, resolved)
        }

        fun build(
            stream: JSONObject,
            selectedSubtitle: SelectedSubtitle? = null,
            hasExplicitSubtitleSelection: Boolean = false,
            probedContentType: String? = null,
            probedHead: String = "",
            probedResolvedUrl: String? = null,
            probed: Boolean = false,
        ): CastMediaSpec {
            val url = stream.optString("url")
            val refusal = refusalReason(stream)
            if (refusal != null) {
                return CastMediaSpec(
                    url = url,
                    contentType = null,
                    tracks = emptyList(),
                    activeTrackIds = longArrayOf(),
                    refusalReason = refusal,
                )
            }
            val streamMime = stream.optString("mimeType").ifEmpty { null }
            val resolvedUrl = probedResolvedUrl?.takeIf { it.isNotEmpty() }
                ?: stream.optString("resolvedUrl").ifEmpty { null }
            val effectiveContentType = resolveContentType(
                url = url,
                resolvedUrl = resolvedUrl,
                contentType = probedContentType ?: streamMime,
                head = probedHead,
                probed = probed || stream.optBoolean("veraProbed", false),
            )

            val tracks = ArrayList<CastSubtitleTrackSpec>()
            val seenUrls = HashSet<String>()
            var defaultStartTrackId: Long? = null

            fun maybeAddVtt(subUrl: String, lang: String?, label: String?, isDefaultStart: Boolean): Long? {
                if (!isCastableVttUrl(subUrl)) return null
                if (!seenUrls.add(subUrl)) {
                    return tracks.firstOrNull { it.url == subUrl }?.id
                }
                val id = (tracks.size + 1).toLong()
                val cleanLang = lang?.trim()?.ifEmpty { null }
                val cleanName = label?.trim()?.ifEmpty { null } ?: cleanLang ?: "Subtitles $id"
                tracks += CastSubtitleTrackSpec(
                    id = id,
                    url = subUrl,
                    language = cleanLang,
                    name = cleanName,
                )
                if (isDefaultStart && defaultStartTrackId == null) {
                    defaultStartTrackId = id
                }
                return id
            }

            stream.optJSONArray("subtitles")?.let { list ->
                for (i in 0 until list.length()) {
                    val s = list.optJSONObject(i) ?: continue
                    val subUrl = s.optString("url").trim()
                    if (subUrl.isEmpty()) continue
                    maybeAddVtt(
                        subUrl = subUrl,
                        lang = s.optString("lang"),
                        label = s.optString("label"),
                        isDefaultStart = s.optBoolean("start"),
                    )
                }
            }

            var selectedTrackId: Long? = null
            if (hasExplicitSubtitleSelection && selectedSubtitle != null && selectedSubtitle.url.isNotEmpty()) {
                selectedTrackId = maybeAddVtt(
                    subUrl = selectedSubtitle.url.trim(),
                    lang = selectedSubtitle.lang,
                    label = selectedSubtitle.label,
                    isDefaultStart = false,
                )
            }

            val activeIds = when {
                hasExplicitSubtitleSelection -> selectedTrackId?.let { longArrayOf(it) } ?: longArrayOf()
                defaultStartTrackId != null -> longArrayOf(defaultStartTrackId!!)
                else -> longArrayOf()
            }

            return CastMediaSpec(
                url = url,
                contentType = effectiveContentType,
                tracks = tracks,
                activeTrackIds = activeIds,
                refusalReason = null,
            )
        }

        private fun resolveContentType(
            url: String,
            resolvedUrl: String?,
            contentType: String?,
            head: String,
            probed: Boolean = false,
        ): String? {
            when (VeraMediaType.of(url, contentType = contentType, head = head, resolvedUrl = resolvedUrl)) {
                MimeTypes.APPLICATION_M3U8 -> return "application/x-mpegurl"
                MimeTypes.APPLICATION_MPD -> return "application/dash+xml"
            }
            val baseCt = contentType?.substringBefore(';')?.trim()?.lowercase(Locale.US).orEmpty()
            if (baseCt.startsWith("video/")) return baseCt
            val ext = VeraMediaType.progressiveExtension(resolvedUrl) ?: VeraMediaType.progressiveExtension(url)
            return when (ext) {
                ".mkv" -> "video/x-matroska"
                ".webm" -> "video/webm"
                null -> if (probed) "video/mp4" else null
                else -> "video/mp4"
            }
        }

        private fun isCastableVttUrl(url: String): Boolean {
            if (!url.startsWith("http://", ignoreCase = true) && !url.startsWith("https://", ignoreCase = true)) return false
            if (VeraHttp.isLoopbackUrl(url)) return false
            return VeraSubtitleClean.subtitleMime(url) == MimeTypes.TEXT_VTT
        }
    }
}
