package com.notdxbi.dxbi.tv.playback

import kotlin.math.roundToLong

/** Inline text style preserved in Chromecast WebVTT output. */
enum class CastTextStyle { BOLD, ITALIC, UNDERLINE }

/** A half-open character span `[start, end)` carrying one [CastTextStyle] on a [CastCue]'s text. */
data class CastTextSpan(val start: Int, val end: Int, val style: CastTextStyle)

/** Coarse vertical placement kept from parsed subtitles so top signs do not cover bottom dialogue. */
enum class CastCuePlacement { BOTTOM, TOP }

/**
 * One timed subtitle cue in original media time (milliseconds).
 *
 * [endMs] may be `null` when the source cue carried no explicit end time; [CastVtt.shift] and
 * [CastVtt.render] end such cues at the next later cue's start or after
 * [CastVtt.DEFAULT_UNKNOWN_END_DURATION_MS] for the final cue.
 */
data class CastCue(
    val startMs: Long,
    val endMs: Long?,
    val text: String,
    val spans: List<CastTextSpan> = emptyList(),
    val placement: CastCuePlacement = CastCuePlacement.BOTTOM,
)

/**
 * Pure-JVM WebVTT shifter and renderer for Chromecast (`CC1AD845`).
 *
 * Sign convention matches `DelayedText.kt` (`positionUs - delayUs()`): a positive `offsetMs` shifts
 * subtitles LATER (`shifted = original + offsetMs`). Shifting never mutates input cues.
 */
object CastVtt {
    const val HEADER: String = "WEBVTT"
    const val DEFAULT_UNKNOWN_END_DURATION_MS: Long = 5_000L

    /** Top-aligned cues (e.g. ASS `\an7`/`\an8`/`\an9` signs) sit inside the TV top safe area. */
    const val TOP_LINE_PERCENT: Int = 5

    /** Stremio `subtitleStyle.offset` bounds (0..40% up from the bottom, as in `PlayerActivity`). */
    const val MIN_VERTICAL_OFFSET_PERCENT: Int = 0
    const val MAX_VERTICAL_OFFSET_PERCENT: Int = 40

    private val OPEN_TAGS = arrayOf("<b>", "<i>", "<u>")
    private val CLOSE_TAGS = arrayOf("</b>", "</i>", "</u>")

    /**
     * Maps `subtitleStyle.offset` (0..40% from the frame's bottom edge to the bottom of the text,
     * matching `PlayerActivity.styleSubtitles`, default 5%) to WebVTT `line:<100 - offset>%,end`
     * (e.g. offset 5 -> `line:95%,end`). Anchoring `,end` lifts multi-line cues by the same amount
     * from the bottom edge; receivers that do not understand `,end` ignore the setting and fall back
     * to default bottom placement. Applied to normal bottom cues only; top cues stay at `line:5%`.
     */
    fun bottomLinePercent(verticalOffsetPercent: Int): Int =
        100 - verticalOffsetPercent.coerceIn(MIN_VERTICAL_OFFSET_PERCENT, MAX_VERTICAL_OFFSET_PERCENT)

    /** Formats a non-negative millisecond timestamp as `HH:MM:SS.mmm` with locale-independent ASCII digits. */
    fun formatTimestamp(ms: Long): String = buildString(12) { appendTimestamp(this, ms) }

    /** Every line where it is by [timing]: a file made for another speed than the video's first gets the video's */
    fun move(cues: List<CastCue>, timing: CastTiming): List<CastCue> {
        val speed = timing.speed
        if (speed == 1.0) return shift(cues, timing.laterMs)
        return shift(cues.map { it.copy(startMs = (it.startMs / speed).roundToLong(), endMs = it.endMs?.let { end -> (end / speed).roundToLong() }) }, timing.laterMs)
    }

    /**
     * Resolves unknown cue end times against the original [cues], applies [offsetMs] (positive = later),
     * clamps starts to `0`, drops cues ending at or before `0` or with `start >= end`, and returns
     * surviving cues in non-decreasing `startMs` order. Input [cues] is never mutated.
     */
    fun shift(cues: List<CastCue>, offsetMs: Long = 0L): List<CastCue> {
        val resolved = resolveEnds(cues)
        if (resolved.isEmpty()) return emptyList()
        val out = ArrayList<CastCue>(resolved.size)
        // f(t) = max(0, t + offsetMs) is monotonically non-decreasing, so sorted order is preserved.
        for (cue in resolved) {
            val origEnd = cue.endMs ?: continue
            val shiftedEnd = saturatingAdd(origEnd, offsetMs)
            if (shiftedEnd <= 0L) continue
            val shiftedStart = saturatingAdd(cue.startMs, offsetMs).coerceAtLeast(0L)
            if (shiftedStart >= shiftedEnd) continue
            out += if (shiftedStart == cue.startMs && shiftedEnd == origEnd) {
                cue
            } else {
                cue.copy(startMs = shiftedStart, endMs = shiftedEnd)
            }
        }
        return out
    }

