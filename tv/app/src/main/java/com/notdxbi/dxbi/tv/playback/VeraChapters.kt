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
    /** Discs call a film's first scene "Opening" too: a longer one is no intro */
    private const val LONGEST_INTRO_S = 180.0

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

    /** The chapters in an MKV's Chapters part ([part]: all that is in it), or none when it's damaged */
    internal fun read(part: ByteArray, language: String): List<VeraChapter> {
        val editions = ArrayList<RawEdition>()
        val whole = Elements(part).each(0, part.size) { id, from, to ->
            if (id != EDITION_ENTRY || editions.size >= MAX_EDITIONS) return@each true
            edition(part, from, to, language)?.let { editions += it } != null
        }
        return if (whole) pickEdition(editions) else emptyList()
    }

    private fun edition(part: ByteArray, start: Int, end: Int, language: String): RawEdition? {
        val elements = Elements(part)
        var edition = RawEdition()
        val atoms = ArrayList<RawChapter>()
        val whole = elements.each(start, end) { id, from, to ->
            when (id) {
                EDITION_FLAG_DEFAULT -> elements.number(from, to)?.let { edition = edition.copy(isDefault = it != 0L) } != null
                EDITION_FLAG_HIDDEN -> elements.number(from, to)?.let { edition = edition.copy(isHidden = it != 0L) } != null
                EDITION_FLAG_ORDERED -> elements.number(from, to)?.let { edition = edition.copy(isOrdered = it != 0L) } != null
                CHAPTER_ATOM -> atoms.size >= MAX_ATOMS || atom(elements, from, to, language) { atoms += it }
                else -> true
            }
        }
        return if (whole) edition.copy(atoms = atoms) else null
    }

    /** One chapter; those inside it aren't read, nor is one that is in another file */
    private fun atom(elements: Elements, start: Int, end: Int, language: String, found: (RawChapter) -> Unit): Boolean {
        var chapter = RawChapter(-1L, -1L)
        var elsewhere = false
        val names = ArrayList<Pair<String, String>>()
        fun ms(from: Int, to: Int) = elements.number(from, to)?.let { if (it >= 0L) it / 1_000_000L else -1L }
        val whole = elements.each(start, end) { id, from, to ->
            when (id) {
                CHAPTER_TIME_START -> ms(from, to)?.let { chapter = chapter.copy(startMs = it) } != null
                CHAPTER_TIME_END -> ms(from, to)?.let { chapter = chapter.copy(endMs = it) } != null
                CHAPTER_FLAG_HIDDEN -> elements.number(from, to)?.let { chapter = chapter.copy(hidden = it != 0L) } != null
                CHAPTER_FLAG_ENABLED -> elements.number(from, to)?.let { chapter = chapter.copy(enabled = it != 0L) } != null
                CHAPTER_SEGMENT_UID -> { elsewhere = true; true }
                CHAPTER_DISPLAY -> names.size >= MAX_DISPLAYS || name(elements, from, to) { names += it }
                else -> true
            }
        }
        if (whole && !elsewhere && chapter.startMs >= 0L) found(chapter.copy(title = pickDisplay(names, language)))
        return whole
    }

    private fun name(elements: Elements, start: Int, end: Int, found: (Pair<String, String>) -> Unit): Boolean {
        var name = ""
        var language = ""
        var bcp47 = ""
        val whole = elements.each(start, end) { id, from, to ->
            when (id) {
                CHAP_STRING -> name = elements.text(from, to)
                CHAP_LANG -> language = elements.text(from, to)
                CHAP_LANG_BCP47 -> bcp47 = elements.text(from, to)
            }
            true
        }
        if (whole && name.isNotEmpty()) found(bcp47.ifEmpty { language.ifEmpty { "eng" } } to name)
        return whole
    }

    /** Matroska's elements in [bytes]: an id, a length, then that many bytes */
    private class Elements(private val bytes: ByteArray) {
        /** Tells [found] of each from [start] to [end]. False when it says so, or when one is broken or longer than there is room for */
        inline fun each(start: Int, end: Int, found: (id: Int, from: Int, to: Int) -> Boolean): Boolean {
            var at = start
            while (at < end) {
                val idLength = lengthAt(at)
                if (idLength > 4 || at + idLength >= end) return false
                val id = plain(at, at + idLength).toInt()
                at += idLength
                val sizeLength = lengthAt(at)
                if (sizeLength > 8 || at + sizeLength > end) return false
                val size = plain(at, at + sizeLength) and ((1L shl (7 * sizeLength)) - 1)
                at += sizeLength
                if (size > end - at) return false
                if (!found(id, at, at + size.toInt())) return false
                at += size.toInt()
            }
            return true
        }

        /** How many bytes the number here takes: the first one's leading zeros say so (9: none does) */
        fun lengthAt(at: Int): Int = Integer.numberOfLeadingZeros(bytes[at].toInt() and 0xFF) - 23

        fun plain(from: Int, to: Int): Long {
            var number = 0L
            for (i in from until to) number = (number shl 8) or (bytes[i].toLong() and 0xFF)
            return number
        }

        fun number(from: Int, to: Int): Long? = if (to - from > 8) null else plain(from, to)

        fun text(from: Int, to: Int): String = String(bytes, from, minOf(to - from, MAX_RAW_BYTES), Charsets.UTF_8).substringBefore(NUL)
    }

    private const val EDITION_ENTRY = 0x45B9
    private const val EDITION_FLAG_HIDDEN = 0x45BD
    private const val EDITION_FLAG_DEFAULT = 0x45DB
    private const val EDITION_FLAG_ORDERED = 0x45DD
    private const val CHAPTER_ATOM = 0xB6
    private const val CHAPTER_TIME_START = 0x91
    private const val CHAPTER_TIME_END = 0x92
    private const val CHAPTER_FLAG_HIDDEN = 0x98
    private const val CHAPTER_FLAG_ENABLED = 0x4598
    private const val CHAPTER_SEGMENT_UID = 0x6E67
    private const val CHAPTER_DISPLAY = 0x80
    private const val CHAP_STRING = 0x85
    private const val CHAP_LANG = 0x437C
    private const val CHAP_LANG_BCP47 = 0x437D
    private const val MAX_EDITIONS = 32
    private const val MAX_ATOMS = 500
    private const val MAX_DISPLAYS = 32
    private const val MAX_RAW_BYTES = 1024
    private const val NUL = '\u0000'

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
            if (com.notdxbi.dxbi.tv.veraValidSegment(seg, durationMs) && (type == "credits" || seg.end - seg.start <= LONGEST_INTRO_S)) {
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
