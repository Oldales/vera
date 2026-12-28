package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.MimeTypes
import org.json.JSONObject
import java.util.Locale
import com.notdxbi.dxbi.tv.SelectedSubtitle
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.phone.VeraPlayAnswer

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
            if (!VeraMediaGuard(stream).permits(stream)) return VeraPlayAnswer.DENIED_MESSAGE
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

        /** A subtitle of the stream the Chromecast can show, ranked as the player's menus rank it */
        private class Castable(json: JSONObject) : VeraSubtitleInfo {
            val url: String = json.optString("url").trim()
            val starts = json.optBoolean("start")
            override val lang: String = json.optString("lang")
            override val label: String = json.optString("label")
            override val source = VeraSubtitles.lateSource(json.optString("source", "addon"))
            override val forced = false
        }

        /**
         * The subtitle a cast starts with. What the viewer last chose for this title ([saved]) decides, as in the
         * phone's player (PlayerTrackController.restoreTracks); else the page's "start" one, which one that came later can't
         * be, so then one in the languages they start in ([startLanguages]).
         */
        private fun startSubtitle(stream: JSONObject, subtitles: List<Castable>, saved: SavedSubtitles?): Castable? {
            if (saved?.off == true) return null
            val menuLanguage = stream.optString("subtitleMenuLanguage")
            val foreignAudio = foreignAudio(stream)
            if (saved == null) {
                // (in each language a full one first, signs-only when there's nothing else)
                val fullFirst = subtitles.sortedBy { VeraSubtitles.isSigns(it) }
                return subtitles.firstOrNull { it.starts } ?: startLanguages(stream).firstNotNullOfOrNull { wanted ->
                    fullFirst.firstOrNull { VeraSubtitles.sameLanguage(it.lang, wanted) }
                }
            }
            // The kind they picked (full or signs-only) first, then one from where they picked it
            val ranked = subtitles.sortedWith(compareBy(
                { VeraSubtitles.isSigns(it) != saved.signs },
                { saved.source != null && it.source != saved.source },
                { it.source },
            ))
            fun inLanguage(language: String) = ranked.firstOrNull { VeraSubtitles.inLanguage(it, language) }
            val target = saved.lang.ifEmpty { if (foreignAudio) menuLanguage else stream.optString("subtitleLanguage") }
            if (target.isNotEmpty()) return inLanguage(target)
            // On, but in no known language: the player turns one on only where subtitles would start off
            if (!startsWithoutLanguage(stream)) return null
            return ranked.firstOrNull { it.lang.isEmpty() && (saved.source == null || it.source == saved.source) }
                ?: inLanguage(menuLanguage)
                ?: VeraSubtitles.best(
                    subtitles, menuLanguage, stream.optString("subtitleLanguage2").takeIf { menuLanguage.isEmpty() }, automatic = false,
                ) { false }
        }

        /**
         * "Only for foreign audio" is on, and this is. Nothing here can see the video's audio tracks, so the language the title
         * was made in stands in for the audio.
         */
        private fun foreignAudio(stream: JSONObject) = stream.optBoolean("subtitlesForeign") &&
            VeraSubtitleStart.audio(stream.optString("subtitleMenuLanguage"), null, stream.optString("originalLanguage")) == SpokenAudio.FOREIGN

        /** The languages subtitles start in by the settings, the most wanted first; none: they don't start */
        private fun startLanguages(stream: JSONObject): List<String> {
            val first = stream.optString("subtitleLanguage").ifEmpty { if (foreignAudio(stream)) stream.optString("subtitleMenuLanguage") else "" }
            return if (first.isEmpty()) emptyList() else listOf(first, stream.optString("subtitleLanguage2")).filter { it.isNotEmpty() }
        }

        /** Whether subtitles saved as on, in no known language, start in any */
        private fun startsWithoutLanguage(stream: JSONObject) =
            stream.optBoolean("subtitlesForeign") || stream.optBoolean("subtitlesStartOff")

        /** Whether [startingSubtitle] could be one that has yet to come, by what they [saved] for this title or else by the settings */
        fun wantsSubtitle(stream: JSONObject, saved: String?): Boolean {
            val choice = SavedSubtitles.parse(saved)
            return when {
                choice?.off == true -> false
                choice?.lang?.isNotEmpty() == true || startLanguages(stream).isNotEmpty() -> true
                else -> choice != null && startsWithoutLanguage(stream)
            }
        }

        /**
         * The address of the subtitle a cast starts with when nobody chose one for it, as the addon gave it; null: none.
         * [any]: the phone hands the TV its subtitles, so every kind will do; else only WebVTT with a link the TV can open itself.
         */
        fun startingSubtitle(stream: JSONObject, saved: String?, any: Boolean): String? {
            val subtitles = stream.optJSONArray("subtitles")?.let { list -> (0 until list.length()).mapNotNull(list::optJSONObject) }
                .orEmpty().map(::Castable).filter { if (any) CastSubtitleEntry.isHttpUrl(it.url) else isCastableVttUrl(it.url) }
            return startSubtitle(stream, subtitles, SavedSubtitles.parse(saved))?.url
        }

        /** [savedSubtitles]: what the viewer last chose for this title (VeraPlayerPrefs.subtitles); null: nothing */
        fun build(
            stream: JSONObject,
            selectedSubtitle: SelectedSubtitle? = null,
            hasExplicitSubtitleSelection: Boolean = false,
            savedSubtitles: String? = null,
            probedContentType: String? = null,
            probedHead: String = "",
            probedResolvedUrl: String? = null,
            probed: Boolean = false,
        ): CastMediaSpec {
            val url = stream.optString("url")
            val refusal = refusalReason(stream) ?: if (!VeraMediaGuard(stream).permits(probedResolvedUrl)) VeraPlayAnswer.DENIED_MESSAGE else null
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

            val subtitles = stream.optJSONArray("subtitles")?.let { list -> (0 until list.length()).mapNotNull(list::optJSONObject) }
                .orEmpty().map(::Castable).filter { isCastableVttUrl(it.url) }
            val startUrl = startSubtitle(stream, subtitles, SavedSubtitles.parse(savedSubtitles))?.url
            for (s in subtitles) maybeAddVtt(subUrl = s.url, lang = s.lang, label = s.label, isDefaultStart = s.url == startUrl)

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
                // Any subtitle listed makes the device ask the video's host for CORS headers, and many send none: the
                // video then never starts. So they go along only when one is on (CastLoad tries again without them)
                tracks = if (activeIds.isEmpty()) emptyList() else tracks,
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
