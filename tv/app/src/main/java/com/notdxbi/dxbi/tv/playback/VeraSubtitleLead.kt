package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.text.Cue
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.exoplayer.text.TextOutput
import androidx.media3.extractor.text.CueEncoder
import androidx.media3.extractor.text.CuesWithTiming
import androidx.media3.extractor.text.SubtitleParser
import java.io.ByteArrayOutputStream
import java.io.IOException

/** Vera: a whole subtitle file, for the player to show next to the video ([VeraSubtitleLead]). [replaces]: a line ends when the next one starts. */
@OptIn(UnstableApi::class)
class VeraSubtitleFile(lines: List<CuesWithTiming>, private val replaces: Boolean) {
    // (as Media3 puts lines that show together: the one that started first on top, and of two the longer one)
    private val lines = lines.filter { it.startTimeUs != C.TIME_UNSET && it.cues.isNotEmpty() }
        .sortedWith(compareBy<CuesWithTiming> { it.startTimeUs }.thenByDescending { it.durationUs })
    private val ends = LongArray(this.lines.size) { i ->
        val own = this.lines[i].endTimeUs.takeIf { it != C.TIME_UNSET } ?: Long.MAX_VALUE
        if (replaces) minOf(own, this.lines.getOrNull(i + 1)?.startTimeUs ?: Long.MAX_VALUE) else own
    }
    /** When everything up to a line is over */
    private val over = LongArray(ends.size).also { var last = Long.MIN_VALUE; for (i in ends.indices) { last = maxOf(last, ends[i]); it[i] = last } }

    /** What shows at one moment, and from when until when that stays so */
    class Now(val lines: List<CuesWithTiming>, val fromUs: Long, val untilUs: Long)

    fun at(timeUs: Long): Now {
        var low = 0
        var high = lines.size
        while (low < high) {
            val mid = (low + high) ushr 1
            if (lines[mid].startTimeUs <= timeUs) low = mid + 1 else high = mid
        }
        var from = lines.getOrNull(low - 1)?.startTimeUs ?: Long.MIN_VALUE
        var until = lines.getOrNull(low)?.startTimeUs ?: Long.MAX_VALUE
        val showing = ArrayList<CuesWithTiming>()
        var i = low - 1
        while (i >= 0) {
            if (ends[i] > timeUs) {
                showing += lines[i]
                until = minOf(until, ends[i])
            } else from = maxOf(from, ends[i])
            // (nothing before this one still shows)
            if (i == 0 || over[i - 1] <= timeUs) {
                if (i > 0) from = maxOf(from, over[i - 1])
                break
            }
            i--
        }
        return Now(showing.asReversed(), from, until)
    }

    /** One of its lines that says which file its signs are in ([VeraSignLines]) */
    val signs: CharSequence? by lazy { lines.firstNotNullOfOrNull { line -> line.cues.firstOrNull { it.text?.let(VeraSignLines::marked) == true }?.text } }

    /** Finite durations for Media3 cue encoding (`MergingCuesResolver` rejects `C.TIME_UNSET`). */
    internal fun encodedDurationsUs(): List<Long> = List(lines.size) { i ->
        val end = ends[i]
        if (end == Long.MAX_VALUE) OPEN_END_DURATION_US else (end - lines[i].startTimeUs).coerceAtLeast(0L)
    }

    /** Encoded Media3 cue entries `(startTimeUs, endTimeUs, bytes)` for reload-free late subtitle playback. */
    internal fun encodedCues(): List<EncodedCue> {
        val encoder = CueEncoder()
        val durations = encodedDurationsUs()
        return List(lines.size) { i ->
            val line = lines[i]
            val dur = durations[i]
            val end = if (ends[i] == Long.MAX_VALUE) line.startTimeUs + dur else ends[i]
            EncodedCue(line.startTimeUs, end, encoder.encode(line.cues, dur))
        }
    }

    internal class EncodedCue(val startUs: Long, val endUs: Long, val data: ByteArray)

