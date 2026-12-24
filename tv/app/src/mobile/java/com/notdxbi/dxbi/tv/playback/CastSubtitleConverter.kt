package com.notdxbi.dxbi.tv.playback

import android.graphics.Typeface
import android.text.Spanned
import android.text.style.StyleSpan
import android.text.style.UnderlineSpan
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.text.Cue
import androidx.media3.common.util.Consumer
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.DefaultSubtitleParserFactory
import androidx.media3.extractor.text.SubtitleParser
import java.util.Locale

/** Result of parsing subtitle bytes for Chromecast conversion. Never throws on broken input. */
sealed interface CastSubtitleResult {
    /** Parsed at least one cue; [error] is non-null if the parser failed partway through (e.g. truncated file). */
    data class Parsed(
        val cues: List<CastCue>,
        val mimeType: String,
        val error: Exception? = null,
    ) : CastSubtitleResult

    /** Input was empty or a recognized format with zero cues; [error] distinguishes a parser failure from an empty file. */
    data class NoCues(
        val mimeType: String?,
        val error: Exception? = null,
    ) : CastSubtitleResult

    /** Non-empty input whose content did not match WebVTT, ASS/SSA, TTML, or SRT. */
    data class UnknownFormat(
        val mimeHint: String? = null,
        val urlHint: String? = null,
    ) : CastSubtitleResult
}

/**
 * Parses `.srt`, `.ass`/`.ssa`, `.ttml`, and `.vtt` bytes into [CastCue]s through Media3 wrapped
 * in [VeraSubtitleClean.parserFactory], reusing the phone player's charset detection and ASS
 * vector-drawing cleanup. Content sniffing wins over [mimeHint] and [urlHint].
 */
@OptIn(UnstableApi::class)
object CastSubtitleConverter {
    private const val SNIFF_MAX_BYTES = 16_384
    private const val XML_PROLOG_SCAN_LIMIT = 4_096
    private const val TOP_LINE_FRACTION_THRESHOLD = 0.35f
    /** (WebVTT counts its lines from the top, and about 18 fit) */
    private const val TOP_LINE_NUMBERS = 6f

    private val ASS_MARKER_RE = Regex(
        """(?:^|\r?\n)[ \t]*(?:\[Script Info\]|\[V4\+? Styles\]|\[Events\][ \t]*\r?\n[ \t]*(?:Format:|Dialogue:|Comment:)|Dialogue:[ \t]*\d+,)""",
        RegexOption.IGNORE_CASE,
    )
    private val TTML_ROOT_START_RE = Regex("""^<(?:[\w-]+:)?tt(?:[\s>/]|$)""", RegexOption.IGNORE_CASE)
    private val SRT_TIMING_LINE_RE = Regex(
        """(?:^|\r?\n)[ \t]*\d+:\d{2}(?::\d{2})?(?:[,.]\d{1,3})?[ \t]*-->[ \t]*\d+:\d{2}(?::\d{2})?(?:[,.]\d{1,3})?(?:[ \t][^\r\n]*)?(?=\r?\n|$)""",
    )

    /** Parses [bytes] into timed [CastCue]s via Media3 + [VeraSubtitleClean.parserFactory]. Never throws. */
    fun parse(
        bytes: ByteArray,
        mimeHint: String? = null,
        urlHint: String? = null,
        language: String? = null,
    ): CastSubtitleResult = parseWithDelegate(
        bytes = bytes,
        mimeHint = mimeHint,
        urlHint = urlHint,
        language = language,
        delegate = DefaultSubtitleParserFactory(),
    )

    /**
     * Sniffs the subtitle MIME type from [bytes] content via [VeraSubtitleClean.detectEncoding].
     * Returns `null` for non-empty unrecognized content, or the hinted MIME when [bytes] is empty/blank.
     */
    fun detectMimeType(
        bytes: ByteArray,
        mimeHint: String? = null,
        urlHint: String? = null,
        language: String? = null,
    ): String? {
        val hintMime = resolveHintMime(mimeHint, urlHint)
        if (bytes.isEmpty()) return hintMime
        val sample = decodeSniffPrefix(bytes, VeraSubtitleClean.detectEncoding(bytes, 0, bytes.size, language))
        return if (sample.isEmpty()) hintMime else detectContentMime(sample)
    }

