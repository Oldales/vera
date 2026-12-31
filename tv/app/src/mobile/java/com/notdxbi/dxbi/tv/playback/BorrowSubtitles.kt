package com.notdxbi.dxbi.tv.playback

import android.util.Log
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import java.io.IOException
import java.util.Locale
import java.util.zip.DataFormatException
import java.util.zip.Inflater

/** What may be offered, and how much of another copy is ever held (`vera/proofs/BorrowSubtitleSpec.lean`) */
@androidx.annotation.OptIn(UnstableApi::class)
object BorrowSubtitleRules {
    const val SCHEME = "borrow-sub://"
    /** Copies nobody had opened yet, for one video, whether or not they could be read */
    const val MAX_NEW_COPIES = 2
    /** One of those is begun again when the menu closed on it */
    const val MAX_STARTS = 3

    /** Rows that came in moved the others: a tap this soon after was meant for another one */
    const val SETTLE_ROWS_MS = 600L
    fun tapCounts(nowMs: Long, movedMs: Long): Boolean = nowMs - movedMs >= SETTLE_ROWS_MS
    /** When rows last moved: only ones that weren't there before move the others. Most files are of a language the menu has already. */
    fun movedAt(before: List<String>, after: List<String>, wasMs: Long, nowMs: Long): Long = if (before == after) wasMs else nowMs

    // Whole within these, or refused: never a part of a file as if it were all
    const val MOST_BLOCK = 1 shl 20
    const val MOST_RAW = 16 shl 20
    const val MOST_TEXT = 10 shl 20
    const val MOST_LINES = 20_000
    /** Of all tracks together */
    const val MOST_CUES = 200_000
    const val MOST_TRACKS = 64
    const val MOST_HEADER = 256 shl 10
    const val MOST_INDEX = 8 shl 20

    /** One request asks for this much at most, unless a single piece is larger */
    const val ASK_BYTES = 2 shl 20
    /** Read around each line's place: most fit in it */
    const val WINDOW = 512
    /** Adjacent cue ranges within this gap coalesce into one range piece, reducing piece count */
    const val GAP = 120

    const val MOST_FONT = 16L shl 20
    const val MOST_FONTS = 24L shl 20
    /** All of a file's attachments when they are no more than this, else those whose name the subtitles ask for */
    const val ALL_ATTACHMENTS = 4L shl 20
    /** With a font that no attachment is named after: the others too, up to this much */
    const val FONTS_UNNAMED = 8L shl 20
    const val MOST_FONT_ASKS = 80
    const val MOST_ATTACHMENTS = 512
    private const val MOST_FAMILIES = 500

    private val CODECS = mapOf(
        "S_TEXT/UTF8" to MimeTypes.APPLICATION_SUBRIP,
        "S_TEXT/ASS" to MimeTypes.TEXT_SSA,
        "S_TEXT/SSA" to MimeTypes.TEXT_SSA,
        "S_TEXT/WEBVTT" to MimeTypes.TEXT_VTT,
    )

    /** Null for pictures and anything else that isn't text */
    fun mimeOf(codecId: String): String? = CODECS[codecId]

    fun isBorrowedUrl(url: String?): Boolean = url != null && url.startsWith(SCHEME)

    /** [copy]: a number of its own for this video, so nothing of a link gets into it */
    fun urlFor(copy: Int, track: Long): String = "$SCHEME$copy/$track"

    /** Its place within a language (the lowest first): of the same length before an addon's file, else after it */
    fun menuRank(source: Int, sameLength: Boolean): Int = when (source) {
        VeraSubtitles.FROM_OTHER_COPY -> if (sameLength) 3 else 6
        else -> source * 2
    }

    /** Phone menu rank (`LanguageMenuSpec.lean` / `BorrowSubtitleSpec.lean`):
     *  - rows that arrived while a language's versions were open stay last (`LATE_RANK`)
     *  - on a dub in the same language: borrowed copy, then dub/CC/SDH, then regular (`VeraSubtitles.subtitleFar`)
     *  - otherwise: same-length copy before addon (`menuRank`), with plain before SDH within each place */
    const val LATE_RANK = 100
    fun phoneMenuRank(c: VeraSubtitleInfo, sameLength: Boolean, dub: Boolean, cameLate: Boolean): Int = when {
        cameLate -> LATE_RANK
        dub -> VeraSubtitles.subtitleFar(c, dub = true)
        c.borrowed -> 14
        else -> menuRank(c.source, sameLength) * 2 + if (VeraSubtitles.isDubCaption(c)) 1 else 0
    }

    /** One of another length is only right once Auto-sync has found its timing, and only when it's still the same cut */
    fun offersLength(filmMs: Long, copyMs: Long, autoSync: Boolean): Boolean = BorrowRules.sameLength(filmMs, copyMs) ||
        autoSync && filmMs > 0 && copyMs > 0 && kotlin.math.abs(filmMs - copyMs) <= filmMs / 10

    /** [without]: lines that don't say how long they show */
    fun enough(lines: Int, without: Int): Boolean = without < lines && 10L * without <= lines

    // ---- Fonts

    /** A family's name as it's compared: "@Noto Sans" and "NotoSans" are one */
    fun familyKey(name: String): String = name.lowercase(Locale.ROOT).filter { it.isLetterOrDigit() }

    private fun fileKey(name: String): String = familyKey(name.replace(FONT_FILE, ""))

    /** The families the styles and the lines of [ass] name */
    fun families(ass: String): Set<String> {
        val out = LinkedHashSet<String>()
        var styles = false
        var column = -1
        for (raw in ass.lineSequence()) {
            val line = raw.trim()
            if (line.startsWith('[')) {
                styles = line.startsWith("[V4", ignoreCase = true)
                column = -1
            } else if (styles && line.startsWith("Format:", ignoreCase = true)) {
                column = line.substringAfter(':').split(',').indexOfFirst { it.trim().equals("Fontname", ignoreCase = true) }
            } else if (styles && column >= 0 && line.startsWith("Style:", ignoreCase = true)) {
                line.substringAfter(':').split(',').getOrNull(column)?.let { if (out.size < MOST_FAMILIES) out += familyKey(it) }
            }
        }
        for (m in FN_TAG.findAll(ass)) if (out.size < MOST_FAMILIES) out += familyKey(m.groupValues[1])
        out -= ""
        return out
    }

    private fun named(file: String, family: String) =
        file == family || family.length >= 3 && file.contains(family) || file.length >= 4 && family.contains(file)

