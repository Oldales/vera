package com.notdxbi.dxbi.tv.playback

import android.text.SpannableStringBuilder
import android.text.Spanned
import androidx.annotation.OptIn
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.text.Cue
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.Consumer
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.DefaultSubtitleParserFactory
import androidx.media3.extractor.text.SubtitleParser
import java.net.URLDecoder
import java.nio.charset.Charset
import java.util.Locale

/**
 * Vera: Media3's [androidx.media3.extractor.text.ssa.SsaParser] does not render ASS/SSA vector
 * drawing commands (`{\p1}m 0 0 l 100 0 ...{\p0}`); it strips `{...}` override blocks and displays
 * the raw path coordinates as literal text across the screen.
 *
 * We filter drawings at two layers:
 * 1. Before [SubtitleParser.parse] runs on `text/x-ssa` inputs (both embedded MKV tracks and
 *    external `.ass`/`.ssa` files), stripping every `\p[1-9]` drawing span up to `\p0` or EOL.
 * 2. On emitted [Cue] / [CueGroup] objects, dropping raw ASS vector-path lines (catching converted
 *    `.srt`/`.vtt` files that already lost their `{\p1}` tags as well as any fallback path).
 */
@OptIn(UnstableApi::class)
object VeraSubtitleClean {
    /** Sentinel MIME for sideloaded subtitles whose URL carries no recognized extension. */
    const val MIME_AUTO = "application/x-vera-subtitle-auto"

    private val TEXT_MIMES = setOf(
        MimeTypes.APPLICATION_SUBRIP,
        MimeTypes.TEXT_VTT,
        MimeTypes.TEXT_SSA,
        MimeTypes.APPLICATION_TTML,
    )
    private val DRAW_TAG = Regex("""\\p(\d+)(?![a-zA-Z0-9])""", RegexOption.IGNORE_CASE)
    private val DRAW_LINE = Regex(
        """^\s*[mn]\s+-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?(?:\s+(?:[mnlbspc]|-?\d+(?:\.\d+)?)){2,}\s*$""",
        RegexOption.IGNORE_CASE,
    )
    private val TOKEN_RE = Regex("""\S+""")
    private val ASS_HEADER_RE = Regex("""(?:^|\r?\n)\s*(?:\[Script Info\]|\[V4\+? Styles\]|Dialogue:\s*\d,)""", RegexOption.IGNORE_CASE)
    private val TTML_ROOT_RE = Regex("""<(?:[\w-]+:)?tt[\s>]""", RegexOption.IGNORE_CASE)
    private val XML_ENCODING_RE = Regex("""^(<\?xml\b[^>]*?\bencoding\s*=\s*)(["'])([^"']+)\2""", RegexOption.IGNORE_CASE)
    private val SRT_TIMING_RE = Regex("""\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{3}""")

    private val LANGUAGE_CHARSETS = mapOf(
        // Cyrillic -> Windows-1251
        "ru" to "windows-1251", "rus" to "windows-1251",
        "uk" to "windows-1251", "ukr" to "windows-1251",
        "bg" to "windows-1251", "bul" to "windows-1251",
        "sr" to "windows-1251", "srp" to "windows-1251",
        "mk" to "windows-1251", "mkd" to "windows-1251", "mac" to "windows-1251",
        "be" to "windows-1251", "bel" to "windows-1251",
        // Central European -> Windows-1250
        "pl" to "windows-1250", "pol" to "windows-1250",
        "cs" to "windows-1250", "ces" to "windows-1250", "cze" to "windows-1250",
        "sk" to "windows-1250", "slk" to "windows-1250", "slo" to "windows-1250",
        "hu" to "windows-1250", "hun" to "windows-1250",
        "ro" to "windows-1250", "ron" to "windows-1250", "rum" to "windows-1250",
        "hr" to "windows-1250", "hrv" to "windows-1250",
        "sl" to "windows-1250", "slv" to "windows-1250",
        // Greek, Turkish, Hebrew, Arabic, Vietnamese
        "el" to "windows-1253", "ell" to "windows-1253", "gre" to "windows-1253",
        "tr" to "windows-1254", "tur" to "windows-1254",
        "he" to "windows-1255", "heb" to "windows-1255", "iw" to "windows-1255",
        "ar" to "windows-1256", "ara" to "windows-1256",
        "vi" to "windows-1258", "vie" to "windows-1258",
    )