    internal fun parseWithDelegate(
        bytes: ByteArray,
        mimeHint: String? = null,
        urlHint: String? = null,
        language: String? = null,
        delegate: SubtitleParser.Factory,
    ): CastSubtitleResult {
        val hintMime = resolveHintMime(mimeHint, urlHint)
        if (bytes.isEmpty()) return CastSubtitleResult.NoCues(hintMime)

        val detected = VeraSubtitleClean.detectEncoding(bytes, 0, bytes.size, language)
        val sample = decodeSniffPrefix(bytes, detected)
        if (sample.isEmpty()) return CastSubtitleResult.NoCues(hintMime)

        val contentMime = detectContentMime(sample)
            ?: return CastSubtitleResult.UnknownFormat(mimeHint = mimeHint, urlHint = urlHint)

        val format = Format.Builder().setSampleMimeType(contentMime).build()
        val factory = VeraSubtitleClean.parserFactory(delegate)
        if (!factory.supportsFormat(format)) {
            return CastSubtitleResult.UnknownFormat(mimeHint = mimeHint, urlHint = urlHint)
        }

        // Apply language-hinted legacy charset detection up front so Format.Builder.setLanguage
        // (which calls Android TextUtils.isEmpty) is not required while matching VeraSubtitleClean.
        val needsLanguageTranscode = !language.isNullOrBlank() &&
            detected.charset != Charsets.UTF_8 &&
            detected.charset != Charsets.UTF_16LE &&
            detected.charset != Charsets.UTF_16BE &&
            VeraSubtitleClean.detectEncoding(bytes, 0, bytes.size, null).charset != detected.charset
        val parseBytes = if (needsLanguageTranscode) {
            String(bytes, detected.bomLen, bytes.size - detected.bomLen, detected.charset).toByteArray(Charsets.UTF_8)
        } else {
            bytes
        }

        var parseOffset = 0
        if (needsLanguageTranscode || detected.charset == Charsets.UTF_8) {
            if (!needsLanguageTranscode) parseOffset = detected.bomLen
            if (contentMime == MimeTypes.TEXT_VTT) {
                parseOffset = skipLeadingAsciiWhitespace(parseBytes, parseOffset)
            }
        }
        val parseLength = parseBytes.size - parseOffset
        if (parseLength <= 0) return CastSubtitleResult.NoCues(contentMime)

        val collector = CueCollector()
        var parseError: Exception? = null
        try {
            factory.create(format).parse(
                parseBytes,
                parseOffset,
                parseLength,
                SubtitleParser.OutputOptions.allCues(),
                collector,
            )
        } catch (e: Exception) {
            parseError = e
        }

        val cues = collector.finish()
        return if (cues.isEmpty()) {
            CastSubtitleResult.NoCues(contentMime, error = parseError)
        } else {
            CastSubtitleResult.Parsed(cues, contentMime, error = parseError)
        }
    }

    internal fun resolveHintMime(mimeHint: String?, urlHint: String?): String? {
        normalizeMimeHint(mimeHint)?.let { return it }
        if (!urlHint.isNullOrBlank()) {
            val fromUrl = VeraSubtitleClean.subtitleMime(urlHint)
            if (fromUrl != VeraSubtitleClean.MIME_AUTO) return fromUrl
        }
        return null
    }

    internal fun normalizeMimeHint(mimeHint: String?): String? =
        when (mimeHint?.substringBefore(';')?.trim()?.lowercase(Locale.US)) {
            MimeTypes.TEXT_VTT -> MimeTypes.TEXT_VTT
            MimeTypes.TEXT_SSA, "text/x-ass", "application/x-ssa", "application/x-ass" -> MimeTypes.TEXT_SSA
            MimeTypes.APPLICATION_TTML, "application/ttaf+xml", "text/ttml" -> MimeTypes.APPLICATION_TTML
            MimeTypes.APPLICATION_SUBRIP, "text/srt", "application/srt", "text/x-srt" -> MimeTypes.APPLICATION_SUBRIP
            else -> null
        }