    /** Those to get for [ass], in the file's order. By name, as what a font calls itself is inside it. */
    fun pickFonts(all: List<BorrowAttachment>, ass: String, most: Long = minOf(MOST_FONTS, Runtime.getRuntime().maxMemory() / 8)): List<BorrowAttachment> {
        val fonts = all.filter { it.size in 1..minOf(MOST_FONT, most) }
        val wanted = families(ass)
        val by = fonts.associateWith { f -> fileKey(f.name).let { key -> wanted.filter { named(key, it) } } }
        val found = by.values.flatten().toSet()
        val picked = LinkedHashSet<BorrowAttachment>()
        var sum = 0L
        for (f in fonts) if (by.getValue(f).isNotEmpty() && sum + f.size <= most) { picked += f; sum += f.size }
        if (!found.containsAll(wanted)) for (f in fonts.sortedBy { it.size }) {
            if (f !in picked && sum + f.size <= minOf(most, FONTS_UNNAMED)) { picked += f; sum += f.size }
        }
        return fonts.filter { it in picked }
    }

    private val FN_TAG = Regex("""\\fn([^\\}\r\n]+)""")
    private val FONT_FILE = Regex("""\.(ttf|otf|ttc|otc|woff2?)$""", RegexOption.IGNORE_CASE)
}

/** A track's lines as the file's index has them: when, and where in the file. Numbers side by side, as there can be very many. */
class BorrowCues {
    var size = 0
        private set
    private var all = LongArray(4 * 64)

    fun add(timeUs: Long, cluster: Long, place: Long, lengthUs: Long) {
        if (4 * size == all.size) all = all.copyOf(all.size * 2)
        val at = 4 * size++
        all[at] = timeUs
        all[at + 1] = cluster
        all[at + 2] = place
        all[at + 3] = lengthUs
    }

    fun timeUs(i: Int) = all[4 * i]
    fun cluster(i: Int) = all[4 * i + 1]
    /** Counted from where the cluster's own contents begin */
    fun place(i: Int) = all[4 * i + 2]
    /** -1: the index doesn't say */
    fun lengthUs(i: Int) = all[4 * i + 3]
}

/** A text subtitle track of another copy. [packed]: its lines are zlib. [before]: bytes every one of them begins with. */
class BorrowSubtitleTrack(
    val number: Long, val codecId: String, val mime: String, val lang: String, val label: String,
    val header: ByteArray, val packed: Boolean, val before: ByteArray, val cues: BorrowCues,
) {
    val ass get() = codecId == "S_TEXT/ASS" || codecId == "S_TEXT/SSA"
}

data class BorrowAttachment(val name: String, val mime: String, val at: Long, val size: Long)

/** What an MKV's front and index say of its subtitles. [attachmentsAt]: -1 when it has none. */
class BorrowSubtitleIndex(val durationMs: Long, val fileSize: Long, val scale: Long, val tracks: List<BorrowSubtitleTrack>, val attachmentsAt: Long) : BorrowTextIndex

/**
 * An MKV's text subtitles without its video: where each line is comes from the file's index, and only those places are read. A
 * track that isn't in the index has none of its lines there, and isn't offered. Nothing of the file is trusted: what is broken or
 * too large throws [BorrowRefused].
 */
@androidx.annotation.OptIn(UnstableApi::class)
object BorrowSubtitleMkv {
    private const val SEGMENT = 0x18538067L
    private const val SEEK_HEAD = 0x114D9B74L
    private const val INFO = 0x1549A966L
    private const val TRACKS = 0x1654AE6BL
    private const val CUES = 0x1C53BB6BL
    private const val ATTACHMENTS = 0x1941A469L
    private const val CLUSTER = 0x1F43B675L
    private const val UNKNOWN = -1L
    private const val TAG = "VeraBorrowSub"
    /** An index is mostly smaller, and then comes in one request */
    private const val INDEX_FIRST = 256 * 1024

    /** The parts in a stretch of [b], one after another; one inside another is walked by another of these */
    private class Parts(private val b: ByteArray, private var at: Int, private var to: Int) {
        var id = 0L
            private set
        var from = 0
            private set
        var end = 0
            private set

        fun over(parts: Parts): Parts { at = parts.from; to = parts.end; return this }

        fun next(): Boolean {
            if (at >= to) return false
            val ids = width(b, at, to, 4)
            id = number(b, at, ids)
            val sizes = width(b, at + ids, to, 8)
            val size = size(b, at + ids, sizes)
            from = at + ids + sizes
            if (size > to - from) throw BorrowRefused("a part is broken")
            end = if (size == UNKNOWN) to else from + size.toInt()
            at = end
            return true
        }

        fun number(): Long {
            if (end - from > 8) throw BorrowRefused("a number is broken")
            return number(b, from, end - from).also { if (it < 0) throw BorrowRefused("a number is broken") }
        }
        fun bytes(most: Int): ByteArray { if (end - from > most) throw BorrowRefused("a part is too large"); return b.copyOfRange(from, end) }
        fun text(): String {
            var end = minOf(end, from + 1024)
            while (end > from && b[end - 1] == 0.toByte()) end--
            return String(b, from, end - from, Charsets.UTF_8).filterNot(Char::isISOControl).trim()
        }
        fun real(): Double = when (end - from) {
            4 -> java.lang.Float.intBitsToFloat(number(b, from, 4).toInt()).toDouble()
            8 -> java.lang.Double.longBitsToDouble(number(b, from, 8))
            else -> throw BorrowRefused("a number is broken")
        }
    }

    /** How many bytes an id or a size at [at] takes; its first byte says so */
    private fun width(b: ByteArray, at: Int, to: Int, most: Int): Int {
        val n = if (at < to) Integer.numberOfLeadingZeros(b[at].toInt() and 0xFF) - 23 else 99
        if (n > most || at + n > to) throw BorrowRefused("a part is broken")
        return n
    }

    private fun number(b: ByteArray, at: Int, length: Int): Long {
        var v = 0L
        for (i in at until at + length) v = (v shl 8) or (b[i].toLong() and 0xFF)
        return v
    }

    private fun size(b: ByteArray, at: Int, width: Int): Long {
        val mask = (1L shl (7 * width)) - 1
        val v = number(b, at, width) and mask
        return if (v == mask) UNKNOWN else v
    }

    /** What stands at the beginning of [b]: its id, how long its contents are and where they begin */
    private class Head(val id: Long, val size: Long, val length: Int)

    private fun head(b: ByteArray, at: Int = 0): Head {
        val ids = width(b, at, b.size, 4)
        val sizes = width(b, at + ids, b.size, 8)
        return Head(number(b, at, ids), size(b, at + ids, sizes), ids + sizes)
    }

    private fun micros(value: Long, scale: Long): Long {
        if (value < 0 || value > Long.MAX_VALUE / 4 / scale) throw BorrowRefused("a time is broken")
        return value * scale / 1000
    }

    private fun plus(a: Long, b: Long): Long {
        if (a < 0 || b < 0 || a > Long.MAX_VALUE - b) throw BorrowRefused("a place is broken")
        return a + b
    }

