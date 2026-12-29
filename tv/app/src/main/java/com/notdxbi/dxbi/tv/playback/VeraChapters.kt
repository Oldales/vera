package com.notdxbi.dxbi.tv.playback

import com.notdxbi.dxbi.tv.Segment
import java.util.Locale

/** A chapter read from the playing video's own container (MKV Chapters). [endMs] < 0 means open-ended. */
data class VeraChapter(
    val startMs: Long,
    val endMs: Long,
    val title: String,
)

/**
 * Pure rules for MKV chapters (`vera/proofs/ChaptersSpec.lean`):
 * title cleaning, strict skip-type classification, edition/atom cleanup, UI suppression, and seek-bar cuts.
 */
object VeraChapters {
    const val MAX_CHAPTERS = 200
    const val MAX_TITLE_CHARS = 80

    private val INTRO_NAMES = setOf(
        "intro", "opening", "op", "op1", "op 1", "op2", "op 2", "opening theme", "opening credits",
    )
    private val RECAP_NAMES = setOf(
        "recap", "previously on",
    )
    private val CREDITS_NAMES = setOf(
        "credits", "end credits", "ending", "ed", "ed1", "ed 1", "ed2", "ed 2", "ending theme", "outro",
    )

    internal data class RawChapter(
        val startMs: Long,
        val endMs: Long,
        val hidden: Boolean = false,
        val enabled: Boolean = true,
        val title: String = "",
    )

    internal data class RawEdition(
        val isDefault: Boolean = false,
        val isHidden: Boolean = false,
        val isOrdered: Boolean = false,
        val atoms: List<RawChapter> = emptyList(),
    )

    /** Plain single-line chapter name: control chars stripped, whitespace collapsed, bounded to [MAX_TITLE_CHARS]. */
    fun cleanTitle(raw: String): String {
        if (raw.isEmpty()) return ""
        val sb = StringBuilder(minOf(raw.length, MAX_TITLE_CHARS + 16))
        var pendingSpace = false
        for (ch in raw) {
            val isCtrl = ch.code in 0..0x1F || ch.code == 0x7F
            if (ch.isWhitespace() || isCtrl) {
                if (sb.isNotEmpty()) pendingSpace = true
            } else {
                if (pendingSpace) {
                    sb.append(' ')
                    pendingSpace = false
                }
                sb.append(ch)
                if (sb.length >= MAX_TITLE_CHARS + 2) break
            }
        }
        val text = sb.toString()
        if (text.length <= MAX_TITLE_CHARS) return text
        var cut = MAX_TITLE_CHARS - 1
        if (cut > 0 && Character.isHighSurrogate(text[cut - 1])) cut--
        return text.substring(0, cut).trimEnd() + "…"
    }

    /** Strictly maps explicit chapter names to `"intro"`, `"recap"`, or `"credits"`; everything else is null. */
    fun classify(title: String): String? {
        val norm = cleanTitle(title).lowercase(Locale.ROOT)
        return when (norm) {
            in INTRO_NAMES -> "intro"
            in RECAP_NAMES -> "recap"
            in CREDITS_NAMES -> "credits"
            else -> null
        }
    }

    /** Picks the best display name from `(langTag, rawString)` pairs: preferred language, then English, then first. */
    internal fun pickDisplay(displays: List<Pair<String, String>>, preferredLang: String): String {
        val cleaned = displays.mapNotNull { (lang, raw) ->
            cleanTitle(raw).takeIf { it.isNotEmpty() }?.let { lang to it }
        }
        if (cleaned.isEmpty()) return ""
        val want = VeraSubtitleStart.spoken(preferredLang)
        if (want.isNotEmpty()) {
            cleaned.firstOrNull { VeraSubtitleStart.spoken(it.first) == want }?.let { return it.second }
        }
        cleaned.firstOrNull { VeraSubtitleStart.spoken(it.first) == "eng" }?.let { return it.second }
        return cleaned.first().second
    }

