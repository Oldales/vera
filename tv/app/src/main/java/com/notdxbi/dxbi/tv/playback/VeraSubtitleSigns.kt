package com.notdxbi.dxbi.tv.playback

import android.text.Layout
import androidx.annotation.OptIn
import androidx.media3.common.text.Cue
import androidx.media3.common.util.UnstableApi

/**
 * Vera: how a sign looks in its ASS file. A sign is a line the file puts on a spot of its own (`\pos` or `\move`): a name
 * on a door, a note over the picture. Sizes are parts of the picture's height.
 */
data class SignLook(
    /** The font's full height, top to bottom, as ASS counts it */
    val size: Float,
    /** How much wider than the font is */
    val stretch: Float,
    val color: Int,
    val outline: Int,
    val border: Float,
    /** The outline's colour fills a box behind the words */
    val box: Boolean,
    val bold: Boolean,
    val italic: Boolean,
    /** Whether a line too wide for the picture goes on below; a ticker runs on past the edge */
    val wraps: Boolean = true,
    /** Where it goes, when it doesn't stay on its spot */
    val move: SignMove? = null,
    /** The words nobody is meant to see. They still take their room: a file may draw a sign's halves as two lines. */
    val hidden: List<IntRange> = emptyList(),
)

/** Vera: a sign's way from its spot to [x], [y] (parts of the picture), between two moments of the video in ms */
data class SignMove(val x: Float, val y: Float, val from: Long, val to: Long) {
    /** How much of the way it has gone at [now], 0 to 1 (`at_` in `SubtitleSignSpec.lean`) */
    fun part(now: Long): Float = when {
        now <= from -> 0f
        now >= to -> 1f
        else -> (now - from).toFloat() / (to - from)
    }
}

/**
 * Vera: Media3's ASS parser keeps where a line goes but not its own size and colours (`\fs`, `\c`, `\3c`, …). [mark] reads
 * them before the parser runs and writes them in front of a sign's words, between two characters no subtitle uses. That
 * way they last through everything Media3 does with the text. [read] takes them off again just before drawing.
 *
 * The spot goes with it, read here: Media3 knows no spot past the picture's left or top edge, and would put such a sign at
 * the bottom. So does the way of a `\move`. A line in a video file doesn't know when it starts, so its times are filled in
 * later, by [timed].
 *
 * Words nobody is meant to see (no size, or fully see-through) are taken out here: fansubs keep notes in them. Only in a
 * sign that also has words to see do they keep their room.
 */