    // ---- The index

    /** For a copy that was opened for its sound: subtitles that make no sense don't cost it that */
    internal fun indexOrNull(body: Long, first: Long, fileSize: Long, scale: Long, tracks: ByteArray, cues: ByteArray, durationMs: Long, attachmentsAt: Long): BorrowSubtitleIndex? = try {
        index(body, first, fileSize, scale, tracks, cues, durationMs, attachmentsAt)
    } catch (e: BorrowRefused) {
        Log.i(TAG, "its subtitles can't be read: ${BorrowLog.words(e)}")
        null
    } catch (e: OutOfMemoryError) {
        Log.w(TAG, "its subtitles take too much memory")
        null
    }

    /**
     * What [tracks] and [cues] (their contents) say. [body]: where the segment's contents begin, which places count from. [first]:
     * no cluster is in front of it. Null when there's no text track in the index.
     */
    fun index(body: Long, first: Long, fileSize: Long, scale: Long, tracks: ByteArray, cues: ByteArray, durationMs: Long, attachmentsAt: Long): BorrowSubtitleIndex? {
        if (durationMs <= 0 || scale <= 0 || fileSize <= 0) return null
        val found = LinkedHashMap<Long, BorrowSubtitleTrack>()
        val entry = Parts(tracks, 0, tracks.size)
        while (entry.next()) if (entry.id == 0xAEL) {
            val track = track(tracks, entry) ?: continue
            if (found.size == BorrowSubtitleRules.MOST_TRACKS) throw BorrowRefused("too many subtitle tracks")
            found[track.number] = track
        }
        if (found.isEmpty()) return null

        val lacking = HashSet<Long>()
        var all = 0
        val cue = Parts(cues, 0, cues.size)
        val say = Parts(cues, 0, 0)
        val where = Parts(cues, 0, 0)
        while (cue.next()) if (cue.id == 0xBBL) {
            var time = -1L
            say.over(cue)
            while (say.next()) if (say.id == 0xB3L) time = say.number()
            if (time < 0) continue
            say.over(cue)
            while (say.next()) if (say.id == 0xB7L) {
                var number = -1L
                var cluster = -1L
                var place = -1L
                var length = -1L
                where.over(say)
                while (where.next()) when (where.id) {
                    0xF7L -> number = where.number()
                    0xF1L -> cluster = where.number()
                    0xF0L -> place = where.number()
                    0xB2L -> length = where.number()
                }
                val track = found[number] ?: continue
                // (without its place in the cluster, all of that would have to be read)
                if (cluster < 0 || place < 0) { lacking += number; continue }
                val at = plus(body, cluster)
                if (at < first || at >= fileSize || place >= fileSize) throw BorrowRefused("a line is outside the file")
                if (++all > BorrowSubtitleRules.MOST_CUES) throw BorrowRefused("too many lines")
                if (track.cues.size == BorrowSubtitleRules.MOST_LINES) { lacking += number; continue }
                track.cues.add(micros(time, scale), at, place, if (length < 0) -1 else micros(length, scale))
            }
        }
        val whole = found.values.filter { it.cues.size > 0 && it.number !in lacking }
        return if (whole.isEmpty()) null else BorrowSubtitleIndex(durationMs, fileSize, scale, whole, attachmentsAt)
    }

    /** Null when it isn't text, or packed in a way that can't be undone here */
    private fun track(b: ByteArray, entry: Parts): BorrowSubtitleTrack? {
        val say = Parts(b, 0, 0).over(entry)
        var number = 0L
        var type = 0L
        var codec = ""
        var enabled = true
        // (a file that leaves it out means English, by the format's own rule)
        var lang = "eng"
        var tag = ""
        var name = ""
        var header = ByteArray(0)
        var large = false
        var packed = false
        var before = ByteArray(0)
        while (say.next()) when (say.id) {
            0xD7L -> number = say.number()
            0x83L -> type = say.number()
            0x86L -> codec = say.text()
            0xB9L -> enabled = say.number() != 0L
            0x22B59CL -> lang = say.text()
            0x22B59DL -> tag = say.text()
            0x536EL -> name = say.text()
            0x63A2L -> if (say.end - say.from > BorrowSubtitleRules.MOST_HEADER) large = true else header = say.bytes(BorrowSubtitleRules.MOST_HEADER)
            0x6D80L -> {
                val one = Parts(b, 0, 0).over(say)
                var count = 0
                while (one.next()) if (one.id == 0x6240L) {
                    if (++count > 1) return null
                    val coding = Parts(b, 0, 0).over(one)
                    while (coding.next()) when (coding.id) {
                        0x5032L -> if (coding.number() != 1L) return null
                        0x5033L -> if (coding.number() != 0L) return null
                        0x5034L -> {
                            var way = 0L
                            val pack = Parts(b, 0, 0).over(coding)
                            while (pack.next()) when (pack.id) {
                                0x4254L -> way = pack.number()
                                0x4255L -> before = pack.bytes(4096)
                            }
                            when (way) { 0L -> { packed = true; before = ByteArray(0) }; 3L -> {}; else -> return null }
                        }
                    }
                }
            }
        }
        if (type != 0x11L || number <= 0 || !enabled || large) return null
        val mime = BorrowSubtitleRules.mimeOf(codec) ?: return null
        val spoken = tag.ifEmpty { lang }.takeIf { LANGUAGE.matches(it) } ?: "und"
        return BorrowSubtitleTrack(number, codec, mime, spoken, name.take(120), header, packed, before, BorrowCues())
    }

