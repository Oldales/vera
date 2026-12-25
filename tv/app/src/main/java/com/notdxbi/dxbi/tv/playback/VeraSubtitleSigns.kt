package com.notdxbi.dxbi.tv.playback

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
)

/**
 * Vera: Media3's ASS parser keeps where a line goes but not its own size and colours (`\fs`, `\c`, `\3c`, …). [mark] reads
 * them before the parser runs and writes them in front of a sign's words, between two characters no subtitle uses. That
 * way they last through everything Media3 does with the text. [read] takes them off again just before drawing.
 *
 * The spot goes with it, read here: Media3 knows no spot past the picture's left or top edge, and would put such a sign at
 * the bottom.
 *
 * Lines nobody is meant to see (no size, or fully see-through) lose their words here: fansubs keep notes in such lines.
 */
@OptIn(UnstableApi::class)
class VeraSubtitleSigns private constructor(
    /** The picture's size as the file counts it; null when it doesn't say, and then its spots mean nothing */
    private val playRes: Pair<Float, Float>?,
    private val styles: Map<String, Style>,
    private val events: Columns,
) {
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
    ) {
        val seen get() = size > 0f && scaleX > 0f && scaleY > 0f &&
            (argb(fill) ushr 24 > SEEN || (border > 0f && argb(outline) ushr 24 > SEEN))
    }

    private class Columns(names: List<String>) {
        val count = names.size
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
        for (i in 0 until events.text) {
            val comma = line.indexOf(',', at)
            if (comma < 0) return line
            if (i == events.style) style = line.substring(at, comma)
            at = comma + 1
        }
        val words = line.substring(at)
        if (visible(words).isEmpty()) return line
        val look = lookOf(styles[key(style)] ?: styles[key("Default")] ?: Style(), words)
            ?: return line.substring(0, at) + words.takeLastWhile { it == '\n' || it == '\r' }
        val (x, y) = spot(words) ?: return line
        return line.substring(0, at) + write(look, x, y) + words
    }

    /**
     * Where the file puts a line, in parts of the picture: its first `\pos` or `\move`. The way of a `\move` isn't
     * followed: such a sign is where it ends, or where it starts when it leaves the picture (a chart scrolling by), or
     * halfway when it only crosses it (credits).
     */
    private fun spot(words: String): Pair<Float, Float>? {
        val (resX, resY) = playRes ?: return null
        for (tags in OVERRIDES.findAll(words)) {
            for (m in PLACED.findAll(tags.value)) {
                val at = m.groupValues[2].split(',').map(::number)
                fun point(i: Int): Pair<Float, Float>? {
                    return (at.getOrNull(i) ?: return null) / resX to (at.getOrNull(i + 1) ?: return null) / resY
                }
                val start = point(0) ?: continue
                if (m.groupValues[1] == "pos") return start
                val end = point(2) ?: continue
                val half = (start.first + end.first) / 2 to (start.second + end.second) / 2
                // (on the very edge doesn't count: the words may all be past it)
                return listOf(end, start, half).firstOrNull { (x, y) -> x > 0 && x < 1 && y > 0 && y < 1 } ?: end
            }
        }
        return null
    }

    /** The look of the first words one can see; null when there are none */
    private fun lookOf(style: Style, words: String): SignLook? {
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
                if (visible(words.substring(at, next)).isNotEmpty()) {
                    if (now.seen) return look(now)
                    up?.let { return look(it) }
                }
                at = next
                continue
            }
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
        return null
    }

    /** [s] with some tags on top; [own]: the line's style, which `\r` and a tag that says nothing go back to */
    private fun with(s: Style, tags: String, own: Style): Style = TAGS.findAll(tags).fold(s) { was, m ->
        val number = number(m.groupValues[2])
        val hex = m.groupValues[4].toLongOrNull(16)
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
            // (\b700 is a weight)
            "b" -> was.copy(bold = number?.let { it == 1f || it >= 600f } ?: own.bold)
            "i" -> was.copy(italic = number?.let { it == 1f } ?: own.italic)
            "c", "1c" -> was.copy(fill = color(was.fill, own.fill))
            "3c" -> was.copy(outline = color(was.outline, own.outline))
            "1a" -> was.copy(fill = alpha(was.fill, own.fill))
            "3a" -> was.copy(outline = alpha(was.outline, own.outline))
            "alpha" -> was.copy(fill = alpha(was.fill, own.fill), outline = alpha(was.outline, own.outline))
            else -> styles[key(m.groupValues[5])] ?: own // \r
        }
    }

    private fun look(s: Style): SignLook {
        val resY = playRes?.second ?: 288f
        return SignLook(
            size = s.size * s.scaleY / 100f / resY,
            stretch = s.scaleX / s.scaleY,
            color = argb(s.fill),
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
        private const val COLOR_BITS = 0x00FFFFFFL
        private const val ALPHA_BITS = 0xFF000000L
        private const val SEEN = 2

        private val PLACED = Regex("""\\(pos|move)\s*\(([^()}\\]*)""")
        private val CHANGES = Regex("""\\t\s*\(((?:[^()]|\([^()]*\))*)\)?""")
        private val NUMBER = Regex("""[+-]?(?:\d+\.?\d*|\.\d+)""")
        // (a tag with nothing after it counts too, but \clip isn't a \c, nor \blur a \b)
        private val TAGS = Regex(
            """\\(?:(fscx|fscy|fs|bord|b|i)(?:([+-]?\d+(?:\.\d+)?)|(?=\s*(?:\\|$)))""" +
                """|(1c|3c|c|alpha|1a|3a)(?:&?H?([0-9a-fA-F]+)&?|(?=[&H\s]*(?:\\|$)))|r([^\\]*))""",
        )
        private val OVERRIDES = Regex("""\{[^}]*\}""")
        private val SPACES = Regex("""\\[Nnh]|\s""")
        private val HEADER_LINE = Regex("""^\s*(PlayResX|PlayResY|Format|Style)\s*:(.*)$""", RegexOption.IGNORE_CASE)

        private fun visible(words: String) = SPACES.replace(OVERRIDES.replace(words, ""), "")
        // (Kotlin takes "NaN" and "1f" for numbers)
        private fun number(s: String?) = s?.trim()?.takeIf(NUMBER::matches)?.toFloatOrNull()?.takeIf(Float::isFinite)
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
            for (line in header.lineSequence()) {
                if (line.startsWith(DIALOGUE, ignoreCase = true)) break
                val m = HEADER_LINE.find(line) ?: continue
                val value = m.groupValues[2]
                when (m.groupValues[1].lowercase()) {
                    "playresx" -> resX = number(value)
                    "playresy" -> resY = number(value)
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
            )
        }

        private fun write(l: SignLook, x: Float, y: Float) = buildString {
            append(OPEN)
            append(listOf(l.size, l.stretch, l.color, l.outline, l.border, l.box, l.bold, l.italic, x, y).joinToString(";"))
            append(CLOSE)
        }

        /** [cue] as the file has it, on the file's spot, and its look when it's a sign */
        fun read(cue: Cue): Pair<Cue, SignLook?> {
            val text = cue.text ?: return cue to null
            if (text.isEmpty() || text[0] != OPEN) return cue to null
            val end = text.indexOf(CLOSE)
            if (end < 0) return cue to null
            val f = text.substring(1, end).split(';')
            // (a file may have these two characters by itself: then they're its words)
            if (f.size != 10) return cue to null
            fun float(i: Int) = f[i].toFloatOrNull()?.takeIf(Float::isFinite)
            val look = SignLook(
                float(0) ?: return cue to null, float(1) ?: return cue to null,
                f[2].toIntOrNull() ?: return cue to null, f[3].toIntOrNull() ?: return cue to null,
                float(4) ?: return cue to null,
                f[5].toBoolean(), f[6].toBoolean(), f[7].toBoolean(),
            )
            val x = float(8) ?: return cue to null
            val y = float(9) ?: return cue to null
            return cue.buildUpon().setText(text.subSequence(end + 1, text.length))
                .setPosition(x).setLine(y, Cue.LINE_TYPE_FRACTION).build() to look
        }

        /**
         * The signs from the bottom layer up. Files draw one sign as several copies on its spot (an outline or a glow under
         * the plain words): they become one, the top copy, with the outline or the filling of a copy under it where it has
         * none itself.
         */
        fun layers(signs: List<Pair<Cue, SignLook>>): List<Pair<Cue, SignLook>> {
            val boards = LinkedHashMap<List<Any?>, Pair<Cue, SignLook>>()
            for ((cue, look) in signs.sortedBy { it.first.zIndex }) {
                val spot = listOf(cue.text.toString(), cue.position, cue.line, cue.positionAnchor, cue.lineAnchor)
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
