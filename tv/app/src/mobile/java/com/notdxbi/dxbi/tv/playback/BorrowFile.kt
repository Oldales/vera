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
    /** It gave the last sound of the file */
    val ended: Boolean
}

/** What a file has: [open] reads only what says so. [all]: there's no other sound track in it, one that can't be read here.
 *  [subtitles]: supported text subtitle tracks in the same file, read alongside audio when requested. */
@OptIn(UnstableApi::class)
abstract class BorrowFile(
    val durationMs: Long,
    val sounds: List<Format>,
    val all: Boolean,
    val subtitles: List<Format> = emptyList(),
) {
    abstract fun reader(sound: Int, subtitle: Int = -1, onSubtitle: ((BorrowSubSample) -> Unit)? = null): BorrowReader

    companion object {
        /** Throws [BorrowRefused] for a file its sound can't be read from on its own */
        fun open(bytes: BorrowBytes): BorrowFile {
            val head = bytes.read(0, HEAD)
            return when {
                head.size > 12 && String(head, 4, 4, Charsets.ISO_8859_1) == "ftyp" -> BorrowMp4.open(bytes, head)
                head.size > 12 && head[0] == 0x1A.toByte() && head[1] == 0x45.toByte() && head[2] == 0xDF.toByte() -> BorrowMkv.open(bytes, head)
                else -> throw BorrowRefused("neither MKV nor MP4")
            }
        }

        const val HEAD = 128 * 1024

        /** The sound and text tracks the player's own reader finds in [header], a file with nothing after its header */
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
                if (audio.isEmpty() && text.isEmpty()) throw BorrowRefused("no sound in its header")
            }
            return audio.mapNotNull { (id, format) -> format?.let { id to it } } to
                text.mapNotNull { (id, format) -> format?.let { id to it } }
        }

        /** The sound tracks the player's own reader finds in [header], a file with nothing after its header */
        internal fun formats(reader: Extractor, header: ByteArray): List<Pair<Int, Format>> =
            allFormats(reader, header).first
    }
}