    /** Reads a copy's front and index, mostly in two requests. Null when it has no text track that can be had. */
    fun open(bytes: BorrowBytes): BorrowSubtitleIndex? {
        val start = bytes.read(0, BorrowFile.HEAD)
        if (start.size < 16 || number(start, 0, 4) != 0x1A45DFA3L) throw BorrowRefused("not an MKV")
        val look = BorrowLook(bytes, start)
        val top = head(start).let { it.length + it.size }.takeIf { it in 5..4096 && it + 12 <= start.size }?.toInt() ?: throw BorrowRefused("no header")
        val body = top + (head(start, top).takeIf { it.id == SEGMENT } ?: throw BorrowRefused("no segment")).length.toLong()

        var info: ByteArray? = null
        var tracks: ByteArray? = null
        var cues: ByteArray? = null
        var cuesAt = -1L
        var attachmentsAt = -1L
        var place = body
        // (what comes after the first two, often many fonts, is only passed while it's here already)
        while (info == null || tracks == null || cues == null && cuesAt < 0 || place + 12 <= start.size) {
            look.step("no index")
            val part = head(look.at(place, 12))
            if (part.id == CLUSTER) break
            if (part.size == UNKNOWN) throw BorrowRefused("a part without a length")
            fun whole(): ByteArray {
                if (part.size > BorrowSubtitleRules.MOST_INDEX) throw BorrowRefused("its index is too large")
                return look.at(plus(place, part.length.toLong()), part.size.toInt()).also { if (it.size.toLong() != part.size) throw BorrowRefused("it ends too soon") }
            }
            when (part.id) {
                INFO -> info = whole()
                TRACKS -> tracks = whole()
                CUES -> cues = whole()
                ATTACHMENTS -> attachmentsAt = place
                SEEK_HEAD -> {
                    val b = whole()
                    val seek = Parts(b, 0, b.size)
                    while (seek.next()) if (seek.id == 0x4DBBL) {
                        var what = 0L
                        var where = -1L
                        val say = Parts(b, 0, 0).over(seek)
                        while (say.next()) when (say.id) {
                            0x53ABL -> what = say.number()
                            0x53ACL -> where = say.number()
                        }
                        if (where >= 0 && what == CUES) cuesAt = plus(body, where)
                        if (where >= 0 && what == ATTACHMENTS) attachmentsAt = plus(body, where)
                    }
                }
            }
            place = plus(place, plus(part.length.toLong(), part.size))
        }
        if (info == null || tracks == null || cues == null && cuesAt < 0) throw BorrowRefused("no index")

        // Whether the host sends several places at once is seen from the same request
        if (cues == null) {
            if (cuesAt < 32 || cuesAt + 12 > bytes.size) throw BorrowRefused("no index")
            val got = bytes.read(listOf(BorrowPiece(0, 16), BorrowPiece(cuesAt, minOf(INDEX_FIRST.toLong(), bytes.size - cuesAt).toInt())))[1]
            val part = head(got).takeIf { it.id == CUES && it.size != UNKNOWN } ?: throw BorrowRefused("no index")
            if (part.size > BorrowSubtitleRules.MOST_INDEX) throw BorrowRefused("its index is too large")
            val end = part.length + part.size.toInt()
            if (cuesAt + end > bytes.size) throw BorrowRefused("it ends too soon")
            cues = got.copyOfRange(part.length, minOf(end, got.size))
            if (end > got.size) cues += bytes.read(cuesAt + got.size, end - got.size)
        } else if (bytes.size > 8192) bytes.read(listOf(BorrowPiece(0, 16), BorrowPiece(4096, 16)))

        var scale = 1_000_000L
        var lasts = 0.0
        val fact = Parts(info, 0, info.size)
        while (fact.next()) when (fact.id) {
            0x2AD7B1L -> scale = fact.number()
            0x4489L -> lasts = fact.real()
        }
        val durationMs = lasts * scale / 1_000_000
        if (scale <= 0 || !(durationMs >= 1 && durationMs < 1e12)) throw BorrowRefused("it doesn't say how long it is")
        return index(body, minOf(place, bytes.size), bytes.size, scale, tracks, cues, durationMs.toLong(), attachmentsAt)
    }

    // ---- The lines

    /** Stretches of the file, read in as few requests as they go in. [places] in the file's order; those that touch or lie within [gap] are joined. */
    private class Spans(bytes: BorrowBytes, places: LongArray, lengths: IntArray, gap: Int = 0, maxWorkers: Int = Int.MAX_VALUE) {
        private val pieces = ArrayList<BorrowPiece>()
        private val got = ArrayList<ByteArray>()

        init {
            var from = 0L
            var to = -1L
            fun cut() {
                while (from < to) {
                    val length = minOf(to - from, BorrowSubtitleRules.MOST_BLOCK.toLong()).toInt()
                    pieces += BorrowPiece(from, length)
                    from += length
                }
            }
            for (i in places.indices) {
                val end = minOf(plus(places[i], lengths[i].toLong()), bytes.size)
                if (to < 0L || places[i] - to > gap) { cut(); from = places[i]; to = end } else to = maxOf(to, end)
            }
            cut()
            read(bytes, pieces, maxWorkers = maxWorkers, take = got::add)
        }

        /** Less than [length] at the end of the file */
        fun at(place: Long, length: Int): ByteArray {
            var i = pieces.binarySearchBy(place) { it.at }.let { if (it < 0) -it - 2 else it }
            val first = pieces.getOrNull(i) ?: throw BorrowRefused("a place wasn't read")
            val from = (place - first.at).toInt()
            if (first.end - place >= length) return got[i].copyOfRange(from, from + length)
            val out = java.io.ByteArrayOutputStream(length)
            var skip = from
            while (out.size() < length && i < pieces.size) {
                if (skip > got[i].size) throw BorrowRefused("a place wasn't read")
                out.write(got[i], skip, minOf(length - out.size(), got[i].size - skip))
                skip = 0
                if (i + 1 < pieces.size && pieces[i + 1].at != pieces[i].end) break
                i++
            }
            return out.toByteArray()
        }
    }

    /** One request for each [bytes].read, running up to `min(bytes.maxParallelReads, maxWorkers)` batches in parallel while preserving order. */
    private fun read(bytes: BorrowBytes, pieces: List<BorrowPiece>, maxWorkers: Int = Int.MAX_VALUE, take: (ByteArray) -> Unit) {
        if (pieces.isEmpty()) return
        val batches = ArrayList<List<BorrowPiece>>()
        var at = 0
        while (at < pieces.size) {
            var to = at
            var sum = 0L
            while (to < pieces.size && to - at < BorrowRules.SIDE_BY_SIDE && (to == at || sum + pieces[to].length <= BorrowSubtitleRules.ASK_BYTES)) sum += pieces[to++].length
            batches += pieces.subList(at, to)
            at = to
        }
        fun fetchBatch(some: List<BorrowPiece>): List<ByteArray> {
            val got = bytes.read(some)
            if (got.size != some.size) throw BorrowRefused("the link sent something else")
            for (i in some.indices) if (got[i].size != some[i].length) throw BorrowRefused("a piece was cut off")
            return got
        }
        val workers = minOf(bytes.maxParallelReads.coerceAtLeast(1), maxWorkers.coerceAtLeast(1), batches.size)
        if (workers <= 1) {
            for (some in batches) fetchBatch(some).forEach(take)
            return
        }
        val results = arrayOfNulls<List<ByteArray>>(batches.size)
        val next = java.util.concurrent.atomic.AtomicInteger(0)
        val failure = java.util.concurrent.atomic.AtomicReference<Throwable?>(null)
        fun work() {
            while (failure.get() == null) {
                val idx = next.getAndIncrement()
                if (idx >= batches.size) break
                try {
                    results[idx] = fetchBatch(batches[idx])
                } catch (t: Throwable) {
                    failure.compareAndSet(null, t)
                    next.set(batches.size)
                    break
                }
            }
        }
        val threads = List(workers - 1) { n ->
            Thread(::work, "vera-sub-read-$n").apply { isDaemon = true; start() }
        }
        work()
        for (t in threads) {
            try { t.join() } catch (_: InterruptedException) { Thread.currentThread().interrupt() }
        }
        val err = failure.get()
        if (err != null) {
            // If parallel connections triggered a non-blocked refusal (e.g. 429/503 concurrency limit),
            // retry remaining uncompleted batches serially before giving up.
            if (err is BorrowRefused && err !is BorrowBlocked) {
                for (i in batches.indices) if (results[i] == null) results[i] = fetchBatch(batches[i])
            } else {
                throw err
            }
        }
        for (batch in results) batch!!.forEach(take)
    }

