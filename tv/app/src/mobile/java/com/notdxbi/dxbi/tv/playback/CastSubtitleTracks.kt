package com.notdxbi.dxbi.tv.playback

import com.google.android.gms.cast.TextTrackStyle
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.roundToInt

/** One external subtitle track candidate registered for a Cast playback. */
data class CastSubtitleEntry(
    val url: String,
    override val lang: String?,
    override val label: String?,
    override val source: Int = VeraSubtitles.FROM_ADDON,
    override val forced: Boolean = false,
) : VeraSubtitleInfo {
    companion object {
        fun isHttpUrl(url: String): Boolean {
            val trimmed = url.trim()
            return trimmed.startsWith("http://", ignoreCase = true) ||
                trimmed.startsWith("https://", ignoreCase = true)
        }

        fun fromStream(stream: JSONObject): List<CastSubtitleEntry> =
            fromJsonArray(stream.optJSONArray("subtitles"))

        fun fromJsonArray(list: JSONArray?): List<CastSubtitleEntry> {
            if (list == null) return emptyList()
            val out = ArrayList<CastSubtitleEntry>(list.length())
            for (i in 0 until list.length()) {
                val o = list.optJSONObject(i) ?: continue
                val url = o.optString("url").trim()
                if (!isHttpUrl(url)) continue
                out += CastSubtitleEntry(
                    url = url,
                    lang = o.optString("lang").trim().ifEmpty { null },
                    label = o.optString("label").trim().ifEmpty { null },
                    source = VeraSubtitles.lateSource(o.optString("source", "addon")),
                    forced = o.optBoolean("forced", false),
                )
            }
            return out
        }
    }
}

/**
 * Per-playback stable subtitle ID registry and track selector for Chromecast.
 *
 * - Assigns one monotonically increasing stable ID (`1L`, `2L`, ...) per unique `http(s)` URL across
 *   initial subtitles, reloads, and late addon subtitles.
 * - Selects the active track first, then the viewer's preferred languages via [VeraSubtitles] ranking,
 *   capped at [MAX_TRACKS] (6) and well under Google Cast's 65,536-byte `LOAD` message limit.
 * - With subtitles off and a direct video link (`directLink == true`), attaches zero tracks so the TV
 *   does not demand CORS headers from the video's host (#54).
 */
