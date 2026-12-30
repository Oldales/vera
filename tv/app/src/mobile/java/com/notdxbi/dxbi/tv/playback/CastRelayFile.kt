package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.DataReader
import androidx.media3.common.Format
import androidx.media3.common.util.ParsableByteArray
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.DefaultExtractorInput
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorInput
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.PositionHolder
import androidx.media3.extractor.SeekMap
import androidx.media3.extractor.TrackAwareSeekMap
import androidx.media3.extractor.TrackOutput
import androidx.media3.extractor.mkv.MatroskaExtractor
import androidx.media3.extractor.mp4.Mp4Extractor
import androidx.media3.extractor.text.SubtitleParser
import java.io.EOFException
import java.io.IOException
import java.io.InputStream
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request

/**
 * A video read from its link by the player's own MKV and MP4 readers, for casting: what's in it, where its keyframes
 * are, and its picture and one of its sounds from any of them on. One thread at a time; [close] from any.
 */
@OptIn(UnstableApi::class)
class CastRelayFile(private val http: OkHttpClient, private val url: String, private val agent: String) : CastRelayInput, ExtractorOutput {
    private val link = Link()
    private val at = PositionHolder()
    private lateinit var reader: Extractor
    private lateinit var data: ExtractorInput
    private var index: SeekMap? = null
    private var listed = false
    private var webm = false
    private val tracks = LinkedHashMap<Int, Track>()
    private var to: CastRelaySamples? = null

    inner class Track(val id: Int, val type: Int) : TrackOutput {
        var format: Format? = null
            private set
        var wanted = false
        private var held = ByteArray(64 * 1024)
        private var size = 0

        override fun format(format: Format) { this.format = format }

        override fun sampleData(input: DataReader, length: Int, allowEndOfInput: Boolean, sampleDataPart: Int): Int {
            fit(length)
            val got = input.read(held, size, length)
            if (got == C.RESULT_END_OF_INPUT) { if (allowEndOfInput) return got else throw EOFException() }
            size += got
            return got
        }

        override fun sampleData(data: ParsableByteArray, length: Int, sampleDataPart: Int) {
            fit(length)
            data.readBytes(held, size, length)
            size += length
        }

        override fun sampleMetadata(timeUs: Long, flags: Int, size: Int, offset: Int, cryptoData: TrackOutput.CryptoData?) {
            val end = this.size - offset
            if (wanted) {
                val bytes = held.copyOfRange(end - size, end)
                if (type == C.TRACK_TYPE_VIDEO) to?.picture(timeUs, flags and C.BUFFER_FLAG_KEY_FRAME != 0, bytes) else to?.sound(timeUs, bytes)
            }
            held.copyInto(held, 0, end, this.size)
            this.size = offset
        }

        fun clear() { size = 0 }

        private fun fit(more: Int) { if (size + more > held.size) held = held.copyOf(maxOf(held.size * 2, size + more)) }
    }

    override fun track(id: Int, type: Int): TrackOutput = tracks.getOrPut(id) { Track(id, type) }
    override fun endTracks() { listed = true }
    override fun seekMap(seekMap: SeekMap) { index = seekMap }

    /** Reads what the file has. False for one that isn't MKV or MP4. */
    fun open(): Boolean {
        link.go(0)
        data = DefaultExtractorInput(link, 0, link.connect())
        reader = listOf(MatroskaExtractor(SubtitleParser.Factory.UNSUPPORTED, 0), Mp4Extractor(SubtitleParser.Factory.UNSUPPORTED, 0)).firstOrNull {
            try { it.sniff(data) } catch (_: EOFException) { false } finally { data.resetPeekPosition() }
        } ?: return false
        if (mkv) {
            val head = ByteArray(64)
            val got = data.peek(head, 0, head.size)
            data.resetPeekPosition()
            webm = got > 0 && "webm" in String(head, 0, got, Charsets.ISO_8859_1)
        }
        reader.init(this)
        while (index == null || !listed || tracks.values.any { it.format == null }) {
            if (!step()) return false
            if (data.position > LOOK_BYTES && link.length > 0 && data.position < link.length - LOOK_BYTES) return false
        }
        return true
    }

    val bytes get() = link.length
    val durationUs get() = index?.durationUs?.takeIf { it != C.TIME_UNSET } ?: 0L
    private val mkv get() = reader.underlyingImplementation is MatroskaExtractor
    val container get() = if (webm) "video/webm" else if (mkv) "video/x-matroska" else "video/mp4"
    val pictures get() = tracks.values.filter { it.type == C.TRACK_TYPE_VIDEO }
    val sounds get() = tracks.values.filter { it.type == C.TRACK_TYPE_AUDIO }

    /** When the picture has a keyframe the file can be read from (microseconds, in order) */
    fun keyframes(picture: Track): LongArray {
        val index = index?.takeIf { it.isSeekable && !it.isEstimated } ?: return LongArray(0)
        val found = ArrayList<Long>()
        var from = 0L
        while (found.size < 200_000) {
            val points = if (index is TrackAwareSeekMap) index.getSeekPoints(from, picture.id) else index.getSeekPoints(from)
            val time = if (points.first.timeUs >= from) points.first.timeUs else points.second.timeUs
            if (time < from) break
            found += time
            from = time + 1
        }
        return found.toLongArray()
    }