    /** Non-throwing VINT width check: returns -1 on invalid EBML byte, -2 when truncated by [to]. */
    private fun tryWidth(b: ByteArray, at: Int, to: Int, most: Int): Int {
        if (at < 0 || at >= to) return -2
        val n = Integer.numberOfLeadingZeros(b[at].toInt() and 0xFF) - 23
        if (n !in 1..most) return -1
        return if (at + n <= to) n else -2
    }

    /**
     * Tests whether a valid subtitle block (`SimpleBlock` 0xA3 or `BlockGroup` 0xA0) for [trackNumber]
     * begins at [delta] inside [b] (corresponding to file offset [fileAt]).
     * Every well-formed MKV subtitle block passes at its true cluster header length `H ∈ 5..12`.
     */
    private fun matchesBlockAt(b: ByteArray, delta: Int, fileAt: Long, fileSize: Long, trackNumber: Long): Boolean {
        if (delta < 0 || delta + 2 > b.size) return false
        val id = b[delta].toInt() and 0xFF
        if (id != 0xA0 && id != 0xA3) return false
        val sw = tryWidth(b, delta + 1, b.size, 8)
        if (sw <= 0) return false
        val bodySize = size(b, delta + 1, sw)
        if (bodySize <= 0L || bodySize > BorrowSubtitleRules.MOST_BLOCK) return false
        val headerLen = 1 + sw
        val blockSize = headerLen + bodySize.toInt()
        if (fileAt > fileSize - blockSize) return false
        val bodyFrom = delta + headerLen
        val blockEnd = delta + blockSize
        if (id == 0xA3) {
            val tw = tryWidth(b, bodyFrom, minOf(b.size, blockEnd), 8)
            if (tw <= 0 || bodyFrom + tw + 3 > blockEnd || bodyFrom + tw + 3 > b.size) return false
            if (size(b, bodyFrom, tw) != trackNumber) return false
            return (b[bodyFrom + tw + 2].toInt() and 6) == 0
        }
        val complete = blockEnd <= b.size
        val limit = if (complete) blockEnd else b.size
        var pos = bodyFrom
        var foundBlock = false
        while (pos < limit) {
            val cidW = tryWidth(b, pos, limit, 4)
            if (cidW == -1) return false
            if (cidW == -2) return !complete
            val cid = number(b, pos, cidW)
            val csW = tryWidth(b, pos + cidW, limit, 8)
            if (csW == -1) return false
            if (csW == -2) return !complete
            val cSize = size(b, pos + cidW, csW)
            if (cSize == UNKNOWN) return false
            val cFrom = pos + cidW + csW
            if (cSize > (blockEnd - cFrom).toLong()) return false
            val cEnd = cFrom + cSize.toInt()
            if (cid == 0xA1L) {
                foundBlock = true
                if (cFrom < limit) {
                    val tw = tryWidth(b, cFrom, minOf(limit, cEnd), 8)
                    if (tw == -1) return false
                    if (tw == -2) return !complete
                    if (cFrom + tw + 3 > cEnd) return false
                    if (cFrom + tw + 3 <= limit) {
                        if (size(b, cFrom, tw) != trackNumber) return false
                        if ((b[cFrom + tw + 2].toInt() and 6) != 0) return false
                    }
                }
            } else if (cid == 0x9BL) {
                if (cSize > 8L) return false
                if (cSize == 8L && cFrom < limit && (b[cFrom].toInt() and 0x80) != 0) return false
            }
            if (cEnd > limit) return true
            pos = cEnd
        }
        return if (complete) (pos == blockEnd && foundBlock) else true
    }

    /**
     * One-pass cluster header length inference (`BorrowSubtitleSpec.lean` section 11):
     * scans all 8 candidate lengths `5..12` and accepts ONLY a unique match.
     * Returns null on zero or multiple matches so the caller falls back to fetching the cluster's 12-byte header.
     */
    internal fun inferHeaderLen(buf: ByteArray, baseAt: Long, fileSize: Long, trackNumber: Long): Int? {
        var matched = -1
        for (h in 5..12) {
            if (matchesBlockAt(buf, h - 5, baseAt + (h - 5), fileSize, trackNumber)) {
                if (matched >= 0) return null
                matched = h
            }
        }
        return if (matched >= 0) matched else null
    }

    /** Sort parallel `(at, len)` arrays into ascending file order before [Spans]. */
    private fun sortedSpans(bytes: BorrowBytes, at: LongArray, len: IntArray, gap: Int = 0, maxWorkers: Int = Int.MAX_VALUE): Spans {
        var sorted = true
        for (i in 1 until at.size) if (at[i] < at[i - 1]) { sorted = false; break }
        if (sorted) return Spans(bytes, at, len, gap, maxWorkers)
        val idx = at.indices.sortedBy { at[it] }
        return Spans(bytes, LongArray(idx.size) { at[idx[it]] }, IntArray(idx.size) { len[idx[it]] }, gap, maxWorkers)
    }

    private class Line(val startUs: Long, val endUs: Long, val text: String, val settings: String)