    /**
     * Pure-JVM MIME classifier for sideloaded subtitle URLs. Known extensions map directly;
     * unknown/extensionless URLs return [MIME_AUTO] so [parserFactory] sniffs the downloaded bytes.
     */
    fun subtitleMime(url: String): String {
        val noFrag = url.trim().substringBefore('#')
        val path = noFrag.substringBefore('?')
        val lastSeg = path.substringAfterLast('/')
        val decoded = try {
            URLDecoder.decode(lastSeg.replace("+", "%2B"), "UTF-8")
        } catch (_: Exception) {
            lastSeg
        }.lowercase(Locale.US)
        return when {
            decoded.endsWith(".vtt") -> MimeTypes.TEXT_VTT
            decoded.endsWith(".ass") || decoded.endsWith(".ssa") -> MimeTypes.TEXT_SSA
            decoded.endsWith(".ttml") || decoded.endsWith(".dfxp") -> MimeTypes.APPLICATION_TTML
            decoded.endsWith(".srt") -> MimeTypes.APPLICATION_SUBRIP
            else -> MIME_AUTO
        }
    }

    /** Sniffs the subtitle MIME type from decoded text content. */
    fun sniffMimeType(text: String): String {
        val trimmed = text.trimStart('\uFEFF', ' ', '\t', '\r', '\n')
        if (trimmed.isEmpty()) return MimeTypes.APPLICATION_SUBRIP
        if (trimmed.startsWith("WEBVTT")) {
            val next = trimmed.getOrNull(6)
            if (next == null || next == ' ' || next == '\t' || next == '\r' || next == '\n') {
                return MimeTypes.TEXT_VTT
            }
        }
        val head2k = trimmed.take(2048)
        if (ASS_HEADER_RE.containsMatchIn(head2k)) return MimeTypes.TEXT_SSA
        if ((trimmed.startsWith("<?xml", ignoreCase = true) && TTML_ROOT_RE.containsMatchIn(head2k)) ||
            Regex("""^<(?:[\w-]+:)?tt[\s>]""", RegexOption.IGNORE_CASE).containsMatchIn(head2k)
        ) {
            return MimeTypes.APPLICATION_TTML
        }
        if (SRT_TIMING_RE.containsMatchIn(trimmed.take(4096))) return MimeTypes.APPLICATION_SUBRIP
        return MimeTypes.APPLICATION_SUBRIP
    }

    /**
     * Strips ASS/SSA vector drawing spans (`{\p1}...{\p0}` through EOL) from raw ASS/SSA text
     * (whole files or single Matroska `Dialogue` packets), leaving normal dialogue and non-drawing
     * override tags such as `\pos(...)` and `\pbo(...)` intact.
     */
    fun stripAssDrawings(text: String): String {
        if (text.length < 4 || !text.contains("\\p", ignoreCase = true)) return text
        val out = StringBuilder(text.length)
        var i = 0
        var drawing = false
        val n = text.length
        while (i < n) {
            val ch = text[i]
            if (ch == '\n' || ch == '\r') {
                drawing = false
                out.append(ch)
                i++
                continue
            }
            if (ch == '{') {
                val close = text.indexOf('}', i + 1)
                if (close > i) {
                    val block = text.substring(i, close + 1)
                    val matches = DRAW_TAG.findAll(block).toList()
                    if (matches.isEmpty()) {
                        out.append(block)
                    } else {
                        val lastScale = matches.last().groupValues[1].toIntOrNull() ?: 0
                        val cleanedBlock = DRAW_TAG.replace(block, "")
                        drawing = lastScale > 0
                        if (cleanedBlock != "{}") out.append(cleanedBlock)
                    }
                    i = close + 1
                    continue
                }
            }
            if (!drawing) out.append(ch)
            i++
        }
        return out.toString()
    }