class CastSubtitleRegistry(
    preferredLanguages: List<String> = emptyList(),
) {
    private val lock = Any()
    private val preferred: List<String> = VeraSubtitles.preferredLanguages(*preferredLanguages.toTypedArray())
    private val urlToId = LinkedHashMap<String, Long>()
    private val idToEntry = LinkedHashMap<Long, Indexed>()
    private var nextId = 1L

    private data class Indexed(
        val id: Long,
        val entry: CastSubtitleEntry,
    ) : VeraSubtitleInfo by entry

    fun register(entry: CastSubtitleEntry): Long? {
        val cleanUrl = entry.url.trim()
        if (!CastSubtitleEntry.isHttpUrl(cleanUrl)) return null
        val normalized = if (cleanUrl == entry.url) entry else entry.copy(url = cleanUrl)
        synchronized(lock) {
            urlToId[cleanUrl]?.let { existingId ->
                // Fill missing lang/label if a richer registration arrives for an already-assigned URL.
                val prev = idToEntry[existingId]
                if (prev != null && (prev.entry.lang.isNullOrEmpty() && !normalized.lang.isNullOrEmpty() ||
                        prev.entry.label.isNullOrEmpty() && !normalized.label.isNullOrEmpty())
                ) {
                    idToEntry[existingId] = prev.copy(
                        entry = prev.entry.copy(
                            lang = prev.entry.lang ?: normalized.lang,
                            label = prev.entry.label ?: normalized.label,
                        ),
                    )
                }
                return existingId
            }
            val id = nextId++
            urlToId[cleanUrl] = id
            idToEntry[id] = Indexed(id, normalized)
            return id
        }
    }

    fun registerAll(entries: Iterable<CastSubtitleEntry>) {
        for (entry in entries) register(entry)
    }

    fun idOf(url: String?): Long? {
        val clean = url?.trim()?.ifEmpty { null } ?: return null
        synchronized(lock) { return urlToId[clean] }
    }

    fun entryFor(id: Long): CastSubtitleEntry? = synchronized(lock) { idToEntry[id]?.entry }

    /**
     * Picks up to [maxTracks] tracks to attach to a Cast `LOAD` message, building each track's URL via [urlFor].
     */
    fun select(
        activeUrl: String?,
        directLink: Boolean = true,
        maxTracks: Int = MAX_TRACKS,
        maxPayloadBytes: Int = MAX_TRACKS_PAYLOAD_BYTES,
        urlFor: (id: Long) -> String,
    ): List<CastTrack> {
        val cleanActive = activeUrl?.trim()?.ifEmpty { null }
        if (cleanActive == null && directLink) return emptyList()

        val activeId: Long? = cleanActive?.let { url ->
            idOf(url) ?: register(CastSubtitleEntry(url = url, lang = null, label = null))
        }
        if (cleanActive != null && activeId == null) return emptyList()

        val cap = maxTracks.coerceIn(1, MAX_TRACKS)
        val snapshot: List<Indexed> = synchronized(lock) { ArrayList(idToEntry.values) }
        if (snapshot.isEmpty()) return emptyList()

        val chosen = ArrayList<Indexed>(cap)
        val chosenIds = HashSet<Long>(cap * 2)

        if (activeId != null) {
            snapshot.firstOrNull { it.id == activeId }?.let {
                chosen += it
                chosenIds += it.id
            }
        }

        val remaining = snapshot.filter { it.id !in chosenIds }
        if (chosen.size < cap && remaining.isNotEmpty()) {
            val want = cap - chosen.size
            if (preferred.isNotEmpty()) {
                val preferredMatches = remaining.filter { c ->
                    preferred.any { VeraSubtitles.inLanguage(c, it) }
                }
                // Best track per preferred language first (full before signs, stream before addon).
                for (t in VeraSubtitles.top(preferredMatches, preferred, max = want)) {
                    if (chosen.size < cap && chosenIds.add(t.id)) chosen += t
                }
                // Then backup tracks in preferred languages.
                if (chosen.size < cap) {
                    val backups = preferredMatches.sortedWith(
                        compareBy<Indexed>(
                            { langRank(it, preferred) },
                            { if (VeraSubtitles.isSigns(it)) 1 else 0 },
                            { it.source },
                            { it.id },
                        ),
                    )
                    for (t in backups) {
                        if (chosen.size < cap && chosenIds.add(t.id)) chosen += t
                    }
                }
                // Only when nothing is active and no preferred language matched, fall back to best available.
                if (chosen.isEmpty()) {
                    for (t in VeraSubtitles.top(remaining, preferred, max = cap)) {
                        if (chosen.size < cap && chosenIds.add(t.id)) chosen += t
                    }
                }
            } else {
                for (t in VeraSubtitles.top(remaining, emptyList(), max = want)) {
                    if (chosen.size < cap && chosenIds.add(t.id)) chosen += t
                }
                if (chosen.size < cap) {
                    val extras = remaining.sortedWith(
                        compareBy<Indexed>(
                            { if (VeraSubtitles.isSigns(it)) 1 else 0 },
                            { it.source },
                            { it.id },
                        ),
                    )
                    for (t in extras) {
                        if (chosen.size < cap && chosenIds.add(t.id)) chosen += t
                    }
                }
            }
        }

        val out = ArrayList<CastTrack>(chosen.size)
        var bytesUsed = 0
        for (item in chosen) {
            val track = toCastTrack(item, urlFor(item.id), isActive = item.id == activeId)
            val est = estimateTrackJsonBytes(track)
            if (out.isNotEmpty() && bytesUsed + est > maxPayloadBytes) break
            bytesUsed += est
            out += track
        }
        return out
    }

    private fun toCastTrack(item: Indexed, servedUrl: String, isActive: Boolean): CastTrack {
        val cleanLang = item.entry.lang?.trim()?.take(MAX_LANG_CHARS)?.ifEmpty { null }
        val rawName = item.entry.label?.trim()?.ifEmpty { null } ?: cleanLang ?: "Subtitles ${item.id}"
        val cleanName = if (rawName.length > MAX_NAME_CHARS) rawName.substring(0, MAX_NAME_CHARS) else rawName
        return CastTrack(
            id = item.id,
            url = servedUrl,
            name = cleanName,
            language = cleanLang,
            active = isActive,
            from = item.entry.url,
        )
    }

    companion object {
        const val MAX_TRACKS: Int = 6
        /** Hard byte cap for serialized track entries so the full Cast `LOAD` message stays well under 65,536 bytes. */
        const val MAX_TRACKS_PAYLOAD_BYTES: Int = 16_384
        const val MAX_NAME_CHARS: Int = 120
        const val MAX_LANG_CHARS: Int = 32

        private fun langRank(c: VeraSubtitleInfo, langs: List<String>): Int =
            langs.indexOfFirst { VeraSubtitles.inLanguage(c, it) }.let { if (it < 0) langs.size else it }

        internal fun estimateTrackJsonBytes(track: CastTrack): Int =
            160 +
                track.url.toByteArray(Charsets.UTF_8).size +
                track.name.toByteArray(Charsets.UTF_8).size +
                (track.language?.toByteArray(Charsets.UTF_8)?.size ?: 0)
    }
}