    /** All of [track] as a file of its own: SRT, ASS or WebVTT. Reads in one pass via unique header-length inference, falling back to cluster headers only on ambiguous clusters. */
    fun text(bytes: BorrowBytes, index: BorrowSubtitleIndex, track: BorrowSubtitleTrack, maxWorkers: Int = Int.MAX_VALUE): String {
        val cues = track.cues
        if (cues.size == 0) throw BorrowRefused("no lines")
        val bases = LongArray(cues.size) { i ->
            plus(plus(cues.cluster(i), 5L), cues.place(i)).also {
                if (it + 3 > index.fileSize) throw BorrowRefused("a line is outside the file")
            }
        }
        // (a line the index names twice is one line)
        val order = bases.indices.sortedBy { bases[it] }.let { all ->
            all.filterIndexed { i, cue ->
                i == 0 || cues.cluster(all[i - 1]) != cues.cluster(cue) || cues.place(all[i - 1]) != cues.place(cue)
            }
        }

        val knownHead = HashMap<Long, Int>()
        val seenPlace = HashSet<Long>(order.size)
        val lines = ArrayList<Line>(order.size)
        var uniqueCount = 0
        var without = 0
        var raw = 0L
        var chars = 0L
        for (some in order.chunked(2000)) {
            val knownBefore = IntArray(some.size) { knownHead[cues.cluster(some[it])] ?: -1 }
            val askAt = LongArray(some.size) { i ->
                val cue = some[i]
                val h = knownBefore[i]
                if (h >= 0) plus(plus(cues.cluster(cue), h.toLong()), cues.place(cue)) else bases[cue]
            }
            val askLen = IntArray(some.size) { i ->
                val extra = if (knownBefore[i] >= 0) 0 else 7
                minOf((BorrowSubtitleRules.WINDOW + extra).toLong(), index.fileSize - askAt[i]).toInt().coerceAtLeast(1)
            }
            val near = sortedSpans(bytes, askAt, askLen, gap = BorrowSubtitleRules.GAP, maxWorkers = maxWorkers)
            val rawBufs = Array(some.size) { i -> near.at(askAt[i], askLen[i]) }

            // Per-cluster unique inference across all cues in this chunk whose cluster header length isn't known yet.
            val inferred = HashMap<Long, Int>()
            val ambiguous = HashSet<Long>()
            for (i in some.indices) {
                if (knownBefore[i] >= 0) continue
                val cluster = cues.cluster(some[i])
                if (cluster in ambiguous) continue
                val h = inferHeaderLen(rawBufs[i], askAt[i], index.fileSize, track.number)
                if (h == null) {
                    ambiguous += cluster
                    inferred.remove(cluster)
                } else {
                    val prev = inferred[cluster]
                    if (prev == null) inferred[cluster] = h
                    else if (prev != h) { ambiguous += cluster; inferred.remove(cluster) }
                }
            }
            for ((cluster, h) in inferred) knownHead[cluster] = h
            if (ambiguous.isNotEmpty()) {
                val fbClusters = ambiguous.sorted().toLongArray()
                val fbSpans = Spans(bytes, fbClusters, IntArray(fbClusters.size) { 12 }, maxWorkers = maxWorkers)
                for (c in fbClusters) {
                    val h = head(fbSpans.at(c, 12))
                    if (h.id != CLUSTER) throw BorrowRefused("a cluster isn't where the index says")
                    knownHead[c] = h.length
                }
            }

            // Resolve exact offsets and slice each cue's WINDOW bytes from the already-fetched buffer.
            val keep = ArrayList<Int>(some.size)
            val exactAt = LongArray(some.size)
            val first = arrayOfNulls<ByteArray>(some.size)
            for (i in some.indices) {
                val cue = some[i]
                val h = knownHead.getValue(cues.cluster(cue))
                val at = plus(plus(cues.cluster(cue), h.toLong()), cues.place(cue))
                if (at + 3 > index.fileSize) throw BorrowRefused("a line is outside the file")
                if (!seenPlace.add(at)) continue
                exactAt[i] = at
                val delta = if (knownBefore[i] >= 0) 0 else h - 5
                val wantLen = minOf(BorrowSubtitleRules.WINDOW.toLong(), index.fileSize - at).toInt()
                first[i] = if (delta == 0 && rawBufs[i].size == wantLen) rawBufs[i] else rawBufs[i].copyOfRange(delta, minOf(delta + wantLen, rawBufs[i].size))
                keep += i
            }
            uniqueCount += keep.size

            val sizes = IntArray(some.size)
            for (i in keep) {
                val buf = first[i]!!
                val head = head(buf)
                if (head.id != 0xA0L && head.id != 0xA3L) throw BorrowRefused("a line isn't where the index says")
                if (head.size == UNKNOWN || head.size > BorrowSubtitleRules.MOST_BLOCK) throw BorrowRefused("a line is too large")
                val size = head.length + head.size.toInt()
                if (exactAt[i] + size > index.fileSize) throw BorrowRefused("a line is outside the file")
                raw += size
                if (raw > BorrowSubtitleRules.MOST_RAW) throw BorrowRefused("too much text")
                sizes[i] = size
            }
            val long = keep.filter { sizes[it] > first[it]!!.size }
            if (long.isNotEmpty()) {
                val restAt = LongArray(long.size) { exactAt[long[it]] + first[long[it]]!!.size }
                val restLen = IntArray(long.size) { sizes[long[it]] - first[long[it]]!!.size }
                val rest = sortedSpans(bytes, restAt, restLen, maxWorkers = maxWorkers)
                for (i in long) first[i] = first[i]!! + rest.at(exactAt[i] + first[i]!!.size, sizes[i] - first[i]!!.size)
            }
            for (i in keep) {
                val line = line(first[i]!!, sizes[i], track, cues.timeUs(some[i]), cues.lengthUs(some[i]), index.scale, (BorrowSubtitleRules.MOST_TEXT - chars).toInt())
                if (line == null) { without++; continue }
                chars += line.text.length + 1
                if (chars > BorrowSubtitleRules.MOST_TEXT) throw BorrowRefused("too much text")
                lines += line
            }
        }
        if (!BorrowSubtitleRules.enough(uniqueCount, without)) throw BorrowRefused("most lines don't say how long they show")
        lines.sortBy { it.startUs }
        val text = StringBuilder()
        val some = when {
            track.ass -> ass(track.header, lines, text)
            track.codecId == "S_TEXT/WEBVTT" -> vtt(track.header, lines, text)
            else -> srt(lines, text)
        }
        if (some == 0) throw BorrowRefused("no lines")
        if (text.length > BorrowSubtitleRules.MOST_TEXT) throw BorrowRefused("too much text")
        return text.toString()
    }

    /** Null when neither it nor the index says how long it shows */
    private fun line(b: ByteArray, size: Int, track: BorrowSubtitleTrack, timeUs: Long, indexUs: Long, scale: Long, most: Int): Line? {
        val all = Parts(b, 0, size).also { it.next() }
        var from = all.from
        var to = all.end
        var lengthUs = -1L
        var settings = ""
        if (all.id == 0xA0L) {
            from = -1
            val part = Parts(b, 0, 0).over(all)
            while (part.next()) when (part.id) {
                0xA1L -> { from = part.from; to = part.end }
                0x9BL -> lengthUs = micros(part.number(), scale)
                // (what WebVTT says of a line's place comes next to it)
                0x75A1L -> if (track.codecId == "S_TEXT/WEBVTT") {
                    val more = Parts(b, 0, 0).over(part)
                    while (more.next()) if (more.id == 0xA6L) {
                        val one = Parts(b, 0, 0).over(more)
                        while (one.next()) if (one.id == 0xA5L) settings = String(b, one.from, minOf(one.end - one.from, 1024), Charsets.UTF_8).lineSequence().first().trim()
                    }
                }
            }
            if (from < 0) throw BorrowRefused("a line is broken")
        }
        if (lengthUs <= 0) lengthUs = indexUs
        val width = width(b, from, to, 8)
        if (size(b, from, width) != track.number) throw BorrowRefused("a line of another track")
        val text = from + width + 3
        if (text > to) throw BorrowRefused("a line is broken")
        if (b[text - 1].toInt() and 6 != 0) throw BorrowRefused("several lines in one")
        if (lengthUs <= 0) return null
        val said = if (track.packed) inflate(b, text, to - text, minOf(BorrowSubtitleRules.MOST_BLOCK, most)) else track.before + b.copyOfRange(text, to)
        var end = said.size
        while (end > 0 && said[end - 1] == 0.toByte()) end--
        return Line(timeUs, plus(timeUs, lengthUs), String(said, 0, end, Charsets.UTF_8).replace("\u0000", ""), settings.takeIf { "-->" !in it }.orEmpty())
    }