    /**
     * True when [line] is a raw ASS vector drawing command sequence (e.g. `m 0 0 l 420 0 420 50 0 50`)
     * rather than human dialogue: starts with `m x y` or `n x y`, contains only ASS drawing commands and
     * numeric coordinates, has at least one subsequent drawing operator, and at least 4 numbers.
     */
    fun isAssDrawingLine(line: String): Boolean {
        val trimmed = line.trim()
        if (trimmed.length < 9 || !DRAW_LINE.matches(trimmed)) return false
        var opsAfterInitialM = 0
        var numbers = 0
        var first = true
        for (m in TOKEN_RE.findAll(trimmed)) {
            val tok = m.value
            if (first) {
                first = false
                continue
            }
            if (tok.length == 1 && tok[0].lowercaseChar() in "mnlbspc") {
                opsAfterInitialM++
            } else {
                numbers++
            }
        }
        return opsAfterInitialM >= 1 && numbers >= 4
    }

    /**
     * Cleans ASS vector drawing lines out of [text]. Returns `null` if the entire text was drawing
     * commands (or blank after stripping), or the original [text] instance when nothing changed.
     */
    fun cleanCueText(text: CharSequence): CharSequence? {
        val raw = text.toString()
        if (raw.isBlank()) return null
        val lines = Regex("""[^\r\n]+""").findAll(raw).toList()
        val kept = lines.filterNot { isAssDrawingLine(it.value) }
        if (kept.size == lines.size) return text
        val start = kept.indexOfFirst { it.value.isNotBlank() }
        if (start < 0) return null
        val end = kept.indexOfLast { it.value.isNotBlank() }
        val retained = kept.subList(start, end + 1)
        val result: Appendable = if (text is Spanned) SpannableStringBuilder() else StringBuilder()
        for ((index, line) in retained.withIndex()) {
            if (index > 0) {
                val previous = retained[index - 1]
                // Preserve blank lines between adjacent dialogue lines, even when other lines were removed.
                val gap = raw.substring(previous.range.last + 1, line.range.first)
                result.append(if (gap.all { it == '\r' || it == '\n' }) gap else "\n")
            }
            result.append(text, line.range.first, line.range.last + 1)
        }
        return if (result is SpannableStringBuilder) result else result.toString()
    }

    fun cleanCues(cues: List<Cue>): List<Cue> {
        if (cues.isEmpty()) return cues
        var changed = false
        val out = ArrayList<Cue>(cues.size)
        for (cue in cues) {
            val t = cue.text
            if (t == null) {
                out += cue
                continue
            }
            val cleaned = cleanCueText(t)
            when {
                cleaned == null -> changed = true
                cleaned === t -> out += cue
                else -> {
                    changed = true
                    out += cue.buildUpon().setText(cleaned).build()
                }
            }
        }
        return if (changed) out else cues
    }

    fun cleanCueGroup(group: CueGroup): CueGroup {
        val cleaned = cleanCues(group.cues)
        return if (cleaned === group.cues) group else CueGroup(cleaned, group.presentationTimeUs)
    }

    /**
     * Returns a [SubtitleParser.Factory] wrapping [delegate] that:
     * - sniffs unknown-extension sideloaded subtitles marked with [MIME_AUTO] from their bytes;
     * - transcodes non-UTF-8 text subtitles (BOM-less UTF-16, Windows-1252, Windows-1251, …) to UTF-8;
     * - strips ASS/SSA vector drawing commands before parsing `text/x-ssa` tracks and cleans emitted cues;
     * - with [signs], keeps each sign's own look in front of its words ([VeraSubtitleSigns]), for a player that takes it
     *   off again. Without, the words come as they are;
     * - with [lines] too, passes the signs and shapes on to libass ([VeraSignLines]).
     */
    fun parserFactory(
        delegate: SubtitleParser.Factory = DefaultSubtitleParserFactory(),
        signs: Boolean = false,
        lines: VeraSignLines? = null,
    ): SubtitleParser.Factory =
        object : SubtitleParser.Factory {
            override fun supportsFormat(format: Format): Boolean =
                format.sampleMimeType == MIME_AUTO || delegate.supportsFormat(format)

            override fun getCueReplacementBehavior(format: Format): Int =
                if (format.sampleMimeType == MIME_AUTO) Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
                else delegate.getCueReplacementBehavior(format)

