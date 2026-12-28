package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.mkv.MatroskaExtractor
import androidx.media3.extractor.text.SubtitleParser

/**
 * An MKV's index only says where its keyframes are. From each, the blocks follow each other, and only the head of one says
 * how long it is: a reader ([Walk]) has to step from head to head to find the sound between the pictures. A hundred places
 * are walked side by side, with one request for a step of all of them. Where sound is needed at once, the file is read whole.
 */
@OptIn(UnstableApi::class)
class BorrowMkv private constructor(
    private val bytes: BorrowBytes, durationMs: Long, sounds: List<Format>,
    private val tracks: List<Track>, private val starts: LongArray, private val timesUs: LongArray, private val scale: Long,
    all: Boolean,
) : BorrowFile(durationMs, sounds, all) {

    /** [lasts]: how long one of several sounds in a block is, in nanoseconds. [before]: bytes every one of them begins with. */
    internal class Track(val number: Long, val lasts: Long, val before: ByteArray?)

    override fun reader(sound: Int): BorrowReader = Reader(tracks[sound])

    /** From one place the index names to the next. [out]: what it found, in order. */
    internal class Walk(val index: Int, private var at: Long, private val end: Long, private val track: Track, private val scale: Long) {
        private var cluster = 0L
        private var need = 0
        val out = ArrayDeque<BorrowSample>()
        val done get() = at >= end
        /** Some of its sound was handed out: it can't be gone through again */
        var gave = false

        fun want(look: Int) = BorrowPiece(at, minOf(end - at, maxOf(need, look).toLong()).toInt())

        /** [b]: the file from [at] on, or the start of that */
        fun feed(b: ByteArray, look: Int) {
            var p = 0
            need = 0
            // (what's asked for has to be there when it comes)
            fun lacks(length: Long): Boolean {
                if (p + length <= b.size) return false
                if (at + length > end || length > MOST_BLOCK) throw BorrowRefused("a block is broken")
                need = length.toInt()
                return true
            }
            while (at < end && p < b.size) {
                val id = id(b, p)
                val size = if (id == null) null else size(b, p + id.second)
                if (id == null || size == null) {
                    if (at + (b.size - p) >= end) at = end // (what's left of the file is no block)
                    else if (p == 0) throw BorrowRefused("a block is broken")
                    return
                }
                val head = id.second + size.second
                if (id.first == CLUSTER || id.first == GROUP) { at += head; p += head; continue }
                if (size.first == UNKNOWN) throw BorrowRefused("a part without a length")
                val whole = head + size.first
                when (id.first) {
                    TIME -> {
                        if (lacks(whole)) return
                        cluster = uint(b, p + head, size.first.toInt())
                    }
                    SIMPLE, BLOCK -> {
                        if (lacks(head + minOf(size.first, 4L + 8))) return
                        val number = size(b, p + head) ?: throw BorrowRefused("a block is broken")
                        if (number.first == track.number) {
                            // (the head of what follows comes along)
                            if (lacks(whole)) { need = minOf(whole + look, end - at).toInt(); return }
                            block(b, p + head + number.second, p + whole.toInt())
                        }
                    }
                }
                at += whole
                if (p + whole > b.size) return
                p += whole.toInt()
            }
        }

        private fun block(b: ByteArray, from: Int, to: Int) {
            if (from + 3 > to) throw BorrowRefused("a block is broken")
            val time = cluster + ((b[from].toInt() shl 8) or (b[from + 1].toInt() and 0xff)).toShort()
            val first = time * scale / 1000
            var p = from + 3
            val lacing = b[from + 2].toInt() shr 1 and 3
            if (lacing == 0) return add(b, first, p, to)
            val count = (b[p++].toInt() and 0xff) + 1
            val lengths = IntArray(count)
            when (lacing) {
                1 -> for (i in 0 until count - 1) do { val x = b[p++].toInt() and 0xff; lengths[i] += x } while (x == 255)
                2 -> lengths.fill((to - p) / count)
                3 -> for (i in 0 until count - 1) {
                    val x = size(b, p) ?: throw BorrowRefused("a block is broken")
                    p += x.second
                    // (the first is a length, the others how much longer than the one before)
                    lengths[i] = if (i == 0) x.first.toInt() else lengths[i - 1] + (x.first - ((1L shl (7 * x.second - 1)) - 1)).toInt()
                }
            }
            if (lacing != 2) lengths[count - 1] = to - p - lengths.take(count - 1).sum()
            for ((i, length) in lengths.withIndex()) {
                if (length < 0 || p + length > to) throw BorrowRefused("a block is broken")
                add(b, first + i * track.lasts / 1000, p, p + length)
                p += length
            }
        }

        private fun add(b: ByteArray, timeUs: Long, from: Int, to: Int) {
            out += BorrowSample(timeUs, if (track.before == null) b.copyOfRange(from, to) else track.before + b.copyOfRange(from, to))
        }
    }

    private inner class Reader(private val track: Track) : BorrowReader {
        private val walks = ArrayDeque<Walk>()
        private var next = 0
        /** What came so far: how long one sound is, and how much a second takes */
        private var count = 0L
        private var size = 0L
        private var spanUs = 0L
        private var lastUs = -1L

        override val ended get() = walks.isEmpty() && next >= starts.size

        override fun seek(timeUs: Long) {
            // (sound for a picture can come a moment before it in the file)
            var to = timesUs.binarySearch(timeUs - BEFORE_US).let { if (it >= 0) it else -it - 2 }.coerceAtLeast(0)
            while (to > 0 && starts[to] == starts[to - 1]) to--
            if (walks.isNotEmpty() && to in walks.first().index..walks.last().index) {
                while (walks.first().index < to) walks.removeFirst()
                if (walks.first().gave) walks[0] = walk(to)
            } else { walks.clear(); next = to }
            lastUs = -1
        }

        private fun walk(i: Int) = Walk(i, starts[i], if (i + 1 < starts.size) starts[i + 1] else bytes.size, track, scale)

        /** The heads of one step: with short sounds the next one mostly fits in too */
        private fun look(): Int {
            val each = if (count == 0L) 0 else (size / count).toInt()
            return if (each in 1..SHORT) each + HEAD else HEAD
        }

        private fun lotMs(): Long {
            val second = if (spanUs < 2_000_000) 80_000 else (size * 1_000_000 / spanUs).coerceAtLeast(1)
            return (LOT_BYTES * 1000 / second).coerceIn(60_000, 600_000)
        }

        override fun read(aheadMs: Long): List<BorrowSample>? {
            when (BorrowRules.next(aheadMs, lotMs() / 2, bytes.left, walks.size, next < starts.size)) {
                BorrowRules.Read.REST -> return null
                BorrowRules.Read.WIDEN -> {
                    val until = timesUs[next] + lotMs() * 1000
                    while (next < starts.size && walks.size < BorrowRules.SIDE_BY_SIDE && (walks.isEmpty() || timesUs[next] < until)) {
                        walks += walk(next++)
                    }
                }
                BorrowRules.Read.WHOLE -> walks.first().let { it.feed(bytes.read(it.want(WHOLE).at, it.want(WHOLE).length), look()) }
                BorrowRules.Read.ROUND -> {
                    val look = look()
                    var bytesLeft = WHOLE.toLong()
                    val open = walks.filter { !it.done }.take(BorrowRules.SIDE_BY_SIDE)
                        .takeWhile { w -> (bytesLeft > 0).also { bytesLeft -= w.want(look).length } }
                    bytes.read(open.map { it.want(look) }).forEachIndexed { i, b -> open[i].feed(b, look) }
                }
            }
            val out = ArrayList<BorrowSample>()
            while (walks.isNotEmpty()) {
                val first = walks.first()
                if (first.out.isNotEmpty()) first.gave = true
                out += first.out
                first.out.clear()
                if (!first.done) break
                walks.removeFirst()
            }
            for (s in out) {
                count++
                size += s.data.size
                if (lastUs in 0..s.timeUs) spanUs += s.timeUs - lastUs
                lastUs = s.timeUs
            }
            return out
        }
    }

    companion object {
        private const val CLUSTER = 0x1F43B675L
        private const val GROUP = 0xA0L
        private const val BLOCK = 0xA1L
        private const val SIMPLE = 0xA3L
        private const val TIME = 0xE7L
        private const val SEGMENT = 0x18538067L
        private const val SEEK_HEAD = 0x114D9B74L
        private const val INFO = 0x1549A966L
        private const val TRACKS = 0x1654AE6BL
        private const val CUES = 0x1C53BB6BL
        private const val UNKNOWN = -1L

        /** The longest head of a block, and what's in it before the sound */
        private const val HEAD = 48
        private const val SHORT = 4096
        private const val WHOLE = 4 shl 20
        private const val MOST_BLOCK = 1 shl 20
        private const val MOST_PART = 16 shl 20
        private const val LOT_BYTES = 24L shl 20
        private const val BEFORE_US = 700_000L

        /** An id with its length mark, and how many bytes it takes; null when it isn't all there */
        private fun id(b: ByteArray, at: Int): Pair<Long, Int>? {
            if (at >= b.size) return null
            val n = Integer.numberOfLeadingZeros((b[at].toInt() and 0xff) shl 24) + 1
            if (n > 4) throw BorrowRefused("a block is broken")
            return if (at + n > b.size) null else uint(b, at, n) to n
        }

        /** A length without its mark ([UNKNOWN] for one that isn't said) */
        private fun size(b: ByteArray, at: Int): Pair<Long, Int>? {
            if (at >= b.size) return null
            val n = Integer.numberOfLeadingZeros((b[at].toInt() and 0xff) shl 24) + 1
            if (n > 8) throw BorrowRefused("a block is broken")
            if (at + n > b.size) return null
            val v = uint(b, at, n) and (1L shl 7 * n) - 1
            return (if (v == (1L shl 7 * n) - 1) UNKNOWN else v) to n
        }

        private fun uint(b: ByteArray, at: Int, length: Int): Long {
            if (length > 8 || at + length > b.size) throw BorrowRefused("a number is broken")
            var v = 0L
            for (i in at until at + length) v = v shl 8 or (b[i].toLong() and 0xff)
            return v
        }

        private class Part(val id: Long, val from: Int, val to: Int)

        private fun parts(b: ByteArray, from: Int, to: Int): List<Part> {
            val out = ArrayList<Part>()
            var at = from
            while (at < to) {
                val id = id(b, at) ?: break
                val size = size(b, at + id.second) ?: break
                val start = at + id.second + size.second
                val end = if (size.first == UNKNOWN) to.toLong() else start + size.first
                if (end > to) throw BorrowRefused("a part is broken")
                out += Part(id.first, start, end.toInt())
                at = end.toInt()
            }
            return out
        }

        internal fun open(bytes: BorrowBytes, start: ByteArray): BorrowMkv {
            fun at(place: Long, length: Int): ByteArray =
                if (place + length <= start.size) start.copyOfRange(place.toInt(), place.toInt() + length)
                else bytes.read(place, minOf(length.toLong(), bytes.size - place).toInt().also { if (it <= 0) throw BorrowRefused("it ends too soon") })

            val top = id(start, 0)?.let { id -> size(start, id.second)?.let { id.second + it.second + it.first } }?.takeIf { it in 1..4096 }?.toInt()
                ?: throw BorrowRefused("no header")
            val segment = id(start, top)?.takeIf { it.first == SEGMENT } ?: throw BorrowRefused("no segment")
            val body = top + segment.second + (size(start, top + segment.second) ?: throw BorrowRefused("no segment")).second.toLong()

            var info: ByteArray? = null
            var tracks: ByteArray? = null
            var cues: ByteArray? = null
            var cuesAt = -1L
            var place = body
            var steps = 0
            var first = -1L
            fun whole(place: Long, head: Int, size: Long): ByteArray {
                if (size > MOST_PART) throw BorrowRefused("its index is too large")
                return at(place + head, size.toInt())
            }
            while (first < 0) {
                if (++steps > 40 || place >= bytes.size) throw BorrowRefused("no picture")
                val h = at(place, 12)
                val id = id(h, 0) ?: throw BorrowRefused("a part is broken")
                val size = size(h, id.second) ?: throw BorrowRefused("a part is broken")
                val head = id.second + size.second
                if (id.first == CLUSTER) { first = place; break }
                if (size.first == UNKNOWN) throw BorrowRefused("a part without a length")
                when (id.first) {
                    INFO -> info = whole(place, head, size.first)
                    TRACKS -> tracks = whole(place, head, size.first)
                    CUES -> cues = whole(place, head, size.first)
                    SEEK_HEAD -> whole(place, head, size.first).let { b ->
                        for (seek in parts(b, 0, b.size)) if (seek.id == 0x4DBBL) {
                            val say = parts(b, seek.from, seek.to)
                            val what = say.firstOrNull { it.id == 0x53ABL } ?: continue
                            val where = say.firstOrNull { it.id == 0x53ACL } ?: continue
                            if (uint(b, what.from, what.to - what.from) == CUES) cuesAt = body + uint(b, where.from, where.to - where.from)
                        }
                    }
                }
                place += head + size.first
            }
            if (info == null || tracks == null) throw BorrowRefused("no tracks")
            if (cues == null) {
                if (cuesAt < 0) throw BorrowRefused("no index")
                val h = at(cuesAt, 12)
                val id = id(h, 0)?.takeIf { it.first == CUES } ?: throw BorrowRefused("no index")
                val size = size(h, id.second)?.takeIf { it.first != UNKNOWN } ?: throw BorrowRefused("no index")
                cues = whole(cuesAt, id.second + size.second, size.first)
            }

            val facts = parts(info, 0, info.size)
            val scale = facts.firstOrNull { it.id == 0x2AD7B1L }?.let { uint(info, it.from, it.to - it.from) } ?: 1_000_000L
            val lasts = facts.firstOrNull { it.id == 0x4489L }?.let { float(info, it) } ?: throw BorrowRefused("it doesn't say how long it is")

            val times = java.util.TreeMap<Long, Long>()
            times[first] = 0L
            for (cue in parts(cues, 0, cues.size)) {
                if (cue.id != 0xBBL) continue
                val say = parts(cues, cue.from, cue.to)
                val time = say.firstOrNull { it.id == 0xB3L }?.let { uint(cues, it.from, it.to - it.from) * scale / 1000 } ?: continue
                for (where in say) if (where.id == 0xB7L) {
                    val at = parts(cues, where.from, where.to).firstOrNull { it.id == 0xF1L }?.let { body + uint(cues, it.from, it.to - it.from) } ?: continue
                    if (at in first until bytes.size) times.merge(at, time, ::minOf)
                }
            }
            if (times.size < 2) throw BorrowRefused("no index")
            // (an index can name times out of order: a place can't begin before the one in front of it)
            var least = 0L
            val timesUs = LongArray(times.size)
            for ((i, t) in times.values.withIndex()) { least = maxOf(least, t); timesUs[i] = least }

            // (the kinds and languages by the player's own reader: a file with only its header)
            val header = start.copyOf(top) + byteArrayOf(0x18, 0x53, 0x80.toByte(), 0x67, 0x01, -1, -1, -1, -1, -1, -1, -1) +
                part(byteArrayOf(0x15, 0x49, 0xA9.toByte(), 0x66), info) + part(byteArrayOf(0x16, 0x54, 0xAE.toByte(), 0x6B), tracks)
            val formats = formats(MatroskaExtractor(SubtitleParser.Factory.UNSUPPORTED, 0), header)
            val known = ArrayList<Track>()
            val sounds = ArrayList<Format>()
            var spoken = 0
            for (entry in parts(tracks, 0, tracks.size)) {
                if (entry.id != 0xAEL) continue
                val say = parts(tracks, entry.from, entry.to)
                fun number(id: Long) = say.firstOrNull { it.id == id }?.let { uint(tracks, it.from, it.to - it.from) }
                if (number(0x83) == 2L) spoken++
                val number = number(0xD7) ?: continue
                val format = formats.firstOrNull { it.first.toLong() == number }?.second ?: continue
                if (format.drmInitData != null) continue
                val coding = say.firstOrNull { it.id == 0x6D80L }
                val before = if (coding == null) null else before(tracks, coding) ?: continue
                known += Track(number, number(0x23E383) ?: lasts(format), before)
                sounds += format
            }
            return BorrowMkv(bytes, (lasts * scale / 1_000_000).toLong(), sounds, known, times.keys.toLongArray(), timesUs, scale, all = sounds.size == spoken)
        }

        private fun part(id: ByteArray, data: ByteArray): ByteArray =
            id + java.nio.ByteBuffer.allocate(8).putLong(data.size.toLong() or (1L shl 56)).array() + data

        private fun float(b: ByteArray, p: Part): Double =
            if (p.to - p.from == 4) java.lang.Float.intBitsToFloat(uint(b, p.from, 4).toInt()).toDouble() else java.lang.Double.longBitsToDouble(uint(b, p.from, 8))

        /** Bytes taken off the start of each sound to save room; null for any other way of packing them */
        private fun before(b: ByteArray, coding: Part): ByteArray? {
            val one = parts(b, coding.from, coding.to).singleOrNull { it.id == 0x6240L } ?: return null
            val pack = parts(b, one.from, one.to).firstOrNull { it.id == 0x5034L } ?: return null
            val say = parts(b, pack.from, pack.to)
            val way = say.firstOrNull { it.id == 0x4254L }?.let { uint(b, it.from, it.to - it.from) } ?: 0L
            if (way != 3L) return null
            return say.firstOrNull { it.id == 0x4255L }?.let { b.copyOfRange(it.from, it.to) } ?: ByteArray(0)
        }

        /** Of a track that doesn't say it: a kind with one length */
        private fun lasts(format: Format): Long {
            val samples = when (format.sampleMimeType) {
                MimeTypes.AUDIO_AC3, MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_E_AC3_JOC -> 1536L
                MimeTypes.AUDIO_AAC -> 1024L
                MimeTypes.AUDIO_MPEG -> 1152L
                MimeTypes.AUDIO_DTS, MimeTypes.AUDIO_DTS_HD -> 512L
                else -> 0L
            }
            return if (format.sampleRate > 0) samples * 1_000_000_000 / format.sampleRate else 0L
        }
    }
}
