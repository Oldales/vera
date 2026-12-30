package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.DataReader
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.ForwardingExtractor
import androidx.media3.extractor.ForwardingExtractorOutput
import androidx.media3.extractor.ForwardingTrackOutput
import androidx.media3.extractor.TrackOutput
import java.io.EOFException

/** Vera: hears a video's sound as the file loads, up to a minute and a half before it plays (on the player's loading thread) */
@OptIn(UnstableApi::class)
interface VeraSoundListener {
    /** Whether it wants the sound track with this id (the file's own) */
    fun wants(id: String): Boolean
    /** A bit of sound as the file has it, which plays at [timeUs] */
    fun sound(id: String, format: Format, timeUs: Long, data: ByteArray)
    /** What comes next is from another place in the file */
    fun jumped()
}

/** Vera: a file's reader that also hands its sound to [audio] (every track, for instant switching) and/or [listener] (`SubtitleSync`) */
@OptIn(UnstableApi::class)
internal class VeraSoundTap(
    reader: Extractor,
    private val listener: VeraSoundListener? = null,
    private val audio: VeraAudioTracks? = null,
) : ForwardingExtractor(reader) {
    override fun init(output: ExtractorOutput) = super.init(object : ForwardingExtractorOutput(output) {
        override fun track(id: Int, type: Int): TrackOutput = super.track(id, type).let {
            if (type == C.TRACK_TYPE_AUDIO) Tap(it, listener, audio) else it
        }
    })

    override fun seek(position: Long, timeUs: Long) {
        audio?.begin(timeUs)
        listener?.jumped()
        super.seek(position, timeUs)
    }

    internal class Tap(
        output: TrackOutput,
        private val listener: VeraSoundListener?,
        private val audio: VeraAudioTracks? = null,
    ) : ForwardingTrackOutput(output) {
        private var format: Format? = null
        private var on = false
        private var keepAudio = false
        /** What was written since the last sample ended */
        private var held = ByteArray(8 shl 10)
        private var size = 0
        private val part = ByteArray(8 shl 10)
        private val passed = ParsableByteArray()

        override fun format(format: Format) {
            this.format = format.takeIf { MimeTypes.isAudio(it.sampleMimeType) }
            val id = this.format?.id
            if (audio != null && !id.isNullOrEmpty() && this.format != null) {
                audio.has(id, this.format!!)
                keepAudio = true
            } else {
                keepAudio = false
            }
            super.format(format)
        }

        override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean) = sampleData(input, length, allowEndOfInput, TrackOutput.SAMPLE_DATA_PART_MAIN)

        override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int {
            if (!listens()) return super.sampleData(input, length, allowEndOfInput, sampleDataPart)
            // (what's read can't be read again, so it's passed on from here)
            val read = input.read(part, 0, minOf(length, part.size))
            if (read == C.RESULT_END_OF_INPUT) {
                if (allowEndOfInput) return read
                throw EOFException()
            }
            keep(part, 0, read)
            passed.reset(part, read)
            super.sampleData(passed, read, sampleDataPart)
            return read
        }

        override fun sampleData(data: ParsableByteArray, length: Int) = sampleData(data, length, TrackOutput.SAMPLE_DATA_PART_MAIN)

        override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) {
            if (listens()) keep(data.data, data.position, length)
            super.sampleData(data, length, sampleDataPart)
        }

        override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {
            val end = this.size - offset
            val format = format
            if ((on || keepAudio) && format != null && end >= size && cryptoData == null) {
                val bytes = held.copyOfRange(end - size, end)
                val id = format.id.orEmpty()
                if (keepAudio && id.isNotEmpty()) audio?.add(id, timeUs, flags, bytes)
                if (on) listener?.sound(id, format, timeUs, bytes)
            }
            // ([offset] bytes of the next one are here already)
            if (end > 0) {
                held.copyInto(held, 0, end, this.size)
                this.size = offset
            }
            super.sampleMetadata(timeUs, flags, size, offset, cryptoData)
        }

        /** Asked at the start of a sample: half of one is of no use */
        private fun listens(): Boolean {
            if (size == 0) on = format?.let { listener?.wants(it.id.orEmpty()) } ?: false
            return on || keepAudio
        }

        private fun keep(from: ByteArray, at: Int, length: Int) {
            if (size + length > held.size) held = held.copyOf(maxOf(held.size * 2, size + length))
            from.copyInto(held, size, at, at + length)
            size += length
        }
    }
}