@OptIn(UnstableApi::class)
class VeraSubtitleSigns private constructor(
    /** The picture's size as the file counts it; null when it doesn't say, and then its spots mean nothing */
    private val playRes: Pair<Float, Float>?,
    private val styles: Map<String, Style>,
    private val events: Columns,
    /** False when the file breaks its lines itself (`WrapStyle: 2`) */
    private val wraps: Boolean,
    /** The lines come one by one out of a video file, each counting its time from its own start */
    private val inVideo: Boolean,
) {
    /** A file's spot for a sign, and its way from there; the times are the line's own, in ms */
    private class Spot(val x: Float, val y: Float, val move: SignMove? = null)

    private data class Style(
        val size: Float = 18f,
        val scaleX: Float = 100f,
        val scaleY: Float = 100f,
        val fill: Long = 0x00FFFFFF,
        val outline: Long = 0x00000000,
        val border: Float = 2f,
        val box: Boolean = false,
        val bold: Boolean = false,
        val italic: Boolean = false,
        val shadow: Float = 0f,
        val back: Long = 0x00000000,
        /** The corner or side its spot is at, as on a number pad (7 is the top left) */
        val align: Int = 2,
    ) {
        /** Has a size: it takes room, seen or not */
        val sized get() = size > 0f && scaleX > 0f && scaleY > 0f
        val seen get() = sized && (drawn || onlyShadow)
        private val drawn get() = argb(fill) ushr 24 > SEEN || (border > 0f && argb(outline) ushr 24 > SEEN)
        val onlyShadow get() = !drawn && border > 0f && shadow > 0f && argb(back) ushr 24 > SEEN
    }

    private class Columns(names: List<String>) {
        val count = names.size
        val start = names.indexOf("start")
        val end = names.indexOf("end")
        val style = names.indexOf("style")
        val text = names.indexOf("text")
    }

    /** [text] (whole events, or one line as a video file holds it) with every sign's look written into it */
    fun mark(text: String): String {
        if (!text.contains(DIALOGUE, ignoreCase = true)) return text
        val out = StringBuilder(text.length + 64)
        var from = 0
        while (from < text.length) {
            val to = text.indexOf('\n', from).let { if (it < 0) text.length else it + 1 }
            val line = text.substring(from, to)
            out.append(if (line.startsWith(DIALOGUE, ignoreCase = true)) markLine(line) else line)
            from = to
        }
        return out.toString()
    }

    private fun markLine(line: String): String {
        // (the words come last and may have commas of their own)
        if (events.text < 0 || events.text != events.count - 1) return line
        var at = DIALOGUE.length
        var style = ""
        var start: Long? = null
        var end: Long? = null
        for (i in 0 until events.text) {
            val comma = line.indexOf(',', at)
            if (comma < 0) return line
            when (i) {
                events.style -> style = line.substring(at, comma)
                events.start -> start = time(line.substring(at, comma))
                events.end -> end = time(line.substring(at, comma))
            }
            at = comma + 1
        }
        val words = line.substring(at).trimEnd('\n', '\r')
        val lineEnd = line.substring(at + words.length)
        if (visible(words).isEmpty()) return line
        val spot = spot(words, start ?: 0, end ?: 0)
        val own = styles[key(style)] ?: styles[key("Default")] ?: Style()
        val (look, shown) = lookOf(own, words, spot != null)
            ?: return line.substring(0, at) + lineEnd
        return line.substring(0, at) + (if (spot == null) "" else write(look.copy(wraps = wraps(words)), spot, own.align)) + shown + lineEnd
    }

    /**
     * [line] (one of a video file, untouched) the way libass takes it, when it's one for libass: a sign, or a shape the file
     * draws. Null for what people say, which is drawn in the viewer's own look.
     */
    fun drawn(line: String): ByteArray? {
        val at = words(line) ?: return null
        // (its times come from the video file, and libass gets them apart)
        val rest = line.indexOf(',', line.indexOf(',') + 1) + 1
        val style = field(line, events.style)
        val words = line.substring(at).trimEnd('\n', '\r')
        return if (isDrawn(words)) (line.substring(rest, at) + tidy(style, words)).toByteArray() else null
    }

    /** How long a line of a video file shows, in ms */
    fun length(line: String): Long = (time(field(line, events.end)) ?: 0) - (time(field(line, events.start)) ?: 0)

    /** A whole [file] with only the lines for libass ([drawn]); null when it has none */
    fun drawnOnly(file: String): ByteArray? {
        var any = false
        val out = StringBuilder(file.length / 2)
        for (line in file.lineSequence()) {
            if (line.startsWith(DIALOGUE, ignoreCase = true)) {
                val at = words(line) ?: continue
                val words = line.substring(at).trimEnd('\r')
                if (!isDrawn(words)) continue
                any = true
                out.append(line, 0, at).append(tidy(field(line, events.style), words))
            } else out.append(line)
            out.append('\n')
        }
        return if (any) out.toString().toByteArray() else null
    }

    // (words beside a shape, without a spot, are something people say: [mark] leaves those to the viewer's look)
    private fun isDrawn(words: String) = playRes != null && (spot(words, 0, 0) != null ||
        SHAPE.containsMatchIn(words) && visible(VeraSubtitleClean.stripAssDrawings(words)).isEmpty())

    /** Where the words of a line start; null when it isn't one */
    private fun words(line: String): Int? {
        if (!line.startsWith(DIALOGUE, ignoreCase = true) || events.text < 0 || events.text != events.count - 1) return null
        var at = DIALOGUE.length
        repeat(events.text) { at = line.indexOf(',', at).also { if (it < 0) return null } + 1 }
        return at
    }

    private fun field(line: String, column: Int): String {
        if (column < 0) return ""
        var at = DIALOGUE.length
        repeat(column) { at = line.indexOf(',', at).also { if (it < 0) return "" } + 1 }
        return line.substring(at, line.indexOf(',', at).let { if (it < 0) line.length else it })
    }

    /**
     * [words] with a plain outline no thicker than [MOST] of the text, and a little soft (`tidy` in
     * `vera/proofs/SubtitleStageSpec.lean`). Official subtitles leave their style's outline on text half that size, and the
     * words sit in white blobs. A file that softens its edges itself (`\blur`, `\be`) knows what it's doing, and stays.
     */
    private fun tidy(style: String, words: String): String {
        if (OVERRIDES.findAll(words).any { SHAPE.containsMatchIn(it.value) || SOFT.containsMatchIn(it.value) }) return words
        val look = lookOf(styles[key(style)] ?: styles[key("Default")] ?: Style(), words, true)?.first ?: return words
        if (look.box || look.border <= MOST * look.size) return words
        val high = look.size * (playRes?.second ?: return words)
        val most = MOST * high
        fun tag(width: Float) = "\\bord" + decimal(width)
        val soft = "\\blur" + decimal(SOFTEN * high)
        return "{${tag(most)}$soft}" + OVERRIDES.replace(words) { tags ->
            val thin = BORDER.replace(tags.value) { m -> tag(minOf(most, number(m.groupValues[1]) ?: most)) }
            // (`\r` goes back to the style's)
            RESET.replace(thin) { it.value + tag(most) + soft }
        }
    }

    /** What the last `\q` says; one that says nothing means the file's own */
    private fun wraps(words: String): Boolean =
        OVERRIDES.findAll(words).flatMap { WRAPS.findAll(it.value) }.lastOrNull()?.let { m ->
            if (m.groupValues[1].isEmpty()) wraps else m.groupValues[1] != "2"
        } ?: wraps

    /** Where the file puts a line that shows from [start] to [end], in parts of the picture: its first `\pos` or `\move` */
    private fun spot(words: String, start: Long, end: Long): Spot? {
        val (resX, resY) = playRes ?: return null
        for (tags in OVERRIDES.findAll(words)) {
            for (m in PLACED.findAll(tags.value)) {
                val at = m.groupValues[2].split(',').map(::number)
                fun point(i: Int): Pair<Float, Float>? {
                    return (at.getOrNull(i) ?: return null) / resX to (at.getOrNull(i + 1) ?: return null) / resY
                }
                val (x, y) = point(0) ?: continue
                if (m.groupValues[1] == "pos") return Spot(x, y)
                val (toX, toY) = point(2) ?: continue
                // (its times are in order, and without any it takes as long as the line: `times` in the proof)
                val times = listOf(at.getOrNull(4) ?: 0f, at.getOrNull(5) ?: 0f).map { it.toLong() }.sorted()
                val length = maxOf(0, end - start)
                val (from, to) = if (times[1] <= 0) listOf(0, length) else times
                val whole = SignMove(toX, toY, from, to)
                // Only as far as it gets while the line shows: dialogue keeps off all of the way
                val gets = whole.part(length)
                if (gets <= 0 || (toX == x && toY == y)) return Spot(x, y)
                return Spot(x, y, SignMove(x + (toX - x) * gets, y + (toY - y) * gets, start + from, start + minOf(to, length)))
            }
        }
        return null
    }

    /**
     * The look of the first words one can see, and all the words without those one can't; null when there are none to see.
     * In a sign ([marked]) the hidden words that take room stay, between two marks.
     */
    private fun lookOf(style: Style, words: String, marked: Boolean): Pair<SignLook, String>? {
        var look: SignLook? = null
        val shown = StringBuilder(words.length)
        // What the words are now, and what they turn into (`\t`). That isn't followed over time, but words that come up
        // from nothing (they fade or pop in) have the last look one can see them in.
        var now = style
        var then = style
        var up: Style? = null
        var at = 0
        while (at < words.length) {
            val end = if (words[at] == '{') words.indexOf('}', at) else -1
            if (end < 0) {
                val next = words.indexOf('{', at + 1).let { if (it < 0) words.length else it }
                val piece = words.substring(at, next)
                val seen = if (now.seen) now else up
                when {
                    visible(piece).isEmpty() -> shown.append(piece)
                    seen != null -> {
                        if (look == null) look = look(seen)
                        shown.append(piece)
                    }
                    marked && now.sized -> shown.append(HIDE).append(piece).append(SHOW)
                }
                at = next
                continue
            }
            shown.append(words, at, end + 1)
            val tags = words.substring(at + 1, end)
            var from = 0
            for (change in CHANGES.findAll(tags) + null) {
                val own = tags.substring(from, change?.range?.first ?: tags.length)
                now = with(now, own, style)
                then = with(then, own, style)
                up = up?.let { with(it, own, style) }?.takeIf { it.seen }
                if (change == null) break
                then = with(then, change.groupValues[1], style)
                if (then.seen) up = then
                from = change.range.last + 1
            }
            at = end + 1
        }
        return look?.let { it to shown.toString() }
    }

    /** [s] with some tags on top; [own]: the line's style, which `\r` and a tag that says nothing go back to */
    private fun with(s: Style, tags: String, own: Style): Style = TAGS.findAll(tags).fold(s) { was, m ->
        val number = number(m.groupValues[2])
        // (nothing at all is the style's, but one that only lacks its digits is 0)
        val hex = m.groupValues[4].takeIf { it.isNotEmpty() }?.let { it.trimStart('&', 'H', 'h').toLongOrNull(16) ?: 0 }
        fun color(was: Long, own: Long) = was and ALPHA_BITS or ((hex ?: own) and COLOR_BITS)
        fun alpha(was: Long, own: Long) = was and COLOR_BITS or (if (hex == null) own and ALPHA_BITS else hex and 0xFF shl 24)
        when (m.groupValues[1] + m.groupValues[3]) {
            // (+2 and -1 are tenths of what it was; no size at all is the style's)
            "fs" -> {
                val size = if (number == null || m.groupValues[2][0].isDigit()) number else was.size * (1 + number / 10)
                was.copy(size = size?.takeIf { it > 0 } ?: own.size)
            }
            "fscx" -> was.copy(scaleX = number ?: own.scaleX)
            "fscy" -> was.copy(scaleY = number ?: own.scaleY)
            "bord" -> was.copy(border = number ?: own.border)
            "shad" -> was.copy(shadow = number ?: own.shadow)
            // (\b700 is a weight)
            "b" -> was.copy(bold = number?.let { it == 1f || it >= 600f } ?: own.bold)
            "i" -> was.copy(italic = number?.let { it == 1f } ?: own.italic)
            "c", "1c" -> was.copy(fill = color(was.fill, own.fill))
            "3c" -> was.copy(outline = color(was.outline, own.outline))
            "1a" -> was.copy(fill = alpha(was.fill, own.fill))
            "3a" -> was.copy(outline = alpha(was.outline, own.outline))
            "4c" -> was.copy(back = color(was.back, own.back))
            "4a" -> was.copy(back = alpha(was.back, own.back))
            "alpha" -> was.copy(fill = alpha(was.fill, own.fill), outline = alpha(was.outline, own.outline), back = alpha(was.back, own.back))
            else -> styles[key(m.groupValues[5])] ?: own // \r
        }
    }

    /** [look], [spot] and its style's side ([Style.align]), in front of a sign's words */
    private fun write(look: SignLook, spot: Spot, align: Int) = buildString {
        append(OPEN)
        with(look) { append(listOf(size, stretch, color, outline, border, box, bold, italic, spot.x, spot.y, wraps, align).joinToString(";")) }
        spot.move?.run { append(";$x;$y;$from;$to").append(if (inVideo) LATER else "") }
        append(CLOSE)
    }

    private fun look(s: Style): SignLook {
        val resY = playRes?.second ?: 288f
        return SignLook(
            size = s.size * s.scaleY / 100f / resY,
            stretch = s.scaleX / s.scaleY,
            // (a shadow has the shape of the words)
            color = argb(if (s.onlyShadow) s.back else s.fill),
            outline = argb(s.outline),
            border = s.border / resY,
            box = s.box,
            bold = s.bold,
            italic = s.italic,
        )
    }

    companion object {
        private const val DIALOGUE = "Dialogue:"
        private const val OPEN = '\uE7A0'
        private const val CLOSE = '\uE7A1'
        private const val HIDE = '\uE7A2'
        private const val SHOW = '\uE7A3'
        private const val COLOR_BITS = 0x00FFFFFFL
        private const val ALPHA_BITS = 0xFF000000L
        private const val SEEN = 2
        /** The thickest a plain outline gets, and how far it fades, as parts of the text's height */
        internal const val MOST = .1f
        private const val SOFTEN = .03f

        private val SHAPE = Regex("""\\p[1-9]""")
        private val SOFT = Regex("""\\(?:blur|be)\s*\d*\.?\d*[1-9]""")
        private val BORDER = Regex("""\\bord\s*([\d.]*)""")
        private val RESET = Regex("""\\r[^\\}]*""")
        private val PLACED = Regex("""\\(pos|move)\s*\(([^()}\\]*)""")
        private val WRAPS = Regex("""\\q\s*([0-3]?)(?=\s*[\\}])""")
        private val CHANGES = Regex("""\\t\s*\(((?:[^()]|\([^()]*\))*)\)?""")
        private val NUMBER = Regex("""[+-]?(?:\d+\.?\d*|\.\d+)""")
        // (a tag with nothing after it counts too, but \clip isn't a \c, nor \blur a \b)
        private val TAGS = Regex(
            """\\(?:(fscx|fscy|fs|bord|shad|b|i)(?:([+-]?\d+(?:\.\d+)?)|(?=\s*(?:\\|$)))""" +
                """|(1c|3c|4c|c|alpha|1a|3a|4a)([&Hh]*[0-9a-fA-F]+|[&Hh]+|(?=\s*(?:\\|$)))|r([^\\]*))""",
        )
        // (Media3's own; the last two digits are hundredths)
        private val TIME = Regex("""(?:(\d+):)?(\d+):(\d+)[:.](\d+)""")
        private val OVERRIDES = Regex("""\{[^}]*\}""")
        private val SPACES = Regex("""\\[Nnh]|\s""")
        private val HEADER_LINE = Regex("""^\s*(PlayResX|PlayResY|WrapStyle|Format|Style)\s*:(.*)$""", RegexOption.IGNORE_CASE)

        private fun visible(words: String) = SPACES.replace(OVERRIDES.replace(words, ""), "")
        // (Kotlin takes "NaN" and "1f" for numbers)
        private fun number(s: String?) = s?.trim()?.takeIf(NUMBER::matches)?.toFloatOrNull()?.takeIf(Float::isFinite)
        private fun time(s: String): Long? {
            val (h, m, sec, part) = TIME.matchEntire(s.trim())?.destructured ?: return null
            fun long(n: String) = if (n.isEmpty()) 0 else n.toLongOrNull()
            return ((long(h) ?: return null) * 3600 + (long(m) ?: return null) * 60 + (long(sec) ?: return null)) * 1000 +
                (long(part) ?: return null) * 10
        }
        // (never a comma, whatever the phone's language)
        private fun decimal(n: Float) = String.format(java.util.Locale.ROOT, "%.2f", n)
        private fun key(style: String) = style.trim().trimStart('*').lowercase()

        /** ASS counts &HAABBGGRR, and its alpha the other way round: 00 is solid */
        private fun argb(ass: Long): Int {
            val a = 0xFF - (ass ushr 24 and 0xFF)
            return (a shl 24 or (ass and 0xFF shl 16) or (ass and 0xFF00) or (ass ushr 16 and 0xFF)).toInt()
        }

        private fun color(s: String, fallback: Long): Long {
            val v = s.trim().trimEnd('&')
            return (if (v.startsWith("&H", ignoreCase = true)) v.drop(2).toLongOrNull(16) else v.toLongOrNull())?.and(0xFFFFFFFFL) ?: fallback
        }

        private fun columns(row: String) = row.split(',').map { it.trim().lowercase() }

        /**
         * [header]: a file's head (its styles and the size it counts in), or a whole file. [format]: the columns of the
         * lines to come, when they aren't the file's (a video file holds its lines in another order, and its head still
         * says the old one).
         */
        fun of(header: String, format: String? = null): VeraSubtitleSigns {
            var resX: Float? = null
            var resY: Float? = null
            var columns = emptyList<String>()
            var events: List<String>? = null
            val styles = HashMap<String, Style>()
            var wraps = true
            var old = false
            for (line in header.lineSequence()) {
                if (line.startsWith(DIALOGUE, ignoreCase = true)) break
                if (line.startsWith("[")) old = line.trim().equals("[V4 Styles]", ignoreCase = true)
                val m = HEADER_LINE.find(line) ?: continue
                val value = m.groupValues[2]
                when (m.groupValues[1].lowercase()) {
                    "playresx" -> resX = number(value)
                    "playresy" -> resY = number(value)
                    "wrapstyle" -> wraps = value.trim() != "2"
                    // (the styles' columns come first in the file, then the lines')
                    "format" -> columns(value).let { if ("text" in it) events = it else columns = it }
                    "style" -> {
                        val row = value.split(',')
                        fun get(name: String) = columns.indexOf(name).let { row.getOrNull(it)?.trim() }
                        fun yes(name: String) = get(name)?.toIntOrNull().let { it != null && it != 0 }
                        val d = Style()
                        // (files made of several others name a style twice: the last one counts)
                        styles[key(get("name") ?: continue)] = Style(
                            size = number(get("fontsize")) ?: d.size,
                            scaleX = number(get("scalex")) ?: d.scaleX,
                            scaleY = number(get("scaley")) ?: d.scaleY,
                            fill = color(get("primarycolour").orEmpty(), d.fill),
                            outline = color(get("outlinecolour").orEmpty(), d.outline),
                            border = number(get("outline")) ?: d.border,
                            box = get("borderstyle") == "3",
                            bold = yes("bold"),
                            italic = yes("italic"),
                            shadow = number(get("shadow")) ?: d.shadow,
                            back = color(get("backcolour").orEmpty(), d.back),
                            align = get("alignment")?.toIntOrNull()?.let { if (old) numberPad(it) else it }?.takeIf { it in 1..9 } ?: d.align,
                        )
                    }
                }
            }
            val x = resX ?: 0f
            val y = resY ?: 0f
            return VeraSubtitleSigns(
                playRes = if (x > 0 && y > 0) x to y else null,
                styles = styles,
                events = Columns(format?.substringAfter(':')?.let(::columns) ?: events.orEmpty()),
                wraps = wraps,
                inVideo = format != null,
            )
        }

        /** SSA's older count: 1 to 3 along the bottom, and 4 more for the top or 8 more for the middle */
        private fun numberPad(old: Int) = when {
            old and 3 == 0 -> 2
            old and 4 != 0 -> (old and 3) + 6
            old and 8 != 0 -> (old and 3) + 3
            else -> old and 3
        }

        /** The last field of a line in a video file: its times still count from its own start */
        private const val LATER = ";+"
        /** How many fields come before the way of a sign, and with it */
        private const val STILL = 12
        private const val MOVING = STILL + 4

        /**
         * [text] with its times in the video, now that it's known when its line starts ([startMs]); null when there is
         * nothing to fill in
         */
        fun timed(text: CharSequence, startMs: Long): String? {
            if (text.isEmpty() || text[0] != OPEN) return null
            val end = text.indexOf(CLOSE)
            if (end < 0 || !text.substring(1, end).endsWith(LATER)) return null
            val f = text.substring(1, end - LATER.length).split(';')
            if (f.size != MOVING) return null
            val from = f[STILL + 2].toLongOrNull() ?: return null
            val to = f[STILL + 3].toLongOrNull() ?: return null
            return OPEN + (f.take(STILL + 2) + (from + startMs) + (to + startMs)).joinToString(";") + text.substring(end)
        }

        /** [cue] as the file has it, on the file's spot, and its look when it's a sign */
        fun read(cue: Cue): Pair<Cue, SignLook?> {
            val text = cue.text ?: return cue to null
            if (text.isEmpty() || text[0] != OPEN) return cue to null
            val end = text.indexOf(CLOSE)
            if (end < 0) return cue to null
            val f = text.substring(1, end).removeSuffix(LATER).split(';')
            // (a file may have these two characters by itself: then they're its words)
            if (f.size != STILL && f.size != MOVING) return cue to null
            fun float(i: Int) = f[i].toFloatOrNull()?.takeIf(Float::isFinite)
            val move = if (f.size == STILL) null else SignMove(
                float(STILL) ?: return cue to null, float(STILL + 1) ?: return cue to null,
                f[STILL + 2].toLongOrNull() ?: return cue to null, f[STILL + 3].toLongOrNull() ?: return cue to null,
            )
            val words = StringBuilder()
            val hidden = ArrayList<IntRange>()
            var from = -1
            for (c in text.subSequence(end + 1, text.length)) when (c) {
                HIDE -> from = words.length
                SHOW -> {
                    if (from in 0 until words.length) hidden += from until words.length
                    from = -1
                }
                else -> words.append(c)
            }
            val look = SignLook(
                float(0) ?: return cue to null, float(1) ?: return cue to null,
                f[2].toIntOrNull() ?: return cue to null, f[3].toIntOrNull() ?: return cue to null,
                float(4) ?: return cue to null,
                f[5].toBoolean(), f[6].toBoolean(), f[7].toBoolean(), f[10].toBoolean(), move, hidden,
            )
            val x = float(8) ?: return cue to null
            val y = float(9) ?: return cue to null
            val align = f[11].toIntOrNull()?.takeIf { it in 1..9 } ?: return cue to null
            val spot = cue.buildUpon().setText(words.toString()).setPosition(x).setLine(y, Cue.LINE_TYPE_FRACTION)
            // (Media3 doesn't know every style we do, and then not which side of the words the spot is at)
            if (cue.positionAnchor == Cue.TYPE_UNSET) {
                spot.setPositionAnchor(listOf(Cue.ANCHOR_TYPE_START, Cue.ANCHOR_TYPE_MIDDLE, Cue.ANCHOR_TYPE_END)[(align - 1) % 3])
                    .setTextAlignment(listOf(Layout.Alignment.ALIGN_NORMAL, Layout.Alignment.ALIGN_CENTER, Layout.Alignment.ALIGN_OPPOSITE)[(align - 1) % 3])
            }
            if (cue.lineAnchor == Cue.TYPE_UNSET) {
                spot.setLineAnchor(listOf(Cue.ANCHOR_TYPE_END, Cue.ANCHOR_TYPE_MIDDLE, Cue.ANCHOR_TYPE_START)[(align - 1) / 3])
            }
            return spot.build() to look
        }

        /**
         * The signs from the bottom layer up. Files draw one sign as several copies on its spot (an outline or a glow under
         * the plain words): they become one, the top copy, with the outline or the filling of a copy under it where it has
         * none itself.
         */
        fun layers(signs: List<Pair<Cue, SignLook>>): List<Pair<Cue, SignLook>> {
            val boards = LinkedHashMap<List<Any?>, Pair<Cue, SignLook>>()
            for ((cue, look) in signs.sortedBy { it.first.zIndex }) {
                val spot = listOf(cue.text.toString(), cue.position, cue.line, cue.positionAnchor, cue.lineAnchor, look.move, look.hidden)
                val under = boards.remove(spot)?.second
                var l = look
                if (under != null && !l.outlined && under.outlined) l = l.copy(outline = under.outline, border = under.border, box = under.box)
                if (under != null && l.color ushr 24 <= SEEN) l = l.copy(color = under.color)
                boards[spot] = cue to l
            }
            return boards.values.toList()
        }

        private val SignLook.outlined get() = border > 0f && outline ushr 24 > SEEN
    }
}