            override fun create(format: Format): SubtitleParser {
                if (format.sampleMimeType == MIME_AUTO) {
                    return createAutoSniffParser(format, delegate, signs, lines)
                }
                val base = delegate.create(format)
                val mime = format.sampleMimeType
                val isSsa = mime == MimeTypes.TEXT_SSA
                val isText = mime in TEXT_MIMES
                // (a video file says its lines' columns and its head apart from the lines)
                val head = if (signs && isSsa) format.initializationData.map { String(it, Charsets.UTF_8) } else emptyList()
                val looks = if (head.size > 1) VeraSubtitleSigns.of(head[1], head[0]) else null
                val replaceMode = base.cueReplacementBehavior == Format.CUE_REPLACEMENT_BEHAVIOR_REPLACE
                return object : SubtitleParser {
                    override fun getCueReplacementBehavior(): Int = base.cueReplacementBehavior
                    override fun reset() = base.reset()
                    override fun parse(
                        data: ByteArray,
                        offset: Int,
                        length: Int,
                        outputOptions: SubtitleParser.OutputOptions,
                        output: Consumer<CuesWithTiming>,
                    ) {
                        val filteredOutput = filterOutput(output, replaceMode)
                        if (!isText || length == 0) {
                            base.parse(data, offset, length, outputOptions, filteredOutput)
                            return
                        }
                        val detected = detectEncoding(data, offset, length, format.language)
                        if (!isSsa) {
                            if (detected.charset == Charsets.UTF_8) {
                                base.parse(data, offset, length, outputOptions, filteredOutput)
                                return
                            }
                            val rawText = String(data, offset + detected.bomLen, length - detected.bomLen, detected.charset)
                            val text = if (mime == MimeTypes.APPLICATION_TTML) rewriteXmlEncodingToUtf8(rawText) else rawText
                            val utf8 = text.toByteArray(Charsets.UTF_8)
                            base.parse(utf8, 0, utf8.size, outputOptions, filteredOutput)
                            return
                        }
                        if (length < 4) {
                            base.parse(data, offset, length, outputOptions, filteredOutput)
                            return
                        }
                        if (signs) {
                            val raw = VeraSignLines.clean(String(data, offset + detected.bomLen, length - detected.bomLen, detected.charset))
                            val whole = looks ?: VeraSubtitleSigns.of(raw)
                            val text = stripAssDrawings(raw)
                            fun parse(to: Consumer<CuesWithTiming>) {
                                val utf8 = whole.mark(text).toByteArray(Charsets.UTF_8)
                                base.parse(utf8, 0, utf8.size, outputOptions, filterOutput(to, replaceMode))
                            }
                            if (looks != null && lines != null) withLine(raw, looks, output, ::parse) else parse(withFile(raw, whole, lines, output))
                            return
                        }
                        if (detected.charset == Charsets.UTF_8 &&
                            !containsAsciiDrawTag(data, offset + detected.bomLen, length - detected.bomLen)
                        ) {
                            base.parse(data, offset, length, outputOptions, filteredOutput)
                            return
                        }
                        val text = String(data, offset + detected.bomLen, length - detected.bomLen, detected.charset)
                        val cleanedText = stripAssDrawings(text)
                        // Preserve UTF-16 BOM encoding for explicit TEXT_SSA inputs with BOM (Media3 supports it natively).
                        if (detected.hasBom && (detected.charset == Charsets.UTF_16LE || detected.charset == Charsets.UTF_16BE)) {
                            if (cleanedText === text || cleanedText == text) {
                                base.parse(data, offset, length, outputOptions, filteredOutput)
                                return
                            }
                            val encoded = cleanedText.toByteArray(detected.charset)
                            val bytes = ByteArray(detected.bomLen + encoded.size).also {
                                System.arraycopy(data, offset, it, 0, detected.bomLen)
                                System.arraycopy(encoded, 0, it, detected.bomLen, encoded.size)
                            }
                            base.parse(bytes, 0, bytes.size, outputOptions, filteredOutput)
                            return
                        }
                        if (detected.charset == Charsets.UTF_8 && (cleanedText === text || cleanedText == text)) {
                            base.parse(data, offset, length, outputOptions, filteredOutput)
                            return
                        }
                        val utf8 = cleanedText.toByteArray(Charsets.UTF_8)
                        base.parse(utf8, 0, utf8.size, outputOptions, filteredOutput)
                    }
                }
            }
        }

