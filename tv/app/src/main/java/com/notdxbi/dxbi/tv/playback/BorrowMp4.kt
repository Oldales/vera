package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.Format
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.mp4.Mp4Extractor
import androidx.media3.extractor.text.SubtitleParser
import java.nio.ByteBuffer

/** An MP4's index says where every bit of sound is: they're fetched a hundred at a time */
@OptIn(UnstableApi::class)
class BorrowMp4 private constructor(
    private val bytes: BorrowBytes, durationMs: Long, private val tracks: List<Table?>, sounds: List<Format>, all: Boolean,
    private val totalTracks: Int = sounds.size,
) : BorrowFile(durationMs, sounds, all) {

    /** Where each sample is, how long, and when it plays */
    internal class Table(val at: LongArray, val length: IntArray, val timeUs: LongArray)

    override fun reader(sound: Int): BorrowReader = reader(sound, bytes)
    override fun reader(sound: Int, bytes: BorrowBytes, lotBytes: Long?): BorrowReader =
        Reader(bytes, tracks[sound] ?: throw BorrowRefused("another of its sounds was asked for"), lotBytes)

    override fun cost(sound: Int, lotBytes: Long?): BorrowCost? {
        val table = tracks.getOrNull(sound) ?: return null
        val format = sounds.getOrNull(sound) ?: return null
        var mergedChunks = 0
        var lastAt = -1L
        var lastEnd = -1L
        var totalBytes = 0L
        for (i in table.at.indices) {
            val at = table.at[i]
            val len = table.length[i]
            totalBytes += len
            if (lastAt >= 0L && at >= lastEnd && at - lastEnd <= GAP && at + len - lastAt <= MOST_BYTES) {
                lastEnd = at + len
            } else {
                mergedChunks++
                lastAt = at
                lastEnd = at + len
            }
        }
        val durationSec = (durationMs / 1000.0).coerceAtLeast(0.001)
        val chunksPerSec = mergedChunks / durationSec
        val lotSec = minOf(LOT_US / 1_000_000.0, BorrowRules.SIDE_BY_SIDE / maxOf(chunksPerSec, 1e-6))
        val bitrateBps = when {
            format.bitrate > 0 -> format.bitrate.toLong()
            format.averageBitrate > 0 -> format.averageBitrate.toLong()
            else -> (totalBytes * 8.0 / durationSec).toLong()
        }
        return BorrowCost(
            isMp4 = true,
            estimatedReqPerSec = 1.0 / lotSec.coerceAtLeast(0.001),
            avgCueGapSec = if (mergedChunks > 0) durationSec / mergedChunks else durationSec,
            totalTracks = totalTracks,
            audioTracks = sounds.size,
            hasTrueHdNeighbor = false,
            bitrateBps = bitrateBps,
        )
    }

    internal class Reader(private val bytes: BorrowBytes, private val table: Table, lotBytes: Long? = null) : BorrowReader {
        private var next = 0
        /** Nothing more is read with this much ahead, and so much in one go */
        private val mostMs: Long
        private val lotUs: Long
        init {
            val second = table.length.sumOf { it.toLong() } * 1_000_000 / (table.timeUs.last() - table.timeUs.first()).coerceAtLeast(1_000_000)
            mostMs = if (lotBytes == null) MOST_MS else (lotBytes * 1000 / second.coerceAtLeast(1)).coerceIn(LEAST_MS, MOST_MS)
            lotUs = if (lotBytes == null) LOT_US else minOf(LOT_US, mostMs * 1000 / 4)
        }
        override val ended get() = next >= table.at.size

        override fun seek(timeUs: Long) {
            val found = table.timeUs.binarySearch(timeUs)
            next = (if (found >= 0) found else -found - 2).coerceAtLeast(0)
        }

        override fun read(aheadMs: Long): List<BorrowSample>? {
            if (ended || aheadMs >= mostMs) return null
            val pieces = ArrayList<BorrowPiece>()
            val from = next
            var to = next
            while (to < table.at.size) {
                val at = table.at[to]
                val last = pieces.lastOrNull()
                if (last != null && at >= last.end && at - last.end <= GAP && at + table.length[to] - last.at <= MOST_BYTES) {
                    pieces[pieces.size - 1] = BorrowPiece(last.at, (at + table.length[to] - last.at).toInt())
                } else {
                    // (a file whose sound goes back and forth: what's behind is asked for the next time)
                    if (pieces.size == BorrowRules.SIDE_BY_SIDE || last != null && at < last.end) break
                    pieces += BorrowPiece(at, table.length[to])
                }
                to++
                if (table.timeUs[to - 1] - table.timeUs[from] > lotUs) break
            }
            val got = bytes.read(pieces)
            var piece = 0
            val out = ArrayList<BorrowSample>(to - from)
            for (i in from until to) {
                while (table.at[i] >= pieces[piece].end) piece++
                val start = (table.at[i] - pieces[piece].at).toInt()
                if (start + table.length[i] > got[piece].size) throw BorrowRefused("its index goes past its end")
                out += BorrowSample(table.timeUs[i], got[piece].copyOfRange(start, start + table.length[i]))
            }
            next = to
            return out
        }
    }

    companion object {
        /** Bytes in between two samples that cost less to read than a piece of its own */
        private const val GAP = 120
        private const val MOST_BYTES = 2 shl 20
        private const val LOT_US = 60_000_000L
        private const val MOST_MS = 120_000L
        /** On a TV: at least this much sound ahead, however much a second of it takes */
        private const val LEAST_MS = 20_000L

        private class Box(val type: String, val from: Int, val to: Int, val start: Int)

        private fun boxes(b: ByteBuffer, from: Int, to: Int): List<Box> {
            val out = ArrayList<Box>()
            var at = from
            while (at + 8 <= to) {
                var size = b.getInt(at).toLong() and 0xffffffffL
                var head = 8
                if (size == 1L) { if (at + 16 > to) break; size = b.getLong(at + 8); head = 16 }
                if (size == 0L) size = (to - at).toLong()
                if (size < head || at + size > to) throw BorrowRefused("a box is broken")
                out += Box(type(b, at + 4), at + head, (at + size).toInt(), at)
                at += size.toInt()
            }
            return out
        }

        private fun type(b: ByteBuffer, at: Int) = String(CharArray(4) { (b.get(at + it).toInt() and 0xff).toChar() })

        internal fun open(bytes: BorrowBytes, head: ByteArray, limits: BorrowLimits, pick: ((List<Format>) -> Int)?): BorrowMp4 {
            // (the index is before the picture and sound, or after)
            var at = 0L
            val look = BorrowLook(bytes, head)
            val ftyp = ByteBuffer.wrap(head).getInt(0).coerceIn(8, 4096).let { head.copyOf(minOf(it, head.size)) }
            val moov: ByteArray
            while (true) {
                look.step("no index")
                val b = ByteBuffer.wrap(look.at(at, 16))
                if (b.remaining() < 16) throw BorrowRefused("no index")
                var size = b.getInt(0).toLong() and 0xffffffffL
                if (size == 1L) size = b.getLong(8)
                if (type(b, 4) == "moov") {
                    if (size < 16 || size > limits.mp4IndexBytes) throw BorrowRefused("its index is too large")
                    moov = look.at(at, size.toInt())
                    break
                }
                if (size < 8) throw BorrowRefused("no index")
                at += size
            }
            return synchronized(INDEX) { read(bytes, ftyp, moov, limits.mp4Samples, pick) }
        }

        /** [most]: samples of all its tracks (two million: eleven hours of AAC; sound that isn't compressed has one for each point of
         *  its wave), or with [pick] of each */
        private fun read(bytes: BorrowBytes, ftyp: ByteArray, moov: ByteArray, most: Int, pick: ((List<Format>) -> Int)?): BorrowMp4 {
            val b = ByteBuffer.wrap(moov)
            if (b.getInt(0) == 1) throw BorrowRefused("its index is too large")
            val top = boxes(b, 8, moov.size)
            val mvhd = top.firstOrNull { it.type == "mvhd" } ?: throw BorrowRefused("no header")
            val long = b.get(mvhd.from).toInt() == 1
            val scale = (b.getInt(mvhd.from + if (long) 20 else 12).toLong() and 0xffffffffL).coerceAtLeast(1)
            val length = if (long) b.getLong(mvhd.from + 24) else b.getInt(mvhd.from + 16).toLong() and 0xffffffffL
            val tables = ArrayList<Table?>()
            val later = ArrayList<(() -> Table?)>()
            val formats = ArrayList<Format>()
            var spoken = 0
            val traks = top.filter { it.type == "trak" }
            for (trak in traks) {
                fun find(vararg path: String): Box? = path.fold(trak as Box?) { box, type -> box?.let { boxes(b, it.from, it.to).firstOrNull { c -> c.type == type } } }
                val hdlr = find("mdia", "hdlr") ?: continue
                if (type(b, hdlr.from + 8) != "soun") continue
                spoken++
                val stbl = find("mdia", "minf", "stbl")?.let { boxes(b, it.from, it.to).associateBy(Box::type) } ?: continue
                val mdhd = find("mdia", "mdhd") ?: continue
                val elst = find("edts", "elst")
                fun table(most: Int) = try { table(b, stbl, mdhd, elst, scale, most) } catch (_: IndexOutOfBoundsException) { null }
                val table = if (pick == null) table(most - tables.sumOf { it?.at?.size ?: 0 }) ?: continue else null
                // (the player's own reader takes them all apart too)
                if (pick != null && stbl["stsz"]?.takeIf { it.from + 12 <= it.to }?.let { b.getInt(it.from + 8) in 1..most } != true) continue
                // (its kind and language, by the player's own reader: a file with this one track)
                val one = ByteBuffer.allocate(ftyp.size + 8 + (mvhd.to - mvhd.start) + (trak.to - trak.start))
                one.put(ftyp).putInt(one.capacity() - ftyp.size).put("moov".toByteArray()).put(moov, mvhd.start, mvhd.to - mvhd.start).put(moov, trak.start, trak.to - trak.start)
                val format = formats(Mp4Extractor(SubtitleParser.Factory.UNSUPPORTED, 0), one.array()).singleOrNull()?.second ?: continue
                if (format.drmInitData != null) continue
                tables += table
                later += { table(most) }
                formats += format
            }
            pick?.invoke(formats)?.takeIf { it >= 0 }?.let { tables[it] = later[it]() ?: throw BorrowRefused("it doesn't say where its sound is") }
            return BorrowMp4(bytes, length * 1000 / scale, tables, formats, all = formats.size == spoken, totalTracks = traks.size)
        }

        /** null: there's nothing in it (its samples come in fragments), or it says two things at once */
        private fun table(b: ByteBuffer, stbl: Map<String, Box>, mdhd: Box, elst: Box?, movieScale: Long, most: Int): Table? {
            val stsz = stbl["stsz"]?.from ?: return null
            val each = b.getInt(stsz + 4)
            val count = b.getInt(stsz + 8)
            if (count <= 0 || count > most) return null
            val length = IntArray(count) { if (each != 0) each else b.getInt(stsz + 12 + 4 * it) }
            if (length.any { it < 0 || it > 1 shl 20 }) return null
            val far = stbl["co64"]
            val stco = (far ?: stbl["stco"])?.from ?: return null
            val chunks = b.getInt(stco + 4)
            val stsc = stbl["stsc"]?.from ?: return null
            val runs = b.getInt(stsc + 4)
            val at = LongArray(count)
            var sample = 0
            for (run in 0 until runs) {
                val first = b.getInt(stsc + 8 + 12 * run) - 1
                val per = b.getInt(stsc + 12 + 12 * run)
                val end = if (run + 1 < runs) b.getInt(stsc + 20 + 12 * run) - 1 else chunks
                if (end < first) return null
                for (chunk in first until minOf(end, chunks)) {
                    var place = if (far != null) b.getLong(stco + 8 + 8 * chunk) else b.getInt(stco + 8 + 4 * chunk).toLong() and 0xffffffffL
                    repeat(minOf(per, count - sample)) { at[sample] = place; place += length[sample++] }
                }
            }
            if (sample < count) return null
            val scale = (b.getInt(mdhd.from + if (b.get(mdhd.from).toInt() == 1) 20 else 12).toLong() and 0xffffffffL).coerceAtLeast(1)
            // (where the track begins: a wait, and what is skipped of its start)
            var shift = 0L
            if (elst != null) {
                val wide = b.get(elst.from).toInt() == 1
                val step = if (wide) 20 else 12
                for (i in 0 until b.getInt(elst.from + 4)) {
                    val e = elst.from + 8 + step * i
                    val lasts = if (wide) b.getLong(e) else b.getInt(e).toLong() and 0xffffffffL
                    val from = if (wide) b.getLong(e + 8) else b.getInt(e + 4).toLong()
                    if (from == -1L) shift += lasts * 1_000_000 / movieScale else { shift -= from * 1_000_000 / scale; break }
                }
            }
            val stts = stbl["stts"]?.from ?: return null
            val timeUs = LongArray(count)
            var t = 0L
            sample = 0
            for (run in 0 until b.getInt(stts + 4)) {
                val lasts = b.getInt(stts + 12 + 8 * run).toLong() and 0xffffffffL
                repeat(minOf(b.getInt(stts + 8 + 8 * run), count - sample)) { timeUs[sample++] = t * 1_000_000 / scale + shift; t += lasts }
            }
            return if (sample < count) null else Table(at, length, timeUs)
        }
    }
}