    /** All of it, and never more than [most]: a few bytes can say they are a gigabyte */
    internal fun inflate(b: ByteArray, from: Int, length: Int, most: Int): ByteArray {
        val inflater = Inflater()
        try {
            inflater.setInput(b, from, length)
            val out = java.io.ByteArrayOutputStream()
            val some = ByteArray(4096)
            while (!inflater.finished()) {
                val n = inflater.inflate(some)
                if (n == 0 && !inflater.finished()) throw BorrowRefused("a packed line is broken")
                if (out.size() + n > most) throw BorrowRefused("a packed line is too large")
                out.write(some, 0, n)
            }
            return out.toByteArray()
        } catch (e: DataFormatException) {
            throw BorrowRefused("a packed line is broken")
        } finally {
            inflater.end()
        }
    }

    // ---- As a file. Each says how many lines it wrote.

    /** An empty line would end it there */
    private fun kept(text: String) = text.lineSequence().map(String::trimEnd).filter(String::isNotEmpty).joinToString("\n")

    private fun srt(lines: List<Line>, out: StringBuilder): Int {
        var n = 0
        for (line in lines) {
            val text = kept(line.text).ifEmpty { continue }
            out.append(++n).append('\n').time(line.startUs, ',', 3).append(" --> ").time(line.endUs, ',', 3).append('\n').append(text).append("\n\n")
        }
        return n
    }

    private fun vtt(header: ByteArray, lines: List<Line>, out: StringBuilder): Int {
        val head = String(header, Charsets.UTF_8).trim('\uFEFF', '\u0000', ' ', '\r', '\n')
        out.append(if (head.startsWith("WEBVTT")) head else "WEBVTT").append("\n\n")
        var n = 0
        for (line in lines) {
            val text = kept(line.text).ifEmpty { continue }
            n++
            out.time(line.startUs, '.', 3).append(" --> ").time(line.endUs, '.', 3)
            if (line.settings.isNotEmpty()) out.append(' ').append(line.settings)
            out.append('\n').append(text).append("\n\n")
        }
        return n
    }

    /** A line in an MKV is `ReadOrder, Layer, Style, Name, MarginL, MarginR, MarginV, Effect, Text`: by the first it goes back to its
     *  place in the file it came from, which says what lies over what */
    private fun ass(header: ByteArray, lines: List<Line>, out: StringBuilder): Int {
        // (the lines' columns are always these, and they have to be the last thing in the file)
        var events = false
        for (line in String(header, Charsets.UTF_8).trim('\uFEFF', '\u0000').lineSequence()) {
            if (line.trimStart().startsWith('[')) events = line.trim().equals("[Events]", ignoreCase = true)
            if (!events) out.append(line.trimEnd()).append('\n')
        }
        out.append("\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n")
        val placed = ArrayList<Pair<Long, Line>>(lines.size)
        for (line in lines) line.text.substringBefore(',', "").trim().toLongOrNull()?.let { placed += it to line }
        placed.sortBy { it.first }
        var n = 0
        for ((_, line) in placed) {
            val from = line.text.indexOf(',') + 1
            val comma = line.text.indexOf(',', from)
            if (comma < 0) continue
            n++
            out.append("Dialogue: ").append(line.text, from, comma).append(',').time(line.startUs, '.', 2).append(',').time(line.endUs, '.', 2).append(',')
            out.append(line.text.substring(comma + 1).trimEnd('\r', '\n').replace("\r\n", "\\N").replace("\n", "\\N").replace("\r", "\\N")).append('\n')
        }
        if (!BorrowSubtitleRules.enough(lines.size, lines.size - n)) throw BorrowRefused("its lines have no columns")
        return n
    }

    /** `00:01:02,345`, or `0:01:02.34` with two [digits] */
    private fun StringBuilder.time(us: Long, point: Char, digits: Int): StringBuilder {
        fun two(n: Long) { if (n < 10) append('0'); append(n) }
        val seconds = us / 1_000_000
        if (digits == 3) two(seconds / 3600) else append(seconds / 3600)
        append(':'); two(seconds / 60 % 60)
        append(':'); two(seconds % 60)
        append(point)
        val part = us % 1_000_000
        if (digits == 3) { if (part < 100_000) append('0'); two(part / 1000) } else two(part / 10_000)
        return this
    }

    // ---- Fonts

    /** Places in a file, from what was read around them before when that's enough. [asks]: how many more requests it may take. */
    private class Near(private val bytes: BorrowBytes, private var asks: Int) {
        private var got = ByteArray(0)
        private var from = 0L

        fun at(place: Long, length: Int): ByteArray {
            if (place < 0 || length < 0 || plus(place, length.toLong()) > bytes.size) throw BorrowRefused("it ends too soon")
            if (place < from || place + length > from + got.size) load(place, maxOf(length, 1024))
            val at = (place - from).toInt()
            return got.copyOfRange(at, at + length)
        }

        fun load(place: Long, length: Int) {
            if (--asks < 0) throw BorrowRefused("too many attachments")
            got = bytes.read(place, minOf(length.toLong(), bytes.size - place).toInt())
            from = place
        }

        fun head(place: Long, end: Long): Head = head(at(place, minOf(12L, end - place).toInt()))
    }

