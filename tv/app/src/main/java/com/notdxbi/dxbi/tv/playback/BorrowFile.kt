package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.DataReader
import androidx.media3.common.Format
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.DefaultExtractorInput
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.PositionHolder
import androidx.media3.extractor.SeekMap
import androidx.media3.extractor.TrackOutput

/** A bit of sound as the file has it */
class BorrowSample(val timeUs: Long, val data: ByteArray)

/** What an MKV's index says of its text subtitles. Only the phone reads it (`BorrowSubtitleIndex`), so shared code just hands it on. */
interface BorrowTextIndex

/** One raw subtitle block as the file has it ([durationUs] is [C.TIME_UNSET] when the container omits it). */
class BorrowSubSample(val timeUs: Long, val durationUs: Long, val data: ByteArray)

/** One sound track of a file, read without the picture. One thread. */
interface BorrowReader {
    /** The next sound is from here on (a little before) */
    fun seek(timeUs: Long)
    /**
     * Reads a bit, with [aheadMs] of sound already there from where the video is: the sound that follows on what it gave
     * before (it can be none yet), or null when there's enough for now.
     */
    fun read(aheadMs: Long): List<BorrowSample>?
    /** Like [read], telling how much video the player has buffered ahead. */
    fun read(aheadMs: Long, filmBufMs: Long): List<BorrowSample>? = read(aheadMs)
    /** Nobody needs more for now: nothing is left open */
    fun rest() {}
    /** It gave the last sound of the file */
    val ended: Boolean
}

/**
 * Looks for a file's index. [head] is there already. A place further on comes with what follows it, so small parts one after the
 * other are one request, and after [BorrowRules.MOST_OPEN_ASKS] of them the file is refused.
 */
internal class BorrowLook(private val bytes: BorrowBytes, private val head: ByteArray) {
    private var near = ByteArray(0)
    private var nearAt = 0L
    private var asks = 0
    private var steps = 0

    /** Another part of the file is looked at */
    fun step(why: String) { if (++steps > BorrowRules.MOST_OPEN_STEPS) throw BorrowRefused(why) }

    /** Less than [length] when the file ends first */
    fun at(place: Long, length: Int): ByteArray {
        if (place < 0 || place >= bytes.size) throw BorrowRefused("it ends too soon")
        val end = minOf(place + length, bytes.size)
        if (end <= head.size) return head.copyOfRange(place.toInt(), end.toInt())
        if (place < nearAt || end > nearAt + near.size) {
            if (++asks > BorrowRules.MOST_OPEN_ASKS) throw BorrowRefused("its index is too far")
            near = bytes.read(place, minOf(maxOf(length, NEAR).toLong(), bytes.size - place).toInt())
            nearAt = place
        }
        val from = (place - nearAt).toInt()
        val size = (end - place).toInt()
        return if (from == 0 && size == near.size) near else near.copyOfRange(from, from + size)
    }

    private companion object { const val NEAR = 4096 }
}

/**
 * What a file has: [open] reads only what says so. [all]: there's no other sound track in it, one that can't be read here.
 * [texts]: supported text subtitle tracks in the same file, read alongside audio when requested.
 */