    /** [parse]s one line of a video file; one for libass travels behind what comes out ([VeraSignLines]) */
    private fun withLine(raw: String, looks: VeraSubtitleSigns, output: Consumer<CuesWithTiming>, parse: (Consumer<CuesWithTiming>) -> Unit) {
        val line = looks.drawn(raw) ?: return parse(output)
        var sent = false
        parse { cwt ->
            val first = cwt.cues.firstOrNull { it.text != null }
            if (sent || first == null) return@parse output.accept(cwt)
            sent = true
            output.accept(CuesWithTiming(cwt.cues.map {
                if (it === first) it.buildUpon().setText(VeraSignLines.behind(it.text.toString(), line)).build() else it
            }, cwt.startTimeUs, cwt.durationUs))
        }
        // (a shape has no words of its own, and neither has a sign that isn't seen from the start)
        val length = looks.length(raw)
        if (!sent && length > 0) output.accept(CuesWithTiming(listOf(Cue.Builder().setText(VeraSignLines.behind("", line)).build()), 0, length * 1000))
    }

    /** A whole file's lines for libass go apart; every subtitle that comes out says which file it's from */
    private fun withFile(raw: String, looks: VeraSubtitleSigns, lines: VeraSignLines?, output: Consumer<CuesWithTiming>): Consumer<CuesWithTiming> {
        val file = (lines ?: return output).keep(looks.drawnOnly(raw) ?: return output)
        return Consumer { cwt ->
            output.accept(CuesWithTiming(cwt.cues.map { cue ->
                cue.text?.let { cue.buildUpon().setText(VeraSignLines.behind(it.toString(), file)).build() } ?: cue
            }, cwt.startTimeUs, cwt.durationUs))
        }
    }

    private fun createAutoSniffParser(format: Format, delegate: SubtitleParser.Factory, signs: Boolean, lines: VeraSignLines?): SubtitleParser {
        val parsers = HashMap<String, SubtitleParser>(2)
        return object : SubtitleParser {
            override fun getCueReplacementBehavior(): Int = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
            override fun reset() {
                parsers.values.forEach { it.reset() }
            }
            override fun parse(
                data: ByteArray,
                offset: Int,
                length: Int,
                outputOptions: SubtitleParser.OutputOptions,
                output: Consumer<CuesWithTiming>,
            ) {
                if (length <= 0) return
                val detected = detectEncoding(data, offset, length, format.language)
                val rawText = VeraSignLines.clean(String(data, offset + detected.bomLen, length - detected.bomLen, detected.charset))
                val sniffedMime = sniffMimeType(rawText)
                val target = parsers.getOrPut(sniffedMime) {
                    delegate.create(format.buildUpon().setSampleMimeType(sniffedMime).build())
                }
                val replaceMode = target.cueReplacementBehavior == Format.CUE_REPLACEMENT_BEHAVIOR_REPLACE
                var to = output
                val finalText = when (sniffedMime) {
                    MimeTypes.TEXT_SSA -> stripAssDrawings(rawText).let {
                        if (!signs) return@let it
                        val whole = VeraSubtitleSigns.of(rawText)
                        to = withFile(rawText, whole, lines, output)
                        whole.mark(it)
                    }
                    MimeTypes.APPLICATION_TTML -> rewriteXmlEncodingToUtf8(rawText)
                    else -> rawText
                }
                val utf8 = finalText.toByteArray(Charsets.UTF_8)
                target.parse(utf8, 0, utf8.size, outputOptions, filterOutput(to, replaceMode))
            }
        }
    }

    private fun rewriteXmlEncodingToUtf8(text: String): String {
        val trimmed = text.trimStart('\uFEFF', ' ', '\t', '\r', '\n')
        if (!trimmed.startsWith("<?xml", ignoreCase = true)) return text
        val leadLen = text.length - trimmed.length
        val updated = XML_ENCODING_RE.replace(trimmed) { m -> "${m.groupValues[1]}${m.groupValues[2]}UTF-8${m.groupValues[2]}" }
        return if (updated === trimmed) text else text.substring(0, leadLen) + updated
    }

    private fun filterOutput(output: Consumer<CuesWithTiming>, replaceMode: Boolean): Consumer<CuesWithTiming> =
        Consumer { cwt ->
            val cleaned = cleanCues(cwt.cues)
            if (cleaned === cwt.cues) {
                output.accept(cwt)
            } else if (cleaned.isNotEmpty() || cwt.cues.isEmpty() || replaceMode) {
                output.accept(CuesWithTiming(cleaned, cwt.startTimeUs, cwt.durationUs))
            }
        }