    /** What is attached to the file, without reading it. One request for each, or one for all when they're small. */
    private fun attachments(bytes: BorrowBytes, at: Long, size: Long, near: Near): List<BorrowAttachment> {
        val out = ArrayList<BorrowAttachment>()
        val end = at + size
        var place = at
        while (place < end) {
            val file = near.head(place, end)
            val fileEnd = plus(place + file.length, file.size)
            if (file.size == UNKNOWN || fileEnd > end) throw BorrowRefused("an attachment is broken")
            if (file.id == 0x61A7L) {
                var name = ""
                var mime = ""
                var data: Head? = null
                var dataAt = 0L
                var part = place + file.length
                while (part < fileEnd) {
                    val head = near.head(part, fileEnd)
                    val from = part + head.length
                    if (head.size == UNKNOWN || plus(from, head.size) > fileEnd) throw BorrowRefused("an attachment is broken")
                    fun text() = if (head.size > 1024) "" else String(near.at(from, head.size.toInt()), Charsets.UTF_8).trim('\u0000', ' ')
                    when (head.id) {
                        0x466EL -> name = text()
                        0x4660L -> mime = text()
                        0x465CL -> { data = head; dataAt = from }
                    }
                    part = from + head.size
                    // (what comes after the font itself says nothing that's needed)
                    if (data != null && name.isNotEmpty() && mime.isNotEmpty()) break
                }
                if (data != null && isFont(name, mime)) {
                    if (out.size == BorrowSubtitleRules.MOST_ATTACHMENTS) throw BorrowRefused("too many attachments")
                    out += BorrowAttachment(name, mime, dataAt, data.size)
                }
            }
            place = fileEnd
        }
        return out
    }

    /**
     * Prefetched attachment catalog and header-referenced fonts, started while subtitle lines are still being fetched.
     * Call [finish] once full ASS [ass] text is ready so any `\fn`-only fonts are also fetched before activation.
     */
    internal class FontPrefetch(
        private val all: List<BorrowAttachment>,
        private val smallAt: ((Long, Int) -> ByteArray)?,
        private val fetched: Map<BorrowAttachment, ByteArray>,
    ) {
        fun finish(bytes: BorrowBytes, ass: String, late: () -> Boolean = { false }): List<Pair<String, ByteArray>> {
            val out = ArrayList<Pair<String, ByteArray>>()
            val picked = BorrowSubtitleRules.pickFonts(all, ass)
            if (smallAt != null) {
                for (f in picked) out += f.name to smallAt.invoke(f.at, f.size.toInt())
                return out
            }
            val missing = picked.filter { it !in fetched }
            val extra = HashMap<BorrowAttachment, ByteArray>(missing.size)
            try {
                var i = 0
                while (i < missing.size && !late()) {
                    var to = i
                    var sum = 0L
                    while (to < missing.size && (to == i || sum + missing[to].size <= BorrowSubtitleRules.ASK_BYTES)) sum += missing[to++].size
                    read(bytes, missing.subList(i, to).map { BorrowPiece(it.at, it.size.toInt()) }) { extra[missing[i++]] = it }
                }
                if (i < missing.size) Log.i(TAG, "${missing.size - i} fonts came too late")
            } catch (e: BorrowStopped) {
                throw e
            } catch (e: IOException) {
                Log.i(TAG, "${fetched.size + extra.size} fonts, then: ${BorrowLog.words(e)}")
            }
            for (f in picked) (fetched[f] ?: extra[f])?.let { out += f.name to it }
            return out
        }
    }

    /** Reads attachment headers (and all attachments when small, else `[V4+ Styles]` header fonts) ahead of full ASS text.
     *  If an IO error hits after the attachment catalog is parsed, returns partial [FontPrefetch] so already-fetched fonts are kept. */
    internal fun prefetchFonts(bytes: BorrowBytes, index: BorrowSubtitleIndex, headerAss: String, late: () -> Boolean = { false }): FontPrefetch? {
        val at = index.attachmentsAt
        if (at < 0) return null
        val fetched = HashMap<BorrowAttachment, ByteArray>()
        var all: List<BorrowAttachment>? = null
        try {
            val near = Near(bytes, BorrowSubtitleRules.MOST_FONT_ASKS)
            val head = near.head(at, index.fileSize)
            val from = at + head.length
            if (head.id != ATTACHMENTS || head.size == UNKNOWN || plus(from, head.size) > index.fileSize) throw BorrowRefused("the attachments are broken")
            val small = head.size <= BorrowSubtitleRules.ALL_ATTACHMENTS
            if (small && head.size > 0) near.load(from, head.size.toInt())
            all = attachments(bytes, from, head.size, near)
            if (small) return FontPrefetch(all, near::at, fetched)
            val headerPicked = BorrowSubtitleRules.pickFonts(all, headerAss)
            var i = 0
            while (i < headerPicked.size && !late()) {
                var to = i
                var sum = 0L
                while (to < headerPicked.size && (to == i || sum + headerPicked[to].size <= BorrowSubtitleRules.ASK_BYTES)) sum += headerPicked[to++].size
                read(bytes, headerPicked.subList(i, to).map { BorrowPiece(it.at, it.size.toInt()) }, maxWorkers = 1) { fetched[headerPicked[i++]] = it }
            }
            return FontPrefetch(all, null, fetched)
        } catch (e: BorrowStopped) {
            throw e
        } catch (e: IOException) {
            Log.i(TAG, "font prefetch stopped after ${fetched.size} fonts: ${BorrowLog.words(e)}")
            return all?.let { FontPrefetch(it, null, fetched) }
        }
    }

    /** The fonts [ass] needs. What can't be had is left out: the lines then show in another font. [late]: it took long enough. */
    fun fonts(bytes: BorrowBytes, index: BorrowSubtitleIndex, ass: String, late: () -> Boolean = { false }): List<Pair<String, ByteArray>> {
        val out = ArrayList<Pair<String, ByteArray>>()
        val at = index.attachmentsAt
        if (at < 0) return out
        try {
            val near = Near(bytes, BorrowSubtitleRules.MOST_FONT_ASKS)
            val head = near.head(at, index.fileSize)
            val from = at + head.length
            if (head.id != ATTACHMENTS || head.size == UNKNOWN || plus(from, head.size) > index.fileSize) throw BorrowRefused("the attachments are broken")
            val small = head.size <= BorrowSubtitleRules.ALL_ATTACHMENTS
            if (small && head.size > 0) near.load(from, head.size.toInt())
            val picked = BorrowSubtitleRules.pickFonts(attachments(bytes, from, head.size, near), ass)
            if (small) {
                for (f in picked) out += f.name to near.at(f.at, f.size.toInt())
                return out
            }
            var i = 0
            while (i < picked.size && !late()) {
                var to = i
                var sum = 0L
                while (to < picked.size && (to == i || sum + picked[to].size <= BorrowSubtitleRules.ASK_BYTES)) sum += picked[to++].size
                read(bytes, picked.subList(i, to).map { BorrowPiece(it.at, it.size.toInt()) }) { out += picked[i++].name to it }
            }
            if (i < picked.size) Log.i(TAG, "${picked.size - i} fonts came too late")
        } catch (e: BorrowStopped) {
            throw e
        } catch (e: IOException) {
            Log.i(TAG, "${out.size} fonts, then: ${BorrowLog.words(e)}")
        }
        return out
    }

    private val LANGUAGE = Regex("""[A-Za-z]{2,3}([-_][A-Za-z0-9]{1,8}){0,4}""")
}
