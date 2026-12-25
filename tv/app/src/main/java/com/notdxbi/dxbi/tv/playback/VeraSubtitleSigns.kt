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
 * Lines nobody is meant to see (no size, or fully see-through) lose their words here: fansubs keep notes in such lines.
 */
@OptIn(UnstableApi::class)
class VeraSubtitleSigns private constructor(
    private val playResY: Float,
    private val hasPlayRes: Boolean,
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
    )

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
        return when {
            look == null -> line.substring(0, at) + words.takeLastWhile { it == '\n' || it == '\r' }
            hasPlayRes && PLACED.containsMatchIn(words) -> line.substring(0, at) + write(look) + words
            else -> line
        }
    }

    /** The look of a line's first words; null when it can't be seen */
    private fun lookOf(style: Style, words: String): SignLook? {
        var s = style
        // (what a line turns into over time isn't followed, but one that fades in this way does show)
        val fades = CHANGES.findAll(words).any { ALPHA.containsMatchIn(it.value) }
        var at = 0
        while (at < words.length && words[at] == '{') {
            val end = words.indexOf('}', at)
            if (end < 0) break
            for (m in TAGS.findAll(CHANGES.replace(words.substring(at + 1, end), ""))) {
                val number = m.groupValues[2].toFloatOrNull() ?: 0f
                val hex = m.groupValues[4].toLongOrNull(16) ?: 0L
                s = when (m.groupValues[1] + m.groupValues[3]) {
                    // (+2 and -1 are tenths of what it was)
                    "fs" -> s.copy(size = if (m.groupValues[2][0].isDigit()) number else s.size * (1 + number / 10))
                    "fscx" -> s.copy(scaleX = number)
                    "fscy" -> s.copy(scaleY = number)
                    "bord" -> s.copy(border = number)
                    // (\b700 is a weight)
                    "b" -> s.copy(bold = number == 1f || number >= 600f)
                    "i" -> s.copy(italic = number == 1f)
                    "c", "1c" -> s.copy(fill = s.fill and ALPHA_BITS or (hex and COLOR_BITS))
                    "3c" -> s.copy(outline = s.outline and ALPHA_BITS or (hex and COLOR_BITS))
                    "1a" -> s.copy(fill = s.fill and COLOR_BITS or (hex and 0xFF shl 24))
                    "3a" -> s.copy(outline = s.outline and COLOR_BITS or (hex and 0xFF shl 24))
                    "alpha" -> s.copy(
                        fill = s.fill and COLOR_BITS or (hex and 0xFF shl 24),
                        outline = s.outline and COLOR_BITS or (hex and 0xFF shl 24),
                    )
                    else -> styles[key(m.groupValues[5])] ?: style // \r
                }
            }
            at = end + 1
        }
        if (s.size <= 0f || s.scaleX <= 0f || s.scaleY <= 0f) return null
        if (fades) s = s.copy(fill = s.fill and COLOR_BITS, outline = s.outline and COLOR_BITS)
        val seen = argb(s.fill) ushr 24 > SEEN || (s.border > 0f && argb(s.outline) ushr 24 > SEEN)
        if (!seen) return null
        return SignLook(
            size = s.size * s.scaleY / 100f / playResY,
            stretch = s.scaleX / s.scaleY,
            color = argb(s.fill),
            outline = argb(s.outline),
            border = s.border / playResY,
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

        private val PLACED = Regex("""\{[^}]*\\(?:pos|move)\s*\([^}]*\}""")
        private val CHANGES = Regex("""\\t\s*\((?:[^()]|\([^()]*\))*\)?""")
        private val ALPHA = Regex("""\\(?:alpha|1a)""")
        private val TAGS = Regex("""\\(?:(fscx|fscy|fs|bord|b|i)([+-]?\d+(?:\.\d+)?)|(1c|3c|c|alpha|1a|3a)&H([0-9a-fA-F]+)&?|r([^\\]*))""")
        private val OVERRIDES = Regex("""\{[^}]*\}""")
        private val SPACES = Regex("""\\[Nnh]|\s""")
        private val HEADER_LINE = Regex("""^\s*(PlayResX|PlayResY|Format|Style)\s*:(.*)$""", RegexOption.IGNORE_CASE)

        private fun visible(words: String) = SPACES.replace(OVERRIDES.replace(words, ""), "")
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
                    "playresx" -> resX = value.trim().toFloatOrNull()
                    "playresy" -> resY = value.trim().toFloatOrNull()
                    // (the styles' columns come first in the file, then the lines')
                    "format" -> columns(value).let { if ("text" in it) events = it else columns = it }
                    "style" -> {
                        val row = value.split(',')
                        fun get(name: String) = columns.indexOf(name).let { row.getOrNull(it)?.trim() }
                        fun yes(name: String) = get(name)?.toIntOrNull().let { it != null && it != 0 }
                        val d = Style()
                        // (files made of several others name a style twice: the last one counts)
                        styles[key(get("name") ?: continue)] = Style(
                            size = get("fontsize")?.toFloatOrNull() ?: d.size,
                            scaleX = get("scalex")?.toFloatOrNull() ?: d.scaleX,
                            scaleY = get("scaley")?.toFloatOrNull() ?: d.scaleY,
                            fill = color(get("primarycolour").orEmpty(), d.fill),
                            outline = color(get("outlinecolour").orEmpty(), d.outline),
                            border = get("outline")?.toFloatOrNull() ?: d.border,
                            box = get("borderstyle") == "3",
                            bold = yes("bold"),
                            italic = yes("italic"),
                        )
                    }
                }
            }
            return VeraSubtitleSigns(
                playResY = resY?.takeIf { it > 0 } ?: 288f,
                hasPlayRes = (resX ?: 0f) > 0 && (resY ?: 0f) > 0,
                styles = styles,
                events = Columns(format?.substringAfter(':')?.let(::columns) ?: events.orEmpty()),
            )
        }

        private fun write(l: SignLook) = buildString {
            append(OPEN)
            append(listOf(l.size, l.stretch, l.color, l.outline, l.border, l.box, l.bold, l.italic).joinToString(";"))
            append(CLOSE)
        }

        /** [cue] as the file has it, and its look when it's a sign */
        fun read(cue: Cue): Pair<Cue, SignLook?> {
            val text = cue.text ?: return cue to null
            if (text.isEmpty() || text[0] != OPEN) return cue to null
            val end = text.indexOf(CLOSE)
            if (end < 0) return cue to null
            val f = text.substring(1, end).split(';')
            val look = SignLook(
                f[0].toFloat(), f[1].toFloat(), f[2].toInt(), f[3].toInt(), f[4].toFloat(),
                f[5].toBoolean(), f[6].toBoolean(), f[7].toBoolean(),
            )
            return cue.buildUpon().setText(text.subSequence(end + 1, text.length)).build() to look
        }
    }
}