    private var picture: Track? = null
    private var sound: Track? = null

    // (the MP4 reader lets the sound fall 10 MB behind before it asks the link for it)
    override val soundBehind get() = if (mkv) 0 else 12_000_000

    fun use(picture: Track, sound: Track) {
        this.picture = picture
        this.sound = sound
        for (track in tracks.values) track.wanted = track === picture || track === sound
    }

    /** Only this [sound], from any moment on. False: the file can only be read from its start. */
    fun listen(sound: Track): Boolean {
        this.picture = pictures.firstOrNull()
        this.sound = sound
        for (track in tracks.values) track.wanted = track === sound
        return index?.isSeekable == true
    }

    override fun seek(cutUs: Long) {
        val index = index!!
        val points = if (index is TrackAwareSeekMap) index.getSeekPoints(cutUs, (picture ?: sound!!).id) else index.getSeekPoints(cutUs)
        val position = when {
            // (an MKV's index begins at the first keyframe it names: sound, or a picture, can come well before that. Not for
            // a moment's difference: what comes first in the file can be megabytes of fonts.)
            mkv -> if (points.first.timeUs > cutUs + LATE_US) 0L else points.first.position
            // (an MP4's reader doesn't go back for the sound just before the picture until it's far past it)
            index is TrackAwareSeekMap -> minOf(points.first.position, index.getSeekPoints(cutUs, sound!!.id).first.position)
            else -> points.first.position
        }
        for (track in tracks.values) track.clear()
        reader.seek(position, cutUs)
        go(position)
    }

    override fun read(to: CastRelaySamples): Boolean {
        this.to = to
        return try { step() } finally { this.to = null }
    }

    private fun step(): Boolean = when (reader.read(data, at)) {
        Extractor.RESULT_SEEK -> { go(at.position); true }
        Extractor.RESULT_END_OF_INPUT -> false
        else -> true
    }

    private fun go(position: Long) {
        link.go(position)
        data = DefaultExtractorInput(link, position, link.length)
    }

    fun close() = link.stop()

    /** Whoever reads now is no longer waited for: it stops where it is. Until [again]. */
    fun hurry() = link.leave()
    fun again() = link.back()

    /** After [close], by the thread that read last */
    fun release() = link.hangUp()

    /** The link's bytes from [go] on. One that stops (the TV was paused, the Wi-Fi blinked) is opened again where it was. */
    private inner class Link : DataReader {
        var length = C.LENGTH_UNSET.toLong()
            private set
        private var next = 0L
        private var body: InputStream? = null
        /** Where the link led: asked first the next time, so a slow redirect isn't followed for every seek */
        private var led: String? = null
        private val lock = Any()
        private var call: Call? = null
        private var stopped = false
        private var left = false

        fun go(position: Long) {
            if (position != next) hangUp()
            next = position
        }

        fun stop() = synchronized(lock) { stopped = true; call?.cancel() }
        fun leave() = synchronized(lock) { left = true; call?.cancel() }
        fun back() { if (synchronized(lock) { left.also { left = false } }) hangUp() }

        fun hangUp() {
            synchronized(lock) { call?.cancel(); call = null }
            runCatching { body?.close() }
            body = null
        }

        fun connect(): Long {
            if (body != null) return length
            val target = led ?: url
            val request = Request.Builder().url(target).header("User-Agent", agent).header("Accept-Encoding", "identity").header("Range", "bytes=$next-").build()
            val asked = synchronized(lock) {
                if (stopped || left) throw IOException("closed")
                http.newCall(request).also { call = it }
            }
            val answer = try { asked.execute() } catch (e: IOException) { led = null; throw e }
            val whole = answer.header("Content-Range")?.substringAfterLast('/')?.toLongOrNull()
            if (answer.code != 206 && !(answer.code == 200 && next == 0L)) {
                answer.close()
                val old = led != null
                led = null
                // (a link that can't be read from the middle, or says no, says the same a moment later)
                val no = !old && (answer.code == 200 || answer.code in 400..499 && answer.code != 408 && answer.code != 429)
                throw if (no) Refused(answer.code) else IOException("the link answered ${answer.code}")
            }
            length = whole ?: if (answer.code == 200) answer.body?.contentLength() ?: length else length
            led = answer.request.url.toString()
            body = answer.body?.byteStream() ?: throw IOException("the link answered nothing")
            return length
        }

        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (length == 0) return 0
            if (this.length in 0..next) return C.RESULT_END_OF_INPUT
            var tries = 0
            while (true) {
                try {
                    connect()
                    val got = body!!.read(buffer, offset, length)
                    if (got > 0) { next += got; return got }
                    if (this.length < 0) return C.RESULT_END_OF_INPUT
                    throw EOFException("the link stopped early")
                } catch (e: IOException) {
                    hangUp()
                    if (e is Refused || e is VeraMediaGuard.Blocked || synchronized(lock) { stopped || left } || ++tries > RETRIES) throw e
                    Thread.sleep(250L shl tries)
                }
            }
        }
    }

    private class Refused(code: Int) : IOException("the link answered $code")

    private companion object {
        /** How far in what the file has is looked for (its index, at the end, doesn't count) */
        const val LOOK_BYTES = 32L * 1024 * 1024
        const val RETRIES = 4
        const val LATE_US = 500_000L
    }
}
