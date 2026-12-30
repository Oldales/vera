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
    private val bytes: BorrowBytes,
    durationMs: Long,
    private val tracks: List<Table>,
    sounds: List<Format>,
    all: Boolean,
    subtitles: List<Format> = emptyList(),
    private val subTables: List<Table> = emptyList(),
) : BorrowFile(durationMs, sounds, all, subtitles) {

    /** Where each sample is, how long, when it plays, and its duration in microseconds */
    internal class Table(val at: LongArray, val length: IntArray, val timeUs: LongArray, val durationUs: LongArray)

    override fun reader(sound: Int, subtitle: Int, onSubtitle: ((BorrowSubSample) -> Unit)?): BorrowReader =
        Reader(bytes, tracks[sound], subTables.getOrNull(subtitle), onSubtitle)

    internal class Reader(
        private val bytes: BorrowBytes,
        private val table: Table,
        private val subTable: Table? = null,
        private val onSub: ((BorrowSubSample) -> Unit)? = null,
    ) : BorrowReader {
        private var next = 0
        private var subNext = 0
        private val hasSubs get() = subTable != null && onSub != null
        override val ended get() = next >= table.at.size && (!hasSubs || subNext >= subTable!!.at.size)

        override fun seek(timeUs: Long) {
            val found = table.timeUs.binarySearch(timeUs)
            next = (if (found >= 0) found else -found - 2).coerceAtLeast(0)
            if (subTable != null) {
                val subTarget = (timeUs - SUB_BEFORE_US).coerceAtLeast(0L)
                val sf = subTable.timeUs.binarySearch(subTarget)
                subNext = (if (sf >= 0) sf else -sf - 2).coerceAtLeast(0)
            }
        }

        override fun read(aheadMs: Long): List<BorrowSample>? {
            if (ended || (next < table.at.size && aheadMs >= MOST_MS)) return null
            if (next >= table.at.size) {
                readSubtitles(Long.MAX_VALUE)
                return emptyList()
            }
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
                if (table.timeUs[to - 1] - table.timeUs[from] > LOT_US) break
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
            val upToUs = if (next >= table.at.size) Long.MAX_VALUE else out.lastOrNull()?.timeUs ?: Long.MIN_VALUE
            try {
                readSubtitles(upToUs)
            } catch (e: BorrowStopped) {
                throw e
            } catch (e: BorrowRefused) {
                throw e
            } catch (_: java.io.IOException) {
                // Transient subtitle fetch failure must not discard the audio batch already read;
                // subNext stays unadvanced (so ended stays false) and the next read() retries subtitles.
            }
            return out
        }

        private fun readSubtitles(upToUs: Long) {
            val st = subTable ?: return
            val sink = onSub ?: return
            if (subNext >= st.at.size) return
            while (subNext < st.at.size && st.timeUs[subNext] <= upToUs) {
                val pieces = ArrayList<BorrowPiece>()
                val from = subNext
                var to = subNext
                while (to < st.at.size && st.timeUs[to] <= upToUs) {
                    val at = st.at[to]
                    val len = st.length[to]
                    if (len <= 0) { to++; continue }
                    val last = pieces.lastOrNull()
                    if (last != null && at >= last.end && at - last.end <= GAP && at + len - last.at <= MOST_BYTES) {
                        pieces[pieces.size - 1] = BorrowPiece(last.at, (at + len - last.at).toInt())
                    } else {
                        if (pieces.size == BorrowRules.SIDE_BY_SIDE || last != null && at < last.end) break
                        pieces += BorrowPiece(at, len)
                    }
                    to++
                }
                if (pieces.isEmpty()) { subNext = to; break }
                val got = bytes.read(pieces)
                var piece = 0
                for (i in from until to) {
                    val len = st.length[i]
                    if (len <= 0) continue
                    while (st.at[i] >= pieces[piece].end) piece++
                    val start = (st.at[i] - pieces[piece].at).toInt()
                    if (start + len > got[piece].size) throw BorrowRefused("its index goes past its end")
                    sink(BorrowSubSample(st.timeUs[i], st.durationUs[i], got[piece].copyOfRange(start, start + len)))
                }
                subNext = to
            }
        }
    }

    companion object {
        /** Bytes in between two samples that cost less to read than a piece of its own */
        private const val GAP = 120
        private const val MOST_BYTES = 2 shl 20
        private const val LOT_US = 60_000_000L
        private const val MOST_MS = 120_000L
        private const val SUB_BEFORE_US = 10_000_000L
        private const val MOST_INDEX = 24L shl 20
        /** For all its tracks: eleven hours of AAC. Sound that isn't compressed has a sample for each sound wave's point */
        private const val MOST_SAMPLES = 2_000_000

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

        internal fun open(bytes: BorrowBytes, head: ByteArray): BorrowMp4 {
            // (the index is before the picture and sound, or after)
            var at = 0L
            var steps = 0
            val ftyp = ByteBuffer.wrap(head).getInt(0).coerceIn(8, 4096).let { head.copyOf(minOf(it, head.size)) }
            val moov: ByteArray
            while (true) {
                if (at >= bytes.size || ++steps > 40) throw BorrowRefused("no index")
                val b = if (at + 16 <= head.size) ByteBuffer.wrap(head, at.toInt(), 16).slice() else ByteBuffer.wrap(bytes.read(at, 16))
                if (b.remaining() < 16) throw BorrowRefused("no index")
                var size = b.getInt(0).toLong() and 0xffffffffL
                if (size == 1L) size = b.getLong(8)
                if (type(b, 4) == "moov") {
                    if (size < 16 || size > MOST_INDEX) throw BorrowRefused("its index is too large")
                    moov = if (at + size <= head.size) head.copyOfRange(at.toInt(), (at + size).toInt()) else bytes.read(at, size.toInt())
                    break
                }
                if (size < 8) throw BorrowRefused("no index")
                at += size
            }
            return read(bytes, ftyp, moov)
        }

        private fun read(bytes: BorrowBytes, ftyp: ByteArray, moov: ByteArray): BorrowMp4 {
            val b = ByteBuffer.wrap(moov)
            if (b.getInt(0) == 1) throw BorrowRefused("its index is too large")
            val top = boxes(b, 8, moov.size)
            val mvhd = top.firstOrNull { it.type == "mvhd" } ?: throw BorrowRefused("no header")
            val long = b.get(mvhd.from).toInt() == 1
            val scale = (b.getInt(mvhd.from + if (long) 20 else 12).toLong() and 0xffffffffL).coerceAtLeast(1)
            val length = if (long) b.getLong(mvhd.from + 24) else b.getInt(mvhd.from + 16).toLong() and 0xffffffffL
            val tables = ArrayList<Table>()
            val formats = ArrayList<Format>()
            val subTables = ArrayList<Table>()
            val subFormats = ArrayList<Format>()
            var spoken = 0
            val traks = top.filter { it.type == "trak" }
            // QuickTime chapter tracks use handler "text" (tx3g) referenced from video tref/chap; never treat them as subtitles.
            val chapterTrackIds = HashSet<Int>()
            for (trak in traks) {
                val tref = boxes(b, trak.from, trak.to).firstOrNull { it.type == "tref" } ?: continue
                for (chap in boxes(b, tref.from, tref.to)) {
                    if (chap.type != "chap") continue
                    var p = chap.from
                    while (p + 4 <= chap.to) {
                        chapterTrackIds += b.getInt(p)
                        p += 4
                    }
                }
            }
            for (trak in traks) {
                fun find(vararg path: String): Box? = path.fold(trak as Box?) { box, type -> box?.let { boxes(b, it.from, it.to).firstOrNull { c -> c.type == type } } }
                val hdlr = find("mdia", "hdlr") ?: continue
                val handler = type(b, hdlr.from + 8)
                val isSound = handler == "soun"
                val isSub = handler == "sbtl" || handler == "subt" || (handler == "text" && trackId(b, find("tkhd")) !in chapterTrackIds)
                if (!isSound && !isSub) continue
                if (isSound) spoken++
                val stbl = find("mdia", "minf", "stbl")?.let { boxes(b, it.from, it.to).associateBy(Box::type) } ?: continue
                val budget = MOST_SAMPLES - tables.sumOf { it.at.size } - subTables.sumOf { it.at.size }
                val table = try { table(b, stbl, find("mdia", "mdhd") ?: continue, find("edts", "elst"), scale, budget) } catch (_: IndexOutOfBoundsException) { null } ?: continue
                // (its kind and language, by the player's own reader: a file with this one track)
                val one = ByteBuffer.allocate(ftyp.size + 8 + (mvhd.to - mvhd.start) + (trak.to - trak.start))
                one.put(ftyp).putInt(one.capacity() - ftyp.size).put("moov".toByteArray()).put(moov, mvhd.start, mvhd.to - mvhd.start).put(moov, trak.start, trak.to - trak.start)
                if (isSound) {
                    val (audioF, _) = allFormats(
                        Mp4Extractor(SubtitleParser.Factory.UNSUPPORTED, Mp4Extractor.FLAG_EMIT_RAW_SUBTITLE_DATA),
                        one.array(),
                    )
                    val format = audioF.singleOrNull()?.second ?: continue
                    if (format.drmInitData != null) continue
                    tables += table
                    formats += format
                } else {
                    val (_, textF) = try {
                        allFormats(
                            Mp4Extractor(SubtitleParser.Factory.UNSUPPORTED, Mp4Extractor.FLAG_EMIT_RAW_SUBTITLE_DATA),
                            one.array(),
                        )
                    } catch (_: BorrowRefused) {
                        continue
                    } catch (_: java.io.IOException) {
                        continue
                    } catch (_: RuntimeException) {
                        continue
                    }
                    val format = textF.singleOrNull()?.second ?: continue
                    if (format.drmInitData != null || !BorrowSubtitles.supports(format.sampleMimeType)) continue
                    subTables += table
                    subFormats += format
                }
            }
            return BorrowMp4(bytes, length * 1000 / scale, tables, formats, all = formats.size == spoken, subtitles = subFormats, subTables = subTables)
        }

        private fun trackId(b: ByteBuffer, tkhd: Box?): Int {
            if (tkhd == null || tkhd.to - tkhd.from < 16) return -1
            val version = b.get(tkhd.from).toInt() and 0xff
            val offset = tkhd.from + if (version == 1) 20 else 12
            return if (offset + 4 <= tkhd.to) b.getInt(offset) else -1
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
            val durationUs = LongArray(count)
            var t = 0L
            sample = 0
            for (run in 0 until b.getInt(stts + 4)) {
                val lasts = b.getInt(stts + 12 + 8 * run).toLong() and 0xffffffffL
                val durUs = lasts * 1_000_000 / scale
                repeat(minOf(b.getInt(stts + 8 + 8 * run), count - sample)) {
                    timeUs[sample] = t * 1_000_000 / scale + shift
                    durationUs[sample] = durUs
                    sample++
                    t += lasts
                }
            }
            return if (sample < count) null else Table(at, length, timeUs, durationUs)
        }
    }
}