    /**
     * What's said, with when it starts and ends in seconds: a sign isn't said. Media3 cuts an ASS file's line wherever another
     * line starts or ends, so its parts are put together again.
     */
    fun spoken(): List<Triple<Double, Double, String>> {
        val out = ArrayList<Triple<Double, Double, String>>()
        val last = HashMap<String, Int>()
        for ((i, line) in lines.withIndex()) {
            if (ends[i] == Long.MAX_VALUE) continue
            val from = line.startTimeUs / 1e6
            val to = ends[i] / 1e6
            for (cue in line.cues) {
                val plain = cue.text?.let { cue.buildUpon().setText(VeraSignLines.take(it, 0, 0, null) ?: it).build() } ?: continue
                val words = VeraSubtitleSigns.read(plain).takeIf { it.second == null }?.first?.text?.toString() ?: continue
                val before = last[words]
                if (before != null && out[before].second >= from - 0.001) out[before] = out[before].copy(second = maxOf(out[before].second, to))
                else {
                    last[words] = out.size
                    out += Triple(from, to, words)
                }
            }
        }
        return out
    }

    companion object {
        /** An ASS file with its signs and karaoke can be several MB */
        private const val MOST = 10 shl 20
        /** Finite fallback duration for open-ended cues so Media3's MergingCuesResolver never throws. */
        private const val OPEN_END_DURATION_US = 10_000_000L

        /** Blocks. Throws what [from] throws, and [IOException] for one that can't be read. */
        fun read(from: DataSource, url: String, language: String?, parsers: SubtitleParser.Factory): VeraSubtitleFile {
            val out = ByteArrayOutputStream()
            try {
                from.open(DataSpec(android.net.Uri.parse(url)))
                val part = ByteArray(16 shl 10)
                while (true) {
                    val read = from.read(part, 0, part.size)
                    if (read == C.RESULT_END_OF_INPUT) break
                    out.write(part, 0, read)
                    if (out.size() > MOST) throw IOException("too big")
                }
            } finally {
                from.close()
            }
            return parse(out.toByteArray(), Format.Builder().setSampleMimeType(VeraSubtitleClean.subtitleMime(url)).setLanguage(language).build(), parsers)
        }

        fun parse(bytes: ByteArray, format: Format, parsers: SubtitleParser.Factory): VeraSubtitleFile {
            if (!parsers.supportsFormat(format)) throw IOException("not subtitles")
            val lines = ArrayList<CuesWithTiming>()
            try {
                parsers.create(format).parse(bytes, 0, bytes.size, SubtitleParser.OutputOptions.allCues()) { lines += it }
            } catch (e: RuntimeException) { // (Media3's parsers throw these at a broken file)
                throw IOException(e)
            }
            return VeraSubtitleFile(lines, parsers.getCueReplacementBehavior(format) == Format.CUE_REPLACEMENT_BEHAVIOR_REPLACE)
        }
    }
}

/**
 * Vera: what shows instead of the lines of the subtitle [track] the player reads: those of [file], and what shows at a moment of
 * the video is what the file has at [speed] times that moment, [shift] seconds later. The player itself goes on reading its own.
 * [track]: that one's id as the player has it, or its file's own for one in a slot, which has other files later
 * (`SubtitleKeptSpec.lean`). [id]: this file's own.
 */
@OptIn(UnstableApi::class)
class VeraSubtitleLead(val track: String, val id: String, val file: VeraSubtitleFile, val speed: Double, val shift: Double) {
    fun at(videoUs: Long): Long = (speed * (videoUs + shift * 1e6)).toLong()

    fun isFor(track: String?): Boolean = this.track == track
}

/**
 * Vera: where the player's subtitles come out. While a [VeraSubtitleLead] shows, the renderer's own go nowhere.
 * Told by [com.notdxbi.dxbi.tv.DelayedText], on the player's thread; [post] goes to the one the subtitles are drawn on.
 */
@OptIn(UnstableApi::class)
class VeraLeadOutput(private val out: TextOutput, private val post: (Runnable) -> Unit, private val lead: () -> VeraSubtitleLead?) : TextOutput {
    @Volatile private var leads = false

    /** The one to show for the track with this id */
    fun lead(track: String?): VeraSubtitleLead? = lead()?.takeIf { it.isFor(track) }.also { leads = it != null }

    fun over() { leads = false }

    @Deprecated("Deprecated in Media3, which still calls it")
    override fun onCues(cues: List<Cue>) = Unit

    override fun onCues(cueGroup: CueGroup) { if (!leads) out.onCues(cueGroup) }

    fun show(cues: List<Cue>, timeUs: Long) {
        post { if (leads) out.onCues(CueGroup(cues, timeUs)) }
    }
}