    private fun decodeSniffPrefix(bytes: ByteArray, detected: VeraSubtitleClean.DetectedEncoding): String {
        val start = detected.bomLen
        if (start >= bytes.size) return ""
        val charset = detected.charset
        if (charset == Charsets.UTF_16LE || charset == Charsets.UTF_16BE) {
            var pos = start
            val limit = bytes.size - ((bytes.size - start) and 1)
            val isLe = charset == Charsets.UTF_16LE
            while (pos + 1 < limit) {
                val b0 = bytes[pos].toInt() and 0xFF
                val b1 = bytes[pos + 1].toInt() and 0xFF
                val codeUnit = if (isLe) b0 or (b1 shl 8) else (b0 shl 8) or b1
                if (codeUnit != 0xFEFF && codeUnit != ' '.code && codeUnit != '\t'.code &&
                    codeUnit != '\r'.code && codeUnit != '\n'.code
                ) break
                pos += 2
            }
            val len = minOf(limit - pos, SNIFF_MAX_BYTES) and 1.inv()
            return if (len <= 0) "" else String(bytes, pos, len, charset)
        }

        var pos = skipLeadingAsciiWhitespace(bytes, start)
        while (pos + 2 < bytes.size &&
            bytes[pos] == 0xEF.toByte() && bytes[pos + 1] == 0xBB.toByte() && bytes[pos + 2] == 0xBF.toByte()
        ) {
            pos = skipLeadingAsciiWhitespace(bytes, pos + 3)
        }
        if (pos >= bytes.size) return ""
        var len = minOf(bytes.size - pos, SNIFF_MAX_BYTES)
        if (charset == Charsets.UTF_8 && pos + len < bytes.size) {
            var back = 0
            while (back < 3 && len > 1 && (bytes[pos + len - 1].toInt() and 0xC0) == 0x80) {
                len--
                back++
            }
            if (len > 1 && (bytes[pos + len - 1].toInt() and 0x80) != 0) len--
        }
        return String(bytes, pos, len, charset).trimStart('\uFEFF', ' ', '\t', '\r', '\n')
    }

    private fun skipLeadingAsciiWhitespace(bytes: ByteArray, from: Int): Int {
        var i = from
        while (i < bytes.size) {
            val b = bytes[i].toInt() and 0xFF
            if (b == ' '.code || b == '\t'.code || b == '\r'.code || b == '\n'.code) i++ else break
        }
        return i
    }

    internal fun detectContentMime(trimmedSample: String): String? {
        if (trimmedSample.isEmpty()) return null
        if (trimmedSample.startsWith("WEBVTT")) {
            val next = trimmedSample.getOrNull(6)
            if (next == null || next == ' ' || next == '\t' || next == '\r' || next == '\n') {
                return MimeTypes.TEXT_VTT
            }
        }
        val head = if (trimmedSample.length > 8_192) trimmedSample.substring(0, 8_192) else trimmedSample
        if (ASS_MARKER_RE.containsMatchIn(head)) return MimeTypes.TEXT_SSA
        if (trimmedSample[0] == '<' && startsWithTtmlRoot(trimmedSample)) return MimeTypes.APPLICATION_TTML
        if (SRT_TIMING_LINE_RE.containsMatchIn(head)) return MimeTypes.APPLICATION_SUBRIP
        return null
    }

    private fun startsWithTtmlRoot(text: String): Boolean {
        val limit = minOf(text.length, XML_PROLOG_SCAN_LIMIT)
        var pos = 0
        while (pos < limit) {
            while (pos < limit && text[pos].isWhitespace()) pos++
            if (pos >= limit || text[pos] != '<') return false
            pos = when {
                text.startsWith("<?", pos) -> text.indexOf("?>", pos + 2).takeIf { it in 0 until limit }?.plus(2) ?: return false
                text.startsWith("<!--", pos) -> text.indexOf("-->", pos + 4).takeIf { it in 0 until limit }?.plus(3) ?: return false
                text.startsWith("<!", pos) -> text.indexOf('>', pos + 2).takeIf { it in 0 until limit }?.plus(1) ?: return false
                else -> return TTML_ROOT_START_RE.containsMatchIn(text.substring(pos, minOf(pos + 64, limit)))
            }
        }
        return false
    }

    /**
     * Keeps top vs bottom alignment from Media3's [Cue] and ignores exact x/y coordinates.
     * Checks `line` + `lineType` before `lineAnchor` because Media3's `WebvttSubtitle` assigns
     * `line = -1f, LINE_TYPE_NUMBER, ANCHOR_TYPE_START` to plain bottom VTT cues.
     */
    internal fun verticalPlacementOf(cue: Cue): CastCuePlacement {
        val line = cue.line
        if (line == Cue.DIMEN_UNSET) {
            return if (cue.lineAnchor == Cue.ANCHOR_TYPE_START) CastCuePlacement.TOP else CastCuePlacement.BOTTOM
        }
        val isTop = when (cue.lineType) {
            Cue.LINE_TYPE_FRACTION -> line < TOP_LINE_FRACTION_THRESHOLD
            Cue.LINE_TYPE_NUMBER -> line >= 0f && line < TOP_LINE_NUMBERS
            else -> cue.lineAnchor == Cue.ANCHOR_TYPE_START
        }
        return if (isTop) CastCuePlacement.TOP else CastCuePlacement.BOTTOM
    }