    internal data class DetectedEncoding(val charset: Charset, val bomLen: Int, val hasBom: Boolean)

    /**
     * Pure-JVM subtitle encoding detector:
     * 1. Explicit BOM (UTF-8 / UTF-16LE / UTF-16BE) wins.
     * 2. BOM-less UTF-16LE / UTF-16BE heuristic (checked before UTF-8 because NUL is valid UTF-8).
     * 3. Strict RFC 3629 UTF-8 validation.
     * 4. Legacy single-byte detection: statistical Cyrillic (Windows-1251) vs language hint vs Windows-1252.
     */
    internal fun detectEncoding(data: ByteArray, offset: Int, length: Int, language: String? = null): DetectedEncoding {
        if (length >= 3 && data[offset] == 0xEF.toByte() && data[offset + 1] == 0xBB.toByte() && data[offset + 2] == 0xBF.toByte()) {
            return DetectedEncoding(Charsets.UTF_8, 3, hasBom = true)
        }
        if (length >= 2 && data[offset] == 0xFF.toByte() && data[offset + 1] == 0xFE.toByte() &&
            !(length >= 4 && data[offset + 2] == 0.toByte() && data[offset + 3] == 0.toByte())
        ) {
            return DetectedEncoding(Charsets.UTF_16LE, 2, hasBom = true)
        }
        if (length >= 2 && data[offset] == 0xFE.toByte() && data[offset + 1] == 0xFF.toByte()) {
            return DetectedEncoding(Charsets.UTF_16BE, 2, hasBom = true)
        }
        detectBomlessUtf16(data, offset, length)?.let { return DetectedEncoding(it, 0, hasBom = false) }
        detectDeclaredXmlCharset(data, offset, length)?.let { return DetectedEncoding(it, 0, hasBom = false) }
        if (isValidUtf8(data, offset, length)) {
            return DetectedEncoding(Charsets.UTF_8, 0, hasBom = false)
        }
        val legacy = detectLegacySingleByte(data, offset, length, language)
        return DetectedEncoding(legacy, 0, hasBom = false)
    }

    private fun detectDeclaredXmlCharset(data: ByteArray, offset: Int, length: Int): Charset? {
        val sampleLen = minOf(length, 256)
        if (sampleLen < 12) return null
        val head = String(data, offset, sampleLen, Charsets.ISO_8859_1).trimStart(' ', '\t', '\r', '\n')
        if (!head.startsWith("<?xml", ignoreCase = true)) return null
        val declared = XML_ENCODING_RE.find(head)?.groupValues?.getOrNull(3)?.trim() ?: return null
        if (declared.equals("UTF-8", ignoreCase = true) || declared.equals("UTF8", ignoreCase = true)) {
            return if (isValidUtf8(data, offset, length)) Charsets.UTF_8 else null
        }
        return runCatching { if (Charset.isSupported(declared)) Charset.forName(declared) else null }.getOrNull()
    }

    private fun detectBomlessUtf16(data: ByteArray, offset: Int, length: Int): Charset? {
        if (length < 4 || (length and 1) != 0) return null
        val pairs = minOf(length / 2, 512)
        var evenZero = 0
        var oddZero = 0
        var leAsciiPrintable = 0
        var beAsciiPrintable = 0
        for (p in 0 until pairs) {
            val b0 = data[offset + p * 2].toInt() and 0xFF
            val b1 = data[offset + p * 2 + 1].toInt() and 0xFF
            if (b0 == 0) evenZero++
            if (b1 == 0) oddZero++
            if (b1 == 0 && (b0 in 0x20..0x7E || b0 == 0x09 || b0 == 0x0A || b0 == 0x0D)) leAsciiPrintable++
            if (b0 == 0 && (b1 in 0x20..0x7E || b1 == 0x09 || b1 == 0x0A || b1 == 0x0D)) beAsciiPrintable++
        }
        val minNuls = maxOf(2, (pairs * 3) / 10)
        if (oddZero >= minNuls && oddZero > evenZero * 3 && leAsciiPrintable >= minNuls) return Charsets.UTF_16LE
        if (evenZero >= minNuls && evenZero > oddZero * 3 && beAsciiPrintable >= minNuls) return Charsets.UTF_16BE
        return null
    }