    /**
     * Renders [cues] shifted by [offsetMs] (positive = later) into a valid WebVTT document.
     * Normal bottom cues receive `line:<100 - offset>%,end` when [verticalOffsetPercent] is non-null;
     * top-aligned cues always receive `line:5%`.
     */
    fun render(
        cues: List<CastCue>,
        offsetMs: Long = 0L,
        verticalOffsetPercent: Int? = null,
        speed: Double = 1.0,
    ): String {
        val shifted = move(cues, CastTiming(speed, offsetMs))
        if (shifted.isEmpty()) return "$HEADER\n"

        val bottomLineSetting = verticalOffsetPercent?.let { " line:${bottomLinePercent(it)}%,end" }
        val topLineSetting = " line:$TOP_LINE_PERCENT%"

        var estimatedSize = HEADER.length + 1
        for (cue in shifted) estimatedSize += 52 + cue.text.length
        val out = StringBuilder(estimatedSize).append(HEADER).append('\n')
        val payloadBuf = StringBuilder(128)

        for (cue in shifted) {
            val endMs = cue.endMs ?: continue
            payloadBuf.setLength(0)
            if (!formatCuePayload(payloadBuf, cue.text, cue.spans)) continue
            out.append('\n')
            appendTimestamp(out, cue.startMs)
            out.append(" --> ")
            appendTimestamp(out, endMs)
            when (cue.placement) {
                CastCuePlacement.TOP -> out.append(topLineSetting)
                CastCuePlacement.BOTTOM -> if (bottomLineSetting != null) out.append(bottomLineSetting)
            }
            out.append('\n').append(payloadBuf).append('\n')
        }
        return out.toString()
    }

    /**
     * What is said in [cues], to compare with the voices. What is at the top is mostly a sign. A file with styles has a line cut
     * wherever another one starts or ends: its parts are put together again.
     */
    fun spoken(cues: List<CastCue>): List<SyncLine> {
        val out = ArrayList<SyncLine>(cues.size)
        val last = HashMap<String, Int>()
        for (cue in cues) {
            if (cue.placement == CastCuePlacement.TOP) continue
            val from = cue.startMs / 1000.0
            val to = (cue.endMs ?: continue) / 1000.0
            val before = last[cue.text]
            if (before != null && out[before].to >= from - 0.001) out[before] = SyncLine(out[before].from, maxOf(out[before].to, to), cue.text)
            else {
                last[cue.text] = out.size
                out += SyncLine(from, to, cue.text)
            }
        }
        return out
    }

    internal fun resolveEnds(cues: List<CastCue>): List<CastCue> {
        if (cues.isEmpty()) return emptyList()
        val sorted = if (isSortedByStart(cues)) cues else cues.sortedBy { it.startMs }
        val resolvedEnds = LongArray(sorted.size)
        var nextGreaterStart = Long.MIN_VALUE
        var hasNextGreater = false
        var groupStart = Long.MIN_VALUE
        for (i in sorted.lastIndex downTo 0) {
            val cue = sorted[i]
            if (i == sorted.lastIndex) {
                groupStart = cue.startMs
            } else if (cue.startMs != groupStart) {
                nextGreaterStart = groupStart
                hasNextGreater = true
                groupStart = cue.startMs
            }
            resolvedEnds[i] = cue.endMs ?: if (hasNextGreater) {
                nextGreaterStart
            } else {
                saturatingAdd(groupStart, DEFAULT_UNKNOWN_END_DURATION_MS)
            }
        }
        val out = ArrayList<CastCue>(sorted.size)
        for (idx in sorted.indices) {
            val cue = sorted[idx]
            val end = resolvedEnds[idx]
            if (end <= cue.startMs) continue
            out += if (cue.endMs == end) cue else cue.copy(endMs = end)
        }
        return out
    }

    internal fun saturatingAdd(a: Long, b: Long): Long {
        val sum = a + b
        if (((a xor sum) and (b xor sum)) < 0L) {
            return if (b >= 0L) Long.MAX_VALUE else Long.MIN_VALUE
        }
        return sum
    }

    private fun isSortedByStart(cues: List<CastCue>): Boolean {
        var prev = cues[0].startMs
        for (i in 1 until cues.size) {
            val cur = cues[i].startMs
            if (cur < prev) return false
            prev = cur
        }
        return true
    }

    private fun appendTimestamp(out: StringBuilder, ms: Long) {
        val clamped = ms.coerceAtLeast(0L)
        val millis = (clamped % 1000L).toInt()
        val totalSeconds = clamped / 1000L
        val seconds = (totalSeconds % 60L).toInt()
        val totalMinutes = totalSeconds / 60L
        val minutes = (totalMinutes % 60L).toInt()
        val hours = totalMinutes / 60L

        if (hours < 10L) out.append('0')
        out.append(hours).append(':')
        if (minutes < 10) out.append('0')
        out.append(minutes).append(':')
        if (seconds < 10) out.append('0')
        out.append(seconds).append('.')
        if (millis < 100) out.append('0')
        if (millis < 10) out.append('0')
        out.append(millis)
    }