    internal fun extractStyleSpans(text: CharSequence): List<CastTextSpan> {
        if (text !is Spanned || text.isEmpty()) return emptyList()
        val out = ArrayList<CastTextSpan>()
        fun addIfValid(span: Any, emit: (start: Int, end: Int) -> Unit) {
            val rawStart = text.getSpanStart(span)
            val rawEnd = text.getSpanEnd(span)
            if (rawStart < 0 || rawEnd <= rawStart) return
            val start = rawStart.coerceAtMost(text.length)
            val end = rawEnd.coerceAtMost(text.length)
            if (start < end) emit(start, end)
        }
        text.getSpans(0, text.length, StyleSpan::class.java)?.forEach { span ->
            addIfValid(span) { start, end ->
                val style = span.style
                if ((style and Typeface.BOLD) != 0) out += CastTextSpan(start, end, CastTextStyle.BOLD)
                if ((style and Typeface.ITALIC) != 0) out += CastTextSpan(start, end, CastTextStyle.ITALIC)
            }
        }
        text.getSpans(0, text.length, UnderlineSpan::class.java)?.forEach { span ->
            addIfValid(span) { start, end -> out += CastTextSpan(start, end, CastTextStyle.UNDERLINE) }
        }
        return out
    }

    internal fun collectCues(events: Iterable<CuesWithTiming>): List<CastCue> {
        val collector = CueCollector()
        for (event in events) collector.accept(event)
        return collector.finish()
    }

    private data class CueKey(
        val text: String,
        val spans: List<CastTextSpan>,
        val placement: CastCuePlacement,
    )

    private class CueCollector : Consumer<CuesWithTiming> {
        private val out = ArrayList<CastCue>()
        private var prevSlice = HashMap<CueKey, Int>()
        private val openEndedIndices = ArrayList<Int>()
        private var minOpenStartMs = Long.MAX_VALUE

        override fun accept(cwt: CuesWithTiming) {
            if (cwt.startTimeUs == C.TIME_UNSET) return
            val startMs = cwt.startTimeUs / 1_000L

            if (openEndedIndices.isNotEmpty() && startMs > minOpenStartMs) {
                var write = 0
                var newMin = Long.MAX_VALUE
                for (i in 0 until openEndedIndices.size) {
                    val idx = openEndedIndices[i]
                    val prev = out[idx]
                    if (startMs > prev.startMs) {
                        out[idx] = prev.copy(endMs = startMs)
                    } else {
                        openEndedIndices[write++] = idx
                        if (prev.startMs < newMin) newMin = prev.startMs
                    }
                }
                while (openEndedIndices.size > write) openEndedIndices.removeAt(openEndedIndices.lastIndex)
                minOpenStartMs = newMin
            }

            if (cwt.cues.isEmpty()) {
                prevSlice.clear()
                return
            }

            val endMs: Long? = when {
                cwt.durationUs == C.TIME_UNSET -> null
                cwt.durationUs <= 0L -> {
                    prevSlice.clear()
                    return
                }
                else -> {
                    val computed = CastVtt.saturatingAdd(cwt.startTimeUs, cwt.durationUs) / 1_000L
                    if (computed <= startMs) {
                        prevSlice.clear()
                        return
                    }
                    computed
                }
            }

            val curSlice = HashMap<CueKey, Int>(cwt.cues.size * 2)
            // (styled ASS draws a line twice at once, its border and its fill)
            val shown = HashSet<Pair<String, CastCuePlacement>>()
            for (cue in cwt.cues) {
                val rawText = cue.text ?: continue
                val textStr = rawText.toString()
                if (textStr.isBlank()) continue
                val spans = extractStyleSpans(rawText)
                val placement = verticalPlacementOf(cue)
                if (!shown.add(textStr to placement)) continue
                val key = CueKey(textStr, spans, placement)

                val prevIdx = if (endMs != null) prevSlice[key] else null
                if (prevIdx != null && out[prevIdx].endMs == startMs) {
                    prevSlice.remove(key)
                    out[prevIdx] = out[prevIdx].copy(endMs = endMs)
                    curSlice[key] = prevIdx
                } else {
                    val idx = out.size
                    out += CastCue(startMs, endMs, textStr, spans, placement)
                    if (endMs != null) {
                        curSlice[key] = idx
                    } else {
                        openEndedIndices += idx
                        if (startMs < minOpenStartMs) minOpenStartMs = startMs
                    }
                }
            }
            prevSlice = curSlice
        }

        fun finish(): List<CastCue> = CastVtt.resolveEnds(out)
    }
}