    private fun isValidUtf8(data: ByteArray, offset: Int, length: Int): Boolean {
        var i = offset
        val end = offset + length
        while (i < end) {
            val b0 = data[i].toInt() and 0xFF
            when {
                b0 <= 0x7F -> i++
                b0 in 0xC2..0xDF -> {
                    if (i + 1 >= end) return false
                    val b1 = data[i + 1].toInt() and 0xFF
                    if ((b1 and 0xC0) != 0x80) return false
                    i += 2
                }
                b0 in 0xE0..0xEF -> {
                    if (i + 2 >= end) return false
                    val b1 = data[i + 1].toInt() and 0xFF
                    val b2 = data[i + 2].toInt() and 0xFF
                    if ((b1 and 0xC0) != 0x80 || (b2 and 0xC0) != 0x80) return false
                    if (b0 == 0xE0 && b1 < 0xA0) return false // overlong
                    if (b0 == 0xED && b1 >= 0xA0) return false // UTF-16 surrogate
                    i += 3
                }
                b0 in 0xF0..0xF4 -> {
                    if (i + 3 >= end) return false
                    val b1 = data[i + 1].toInt() and 0xFF
                    val b2 = data[i + 2].toInt() and 0xFF
                    val b3 = data[i + 3].toInt() and 0xFF
                    if ((b1 and 0xC0) != 0x80 || (b2 and 0xC0) != 0x80 || (b3 and 0xC0) != 0x80) return false
                    if (b0 == 0xF0 && b1 < 0x90) return false // overlong
                    if (b0 == 0xF4 && b1 > 0x8F) return false // > U+10FFFF
                    i += 4
                }
                else -> return false
            }
        }
        return true
    }

    private fun detectLegacySingleByte(data: ByteArray, offset: Int, length: Int, language: String?): Charset {
        val langKey = language?.trim()?.lowercase(Locale.US)?.substringBefore('-')?.substringBefore('_')
        val langCharsetName = langKey?.let { LANGUAGE_CHARSETS[it] }

        // Statistical check for Windows-1251 Cyrillic (long runs of 0xC0..0xFF letters)
        var highLetterBytes = 0
        var run2PlusBytes = 0
        var run3PlusBytes = 0
        var win1252Punct = 0
        var curRun = 0
        val end = offset + minOf(length, 16_384)
        for (i in offset until end) {
            val b = data[i].toInt() and 0xFF
            val isCyrByte = b in 0xC0..0xFF || b == 0xA8 || b == 0xB8
            if (isCyrByte) {
                highLetterBytes++
                curRun++
            } else {
                if (curRun >= 2) run2PlusBytes += curRun
                if (curRun >= 3) run3PlusBytes += curRun
                curRun = 0
                if (b == 0x80 || b == 0x85 || b in 0x91..0x97 || b == 0x9C) win1252Punct++
            }
        }
        if (curRun >= 2) run2PlusBytes += curRun
        if (curRun >= 3) run3PlusBytes += curRun

        val looksCyrillic = highLetterBytes >= 4 && (
            run3PlusBytes * 2 >= highLetterBytes ||
                (run2PlusBytes * 10 >= highLetterBytes * 7 && win1252Punct == 0)
            )
        if (langCharsetName != null) {
            if (langCharsetName == "windows-1251" || !looksCyrillic) {
                return charsetOrFallback(langCharsetName)
            }
        }
        if (looksCyrillic) return charsetOrFallback("windows-1251")
        return charsetOrFallback("windows-1252")
    }

    private fun charsetOrFallback(name: String): Charset =
        runCatching { Charset.forName(name) }.getOrDefault(Charsets.ISO_8859_1)

    private fun containsAsciiDrawTag(data: ByteArray, offset: Int, length: Int): Boolean {
        val end = offset + length - 2
        var i = offset
        while (i < end) {
            if (data[i] == '\\'.code.toByte()) {
                val p = data[i + 1].toInt()
                val d = data[i + 2].toInt()
                if ((p == 'p'.code || p == 'P'.code) && d in '0'.code..'9'.code) return true
            }
            i++
        }
        return false
    }
}