    /** Drops hidden, disabled, negative-start, and inverted-end atoms; sorts ascending; deduplicates starts; caps at 200. */
    internal fun normalizeRaw(raws: List<RawChapter>): List<VeraChapter> {
        val kept = raws.filter { c ->
            !c.hidden && c.enabled && c.startMs >= 0L && (c.endMs < 0L || c.endMs > c.startMs)
        }.sortedBy { it.startMs }
        val out = ArrayList<VeraChapter>(minOf(kept.size, MAX_CHAPTERS))
        var lastStart = Long.MIN_VALUE
        for (c in kept) {
            if (c.startMs == lastStart) continue
            lastStart = c.startMs
            out += VeraChapter(c.startMs, c.endMs, cleanTitle(c.title))
            if (out.size >= MAX_CHAPTERS) break
        }
        return out
    }

    /** Picks the default visible edition (else first visible edition), then cleans its chapters. */
    internal fun pickEdition(editions: List<RawEdition>): List<VeraChapter> {
        val chosen = editions.firstOrNull { it.isDefault && !it.isHidden }
            ?: editions.firstOrNull { !it.isHidden }
            ?: return emptyList()
        return normalizeRaw(chosen.atoms)
    }

    /** Whether a single chapter covers the whole file (within 1 s of start and 2 s of end, or open-ended). */
    fun coversWhole(chapter: VeraChapter, durationMs: Long): Boolean =
        chapter.startMs <= 1_000L && (chapter.endMs < 0L || (durationMs > 0L && chapter.endMs + 2_000L >= durationMs))

    /** Chapters shown in the seek bar and Chapters menu. Empty or a single whole-file chapter hides all UI. */
    fun forUi(chapters: List<VeraChapter>, durationMs: Long): List<VeraChapter> = when {
        chapters.isEmpty() -> emptyList()
        chapters.size == 1 && coversWhole(chapters[0], durationMs) -> emptyList()
        else -> chapters
    }

    /** Converts explicitly named chapters into skip segments (first per type), checked against [durationMs]. */
    fun toSegments(chapters: List<VeraChapter>, durationMs: Long): List<Segment> {
        if (durationMs <= 0L || chapters.isEmpty()) return emptyList()
        val seen = HashSet<String>()
        val out = ArrayList<Segment>()
        for (i in chapters.indices) {
            val ch = chapters[i]
            val type = classify(ch.title) ?: continue
            if (type in seen) continue
            val endMs = if (ch.endMs > ch.startMs) ch.endMs
            else chapters.getOrNull(i + 1)?.startMs?.takeIf { it > ch.startMs } ?: -1L
            val seg = Segment(type, ch.startMs / 1000.0, if (endMs < 0L) -1.0 else endMs / 1000.0)
            if (com.notdxbi.dxbi.tv.veraValidSegment(seg, durationMs)) {
                seen += type
                out += seg
            }
        }
        return out
    }

    /** Index of the chapter active at [positionMs], or -1 if before the first chapter / past explicit end. */
    fun indexAt(chapters: List<VeraChapter>, positionMs: Long): Int {
        if (chapters.isEmpty() || positionMs < 0L) return -1
        var hit = -1
        for (i in chapters.indices) {
            val ch = chapters[i]
            if (positionMs < ch.startMs) break
            hit = i
        }
        if (hit < 0) return -1
        val ch = chapters[hit]
        if (ch.endMs in 0..positionMs) return -1
        return hit
    }

    fun chapterAt(chapters: List<VeraChapter>, positionMs: Long): VeraChapter? =
        indexAt(chapters, positionMs).takeIf { it >= 0 }?.let { chapters[it] }

    fun displayTitle(chapter: VeraChapter, index: Int): String =
        chapter.title.ifEmpty { "Chapter ${index + 1}" }

    /** Interior chapter start positions as `0f..1f` fractions for the seek bar. */
    fun cutFractions(chapters: List<VeraChapter>, durationMs: Long): FloatArray {
        if (durationMs <= 0L || chapters.size < 2) return FloatArray(0)
        val ui = forUi(chapters, durationMs)
        if (ui.size < 2) return FloatArray(0)
        val pts = ArrayList<Float>(ui.size)
        for (i in 1 until ui.size) {
            val ms = ui[i].startMs
            if (ms > 0L && ms < durationMs) pts += (ms.toFloat() / durationMs).coerceIn(0f, 1f)
        }
        return pts.toFloatArray()
    }
}