    /**
     * Writes sanitized WebVTT cue text into [out]; returns `false` if no visible line remains.
     * Drops blank lines, normalizes breaks to `\n`, escapes `&`/`<`/`>` (which also prevents `-->`),
     * and emits properly nested `<b>`/`<i>`/`<u>` tags.
     */
    private fun formatCuePayload(out: StringBuilder, text: String, spans: List<CastTextSpan>): Boolean {
        if (text.isEmpty()) return false
        val lineBounds = collectNonBlankLines(text)
        val lineCount = lineBounds.size ushr 1
        if (lineCount == 0) return false

        val events = if (spans.isEmpty()) LongArray(0) else buildSortedSpanEvents(text.length, spans)
        if (events.isEmpty()) {
            for (lineIdx in 0 until lineCount) {
                if (lineIdx > 0) out.append('\n')
                for (i in lineBounds[lineIdx * 2] until lineBounds[lineIdx * 2 + 1]) {
                    val ch = text[i]
                    if (ch != '\u0000') appendEscapedChar(out, ch)
                }
            }
            return true
        }

        val counts = IntArray(3)
        val openStack = IntArray(3)
        var openDepth = 0

        fun closeInactive() {
            var firstInactive = -1
            for (k in 0 until openDepth) {
                if (counts[openStack[k]] <= 0) {
                    firstInactive = k
                    break
                }
            }
            if (firstInactive >= 0) {
                while (openDepth > firstInactive) out.append(CLOSE_TAGS[openStack[--openDepth]])
            }
        }

        fun openActive() {
            for (ord in 0..2) {
                if (counts[ord] <= 0) continue
                var alreadyOpen = false
                for (k in 0 until openDepth) if (openStack[k] == ord) {
                    alreadyOpen = true
                    break
                }
                if (!alreadyOpen) {
                    out.append(OPEN_TAGS[ord])
                    openStack[openDepth++] = ord
                }
            }
        }

        var evIdx = 0
        val evCount = events.size
        fun advanceEventsTo(limitPos: Int) {
            while (evIdx < evCount && (events[evIdx] ushr 3).toInt() <= limitPos) {
                val e = events[evIdx++]
                counts[((e ushr 1) and 3L).toInt()] += if ((e and 1L) != 0L) 1 else -1
            }
        }

        for (lineIdx in 0 until lineCount) {
            val lineStart = lineBounds[lineIdx * 2]
            val lineEnd = lineBounds[lineIdx * 2 + 1]
            advanceEventsTo(lineStart)
            closeInactive()
            if (lineIdx > 0) out.append('\n')

            var cursor = lineStart
            while (cursor < lineEnd) {
                val nextPos = if (evIdx < evCount) minOf(lineEnd, (events[evIdx] ushr 3).toInt()) else lineEnd
                if (nextPos > cursor) {
                    var wroteAny = false
                    for (i in cursor until nextPos) {
                        val ch = text[i]
                        if (ch == '\u0000') continue
                        if (!wroteAny) {
                            closeInactive()
                            openActive()
                            wroteAny = true
                        }
                        appendEscapedChar(out, ch)
                    }
                    cursor = nextPos
                }
                advanceEventsTo(cursor)
                if (cursor < lineEnd) closeInactive()
            }
        }
        while (openDepth > 0) out.append(CLOSE_TAGS[openStack[--openDepth]])
        return true
    }

    private fun collectNonBlankLines(text: String): IntArray {
        val n = text.length
        var buf = IntArray(8)
        var size = 0
        var lineStart = 0
        var hasVisible = false
        var i = 0
        while (i <= n) {
            val atEnd = i == n
            val ch = if (atEnd) '\n' else text[i]
            if (atEnd || ch == '\n' || ch == '\r') {
                if (hasVisible) {
                    if (size + 2 > buf.size) buf = buf.copyOf(buf.size * 2)
                    buf[size++] = lineStart
                    buf[size++] = i
                }
                i += if (!atEnd && ch == '\r' && i + 1 < n && text[i + 1] == '\n') 2 else 1
                lineStart = i
                hasVisible = false
            } else {
                if (ch != '\u0000' && !ch.isWhitespace()) hasVisible = true
                i++
            }
        }
        return if (size == buf.size) buf else buf.copyOf(size)
    }

    private fun buildSortedSpanEvents(textLength: Int, spans: List<CastTextSpan>): LongArray {
        var buf = LongArray(spans.size * 2)
        var count = 0
        for (span in spans) {
            val start = span.start.coerceIn(0, textLength)
            val end = span.end.coerceIn(0, textLength)
            if (start >= end) continue
            val ord = span.style.ordinal.toLong()
            buf[count++] = (start.toLong() shl 3) or (ord shl 1) or 1L
            buf[count++] = (end.toLong() shl 3) or (ord shl 1)
        }
        if (count == 0) return LongArray(0)
        if (count != buf.size) buf = buf.copyOf(count)
        buf.sort()
        return buf
    }

    private fun appendEscapedChar(out: StringBuilder, ch: Char) {
        when (ch) {
            '&' -> out.append("&amp;")
            '<' -> out.append("&lt;")
            '>' -> out.append("&gt;")
            else -> out.append(ch)
        }
    }
}