@OptIn(UnstableApi::class)
abstract class BorrowFile(
    val durationMs: Long,
    val sounds: List<Format>,
    val all: Boolean,
    val texts: List<Format> = emptyList(),
) {
    abstract fun reader(sound: Int, subtitle: Int = -1, onSubtitle: ((BorrowSubSample) -> Unit)? = null): BorrowReader
    /** Reads track [sound] over [bytes] instead of the connection used during [open] (needed for spare failover). [lotBytes]:
     *  [BorrowLimits.lotBytes]. Optional [subtitle] / [onSubtitle] read a paired text track alongside audio. */
    open fun reader(
        sound: Int,
        bytes: BorrowBytes,
        lotBytes: Long? = null,
        subtitle: Int = -1,
        onSubtitle: ((BorrowSubSample) -> Unit)? = null,
        lineBps: () -> Long = { 0L },
        mobileData: () -> Boolean = { false },
    ): BorrowReader = reader(sound, subtitle, onSubtitle)
    /** Sequential single-range reader for small MKVs on single-piece hosts; null if unsupported (e.g. MP4). */
    open fun sequentialReader(
        sound: Int,
        bytes: BorrowBytes,
        lotBytes: Long? = null,
        subtitle: Int = -1,
        onSubtitle: ((BorrowSubSample) -> Unit)? = null,
    ): BorrowReader? = null
    /** Estimated steady-state request cost for borrowing track [sound], [lotBytes] at a time; null if unknown */
    open fun cost(sound: Int, lotBytes: Long? = null): BorrowCost? = null
    /** Its text subtitles, which its index says all of: they cost no request. Only an MKV's, on the phone. */
    open val subtitles: BorrowTextIndex? = null
    /** Container track number for [texts][text] (MKV TrackNumber for deduplicating *From another copy* rows); -1 when none. */
    open fun textTrackNumber(text: Int): Long = -1L

    companion object {
        /** Throws [BorrowRefused] for a file its sound can't be read from on its own. [pick]: the one track that will be read, or -1;
         *  only that one's index is kept then. */
        fun open(bytes: BorrowBytes, limits: BorrowLimits = BorrowLimits(), pick: ((List<Format>) -> Int)? = null): BorrowFile {
            val head = bytes.read(0, HEAD)
            return when {
                head.size > 12 && String(head, 4, 4, Charsets.ISO_8859_1) == "ftyp" -> BorrowMp4.open(bytes, head, limits, pick)
                head.size > 12 && head[0] == 0x1A.toByte() && head[1] == 0x45.toByte() && head[2] == 0xDF.toByte() -> BorrowMkv.open(bytes, head, limits.mkvPartBytes)
                else -> throw BorrowRefused("neither MKV nor MP4")
            }
        }

        const val HEAD = 128 * 1024

        /** One index is taken apart at a time: a large one takes several times its size for a moment */
        internal val INDEX = Any()

        /** The sound and text tracks the player's own reader finds in [header], a file with nothing after its header. It says
         *  nothing yet of one it wants to hear first (DTS in an MKV), so none can also mean that. */
        internal fun allFormats(reader: Extractor, header: ByteArray): Pair<List<Pair<Int, Format>>, List<Pair<Int, Format>>> {
            val audio = LinkedHashMap<Int, Format?>()
            val text = LinkedHashMap<Int, Format?>()
            var done = false
            reader.init(object : ExtractorOutput {
                override fun track(id: Int, type: Int): TrackOutput = object : TrackOutput {
                    override fun format(format: Format) {
                        when (type) {
                            C.TRACK_TYPE_AUDIO -> audio[id] = format
                            C.TRACK_TYPE_TEXT -> text[id] = format
                        }
                    }
                    override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int =
                        input.read(ByteArray(length), 0, length)
                    override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) = data.skipBytes(length)
                    override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {}
                }
                override fun endTracks() { done = true }
                override fun seekMap(seekMap: SeekMap) {}
            })
            var at = 0
            val input = DefaultExtractorInput(DataReader { buffer, offset, length ->
                if (at >= header.size) C.RESULT_END_OF_INPUT else minOf(length, header.size - at).also { header.copyInto(buffer, offset, at, at + it); at += it }
            }, 0, header.size.toLong())
            val go = PositionHolder()
            try {
                while (!done && reader.read(input, go) == Extractor.RESULT_CONTINUE) Unit
            } catch (e: java.io.EOFException) {
                // (the header is all there is)
            }
            return audio.mapNotNull { (id, format) -> format?.let { id to it } } to
                text.mapNotNull { (id, format) -> format?.let { id to it } }
        }

        /** The sound tracks the player's own reader finds in [header], a file with nothing after its header */
        internal fun formats(reader: Extractor, header: ByteArray): List<Pair<Int, Format>> =
            allFormats(reader, header).first
    }
}