/**
 * Pure rule for silent subtitle-load failures on Chromecast:
 * if a subtitle is active, the video has played for [timeoutMs] (default 5 s), and the TV has not
 * requested any subtitle since the current load started, invokes [onSilentFailure] exactly once.
 */
class CastSubtitleWatchdog(
    private val timeoutMs: Long = DEFAULT_TIMEOUT_MS,
    private val onSilentFailure: () -> Unit,
) {
    private var activeSubtitle = false
    private var requested = false
    private var playingSinceMs: Long? = null
    private var accumulatedPlayingMs = 0L
    private var fired = false

    fun onLoad(hasActiveSubtitle: Boolean, playing: Boolean = false, nowMs: Long = 0L) {
        activeSubtitle = hasActiveSubtitle
        requested = false
        accumulatedPlayingMs = 0L
        playingSinceMs = if (playing) nowMs else null
        fired = false
    }

    fun onSubtitleRequested() {
        requested = true
    }

    fun onActiveSubtitleChanged(hasActiveSubtitle: Boolean, nowMs: Long) {
        if (activeSubtitle == hasActiveSubtitle) return
        activeSubtitle = hasActiveSubtitle
        accumulatedPlayingMs = 0L
        if (playingSinceMs != null) playingSinceMs = nowMs
        if (hasActiveSubtitle) check(nowMs)
    }

    fun onPlaybackState(playing: Boolean, nowMs: Long): Boolean {
        val since = playingSinceMs
        if (playing) {
            if (since == null) playingSinceMs = nowMs
        } else if (since != null) {
            accumulatedPlayingMs += (nowMs - since).coerceAtLeast(0L)
            playingSinceMs = null
        }
        return check(nowMs)
    }

    fun tick(nowMs: Long): Boolean = check(nowMs)

    fun remainingMs(nowMs: Long): Long? {
        if (!activeSubtitle || requested || fired) return null
        return (timeoutMs - playedMs(nowMs)).coerceAtLeast(0L)
    }

    fun reset() {
        activeSubtitle = false
        requested = false
        playingSinceMs = null
        accumulatedPlayingMs = 0L
        fired = false
    }

    private fun playedMs(nowMs: Long): Long =
        accumulatedPlayingMs + (playingSinceMs?.let { (nowMs - it).coerceAtLeast(0L) } ?: 0L)

    private fun check(nowMs: Long): Boolean {
        if (!activeSubtitle || requested || fired || playingSinceMs == null) return false
        if (playedMs(nowMs) < timeoutMs) return false
        fired = true
        onSilentFailure()
        return true
    }

    companion object {
        const val DEFAULT_TIMEOUT_MS: Long = 5_000L
    }
}

/**
 * Pure subtitle styling mapping from the viewer's Stremio `subtitleStyle` JSON + per-title `sizeFactor`
 * to Chromecast [TextTrackStyle] values and WebVTT [linePercent] (`line:<linePercent>%,end`).
 *
 * Matches `PlayerActivity.styleSubtitles` (`#RRGGBB` / `#RRGGBBAA` -> ARGB, opacity applied to text
 * alpha, outline edge iff alpha > 0, `offset` 0..40% default 5% -> `CastVtt.bottomLinePercent`).
 */
data class CastSubtitleStyle(
    val fontScale: Float,
    val foregroundColor: Int,
    val backgroundColor: Int,
    val edgeType: Int,
    val edgeColor: Int,
    val windowType: Int,
    val windowColor: Int,
    val fontGenericFamily: Int,
    val fontStyle: Int,
    val linePercent: Int,
) {
    fun toTextTrackStyle(): TextTrackStyle = TextTrackStyle().apply {
        fontScale = this@CastSubtitleStyle.fontScale
        foregroundColor = this@CastSubtitleStyle.foregroundColor
        backgroundColor = this@CastSubtitleStyle.backgroundColor
        edgeType = this@CastSubtitleStyle.edgeType
        edgeColor = this@CastSubtitleStyle.edgeColor
        windowType = this@CastSubtitleStyle.windowType
        windowColor = this@CastSubtitleStyle.windowColor
        fontGenericFamily = this@CastSubtitleStyle.fontGenericFamily
        fontStyle = this@CastSubtitleStyle.fontStyle
    }

    companion object {
        private const val WHITE = 0xFFFFFFFF.toInt()
        private const val BLACK = 0xFF000000.toInt()
        private const val TRANSPARENT = 0x00000000

        /**
         * Pure conversion from `stream.optJSONObject("subtitleStyle")` (size, colour, box, outline,
         * opacity, bold, offset/height) and [sizeFactor] (`VeraPlayerPrefs.subtitleSize`, default `1f`).
         */
        fun from(style: JSONObject?, look: CastSubtitleLook): CastSubtitleStyle = from(style, look.size).let {
            it.copy(foregroundColor = look.color ?: it.foregroundColor, backgroundColor = look.background ?: it.backgroundColor)
        }

        fun from(style: JSONObject?, sizeFactor: Float = 1f): CastSubtitleStyle {
            val baseSizePct = finiteDouble(style, "size", 100.0).coerceIn(50.0, 300.0)
            val safeFactor = if (sizeFactor.isFinite() && sizeFactor > 0f) sizeFactor else 1f
            val fontScale = ((baseSizePct / 100.0) * safeFactor).toFloat().coerceIn(0.4f, 3.0f)

            val opacity = (finiteDouble(style, "opacity", 100.0) / 100.0).coerceIn(0.0, 1.0)
            val rawText = parseStremioColor(style?.optString("text"), WHITE)
            val textAlpha = (((rawText ushr 24) and 0xFF) * opacity).toInt().coerceIn(0, 255)
            val foregroundColor = (textAlpha shl 24) or (rawText and 0x00FFFFFF)

            val backgroundColor = parseStremioColor(style?.optString("background"), TRANSPARENT)
            val outline = parseStremioColor(style?.optString("outline"), BLACK)
            val hasOutline = ((outline ushr 24) and 0xFF) > 0
            val edgeType = if (hasOutline) TextTrackStyle.EDGE_TYPE_OUTLINE else TextTrackStyle.EDGE_TYPE_NONE
            val edgeColor = if (hasOutline) outline else TRANSPARENT

            val bold = style?.optBoolean("bold", false) == true
            val fontStyle = if (bold) TextTrackStyle.FONT_STYLE_BOLD else TextTrackStyle.FONT_STYLE_NORMAL

            val offset = finiteDouble(style, "offset", 5.0).roundToInt()
            val linePercent = CastVtt.bottomLinePercent(offset)

            return CastSubtitleStyle(
                fontScale = fontScale,
                foregroundColor = foregroundColor,
                backgroundColor = backgroundColor,
                edgeType = edgeType,
                edgeColor = edgeColor,
                windowType = TextTrackStyle.WINDOW_TYPE_NONE,
                windowColor = TRANSPARENT,
                fontGenericFamily = TextTrackStyle.FONT_FAMILY_SANS_SERIF,
                fontStyle = fontStyle,
                linePercent = linePercent,
            )
        }

        private fun finiteDouble(obj: JSONObject?, key: String, fallback: Double): Double {
            if (obj == null || obj.isNull(key)) return fallback
            val v = obj.optDouble(key, fallback)
            return if (v.isFinite()) v else fallback
        }

        /** Parses `#RRGGBB` or `#RRGGBBAA` (CSS/Stremio order) into ARGB (`0xAARRGGBB`). */
        internal fun parseStremioColor(raw: String?, fallback: Int): Int {
            val hex = raw?.trim()?.removePrefix("#") ?: return fallback
            if (hex.length != 6 && hex.length != 8) return fallback
            if (!hex.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) return fallback
            val v = hex.toLongOrNull(16) ?: return fallback
            return when (hex.length) {
                6 -> (0xFF000000L or v).toInt()
                8 -> (((v and 0xFFL) shl 24) or (v ushr 8)).toInt()
                else -> fallback
            }
        }
    }
}
