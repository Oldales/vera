package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.container.NalUnitUtil
import java.nio.ByteBuffer
import java.util.TreeMap
import kotlin.math.abs

enum class SeekVideoCodec(val mime: String) {
    AVC("video/avc"),
    HEVC("video/hevc"),
}

/** One indexed IDR keyframe. [length] is exact for MP4; -1 for MKV (read with an adaptive window). */
data class SeekKeyframe(
    val timeUs: Long,
    val offset: Long,
    val length: Int,
    /** Optional offset relative to cluster data start (0 when pointing straight at the cluster header). */
    val relPos: Long = -1L,
)

/** Parsed video metadata and keyframe index for a small 8-bit SDR MP4 or MKV donor copy. */
class SeekPreviewMedia(
    val isMp4: Boolean,
    val codec: SeekVideoCodec,
    val width: Int,
    val height: Int,
    val durationMs: Long,
    val fileSize: Long,
    val csd0: ByteArray,
    val nalLenSize: Int,
    val trackNumber: Long = 0L,
    val contentStripPrefix: ByteArray? = null,
    /** The shape it's shown in, also when its pixels aren't square */
    val aspect: Float = if (width > 0 && height > 0) width.toFloat() / height else 16f / 9f,
    val keyframes: List<SeekKeyframe>,
) {
    private val starts = keyframes.map { it.offset }.distinct().sorted()

    /** How many bytes a keyframe can take: up to where the next one starts (in an MKV: its Cluster), or the file ends */
    fun roomAt(kf: SeekKeyframe): Long {
        val i = starts.binarySearch(kf.offset + 1).let { if (it < 0) -it - 1 else it }
        return (starts.getOrNull(i) ?: fileSize) - kf.offset
    }

    val is720p: Boolean get() = height > 540 || width > 960
    val actualRateMbps: Double
        get() = if (fileSize > 0L && durationMs > 0L) (fileSize * 8.0) / (durationMs / 1000.0) / 1_000_000.0 else 0.0

    /** Finds the keyframe closest to [slotIndex] * 10 s (null when none is within 10 s). */
    fun keyframeForSlot(slotIndex: Int): SeekKeyframe? {
        if (keyframes.isEmpty()) return null
        val targetUs = SeekPreviewRules.slotTimeMs(slotIndex) * 1_000L
        var lo = 0
        var hi = keyframes.lastIndex
        while (lo < hi) {
            val mid = (lo + hi) ushr 1
            if (keyframes[mid].timeUs < targetUs) lo = mid + 1 else hi = mid
        }
        val cand = if (lo > 0 && abs(keyframes[lo - 1].timeUs - targetUs) <= abs(keyframes[lo].timeUs - targetUs)) {
            keyframes[lo - 1]
        } else {
            keyframes[lo]
        }
        return cand.takeIf { abs(it.timeUs - targetUs) <= MAX_KEYFRAME_DRIFT_US }
    }

    private companion object {
        const val MAX_KEYFRAME_DRIFT_US = 10_000_000L
    }
}

sealed class MkvFrameResult {
    class Ready(val payload: ByteArray, val neededBytes: Int) : MkvFrameResult()
    class NeedMore(val neededBytes: Int) : MkvFrameResult()
    data object Missing : MkvFrameResult()
}

/**
 * Standalone read-only MP4/MKV keyframe indexer for C2 seek previews over [BorrowBytes].
 * Does not touch `BorrowMkv.Walk`/`BorrowMkv.Reader` or `BorrowMp4` internals.
 */
@OptIn(UnstableApi::class)
object SeekPreviewIndex {
    private const val HEAD = 128 * 1024
    /** Three hours at 24 pictures a second with sound take about 6 MB */
    private const val MAX_INDEX_BYTES = 16L shl 20
    /** Parts of an index at one level: a file can say it has millions, each a few bytes */
    private const val MAX_PARTS = 200_000
    private const val MAX_SAMPLES = 500_000
    private const val MAX_WIDTH = 1280
    private const val MAX_HEIGHT = 720
    private val ANNEX_B_START = byteArrayOf(0, 0, 0, 1)

    // Matroska IDs
    private const val EBML_SEGMENT = 0x18538067L
    private const val EBML_SEEK_HEAD = 0x114D9B74L
    private const val EBML_INFO = 0x1549A966L
    private const val EBML_TRACKS = 0x1654AE6BL
    private const val EBML_CUES = 0x1C53BB6BL
    private const val EBML_CLUSTER = 0x1F43B675L
    private const val EBML_GROUP = 0xA0L
    private const val EBML_BLOCK = 0xA1L
    private const val EBML_SIMPLE = 0xA3L
    private const val EBML_REFERENCE = 0xFBL
    private const val EBML_UNKNOWN = -1L

    /** Opens an MP4 or MKV over [bytes] and extracts its 8-bit SDR H.264/HEVC keyframe index. */
    fun open(bytes: BorrowBytes): SeekPreviewMedia {
        val head = bytes.read(0, HEAD)
        val media = when {
            head.size > 12 && String(head, 4, 4, Charsets.ISO_8859_1) == "ftyp" -> openMp4(bytes, head)
            head.size > 12 && head[0] == 0x1A.toByte() && head[1] == 0x45.toByte() && head[2] == 0xDF.toByte() -> openMkv(bytes, head)
            else -> throw BorrowRefused("neither MKV nor MP4")
        }
        if (media.width <= 0 || media.height <= 0 || media.width > MAX_WIDTH || media.height > MAX_HEIGHT) {
            throw BorrowRefused("video too large for preview (${media.width}x${media.height})")
        }
        if (media.aspect !in 0.3f..3.5f) throw BorrowRefused("an odd shape (${media.aspect})")
        if (media.actualRateMbps > SeekPreviewRules.MAX_RATE_MBPS) {
            throw BorrowRefused("video bitrate too high for preview (${media.actualRateMbps} Mb/s)")
        }
        if (media.keyframes.size < 2) {
            throw BorrowRefused("not enough keyframes for preview")
        }
        return media
    }

    // -----------------------------------------------------------------------------------------------
    // Bitstream conversion (AVCC/HVCC -> Annex-B)

    data class CodecConfig(
        val csd0: ByteArray,
        val nalLenSize: Int,
        /** What the decoder will make, whatever the container says */
        val width: Int,
        val height: Int,
        /** How wide a pixel is for its height */
        val pixel: Float,
        val eightBitSdr: Boolean,
    )

    fun parseAvcConfig(avcC: ByteArray, colourPrimaries: Int? = null, transfer: Int? = null): CodecConfig? {
        if (avcC.size < 7 || avcC[0].toInt() != 1) return null
        val nalLenSize = (avcC[4].toInt() and 0x03) + 1
        val numSps = avcC[5].toInt() and 0x1F
        var p = 6
        val spsList = ArrayList<ByteArray>(numSps)
        repeat(numSps) {
            if (p + 2 > avcC.size) return null
            val len = ((avcC[p].toInt() and 0xFF) shl 8) or (avcC[p + 1].toInt() and 0xFF)
            p += 2
            if (len <= 0 || p + len > avcC.size) return null
            spsList += avcC.copyOfRange(p, p + len)
            p += len
        }
        if (p >= avcC.size) return null
        val numPps = avcC[p++].toInt() and 0xFF
        val ppsList = ArrayList<ByteArray>(numPps)
        repeat(numPps) {
            if (p + 2 > avcC.size) return null
            val len = ((avcC[p].toInt() and 0xFF) shl 8) or (avcC[p + 1].toInt() and 0xFF)
            p += 2
            if (len <= 0 || p + len > avcC.size) return null
            ppsList += avcC.copyOfRange(p, p + len)
            p += len
        }
        if (spsList.isEmpty() || ppsList.isEmpty()) return null
        val sps = spsList.first()
        val said = readSps { NalUnitUtil.parseSpsNalUnit(sps, 0, sps.size) } ?: return null
        val ok = SeekPreviewRules.isEightBitSdrAvc(
            profileIdc = said.profileIdc,
            bitDepthLumaMinus8 = said.bitDepthLumaMinus8,
            bitDepthChromaMinus8 = said.bitDepthChromaMinus8,
            colourPrimaries = colourPrimaries,
            transferCharacteristics = transfer,
        ) && isSdr(said.colorSpace, said.colorTransfer)
        return CodecConfig(
            csd0 = joinAnnexB(spsList + ppsList),
            nalLenSize = nalLenSize,
            width = said.width,
            height = said.height,
            pixel = said.pixelWidthHeightRatio,
            eightBitSdr = ok,
        )
    }

    /** Media3's own reading of it. A damaged one makes it throw. */
    private fun <T> readSps(read: () -> T): T? = try { read() } catch (e: RuntimeException) { null }

    /** What the video says itself: the container often leaves it out */
    private fun isSdr(space: Int, transfer: Int) =
        space != C.COLOR_SPACE_BT2020 && transfer != C.COLOR_TRANSFER_ST2084 && transfer != C.COLOR_TRANSFER_HLG

    fun parseHevcConfig(hvcC: ByteArray, colourPrimaries: Int? = null, transfer: Int? = null): CodecConfig? {
        if (hvcC.size < 23 || hvcC[0].toInt() != 1) return null
        val generalProfileIdc = hvcC[1].toInt() and 0x1F
        val bitDepthLumaMinus8 = hvcC[17].toInt() and 0x07
        val bitDepthChromaMinus8 = hvcC[18].toInt() and 0x07
        val nalLenSize = (hvcC[21].toInt() and 0x03) + 1
        val numArrays = hvcC[22].toInt() and 0xFF
        var p = 23
        val vps = ArrayList<ByteArray>()
        val sps = ArrayList<ByteArray>()
        val pps = ArrayList<ByteArray>()
        repeat(numArrays) {
            if (p + 3 > hvcC.size) return null
            val nalType = hvcC[p].toInt() and 0x3F
            val numNalus = ((hvcC[p + 1].toInt() and 0xFF) shl 8) or (hvcC[p + 2].toInt() and 0xFF)
            p += 3
            repeat(numNalus) {
                if (p + 2 > hvcC.size) return null
                val len = ((hvcC[p].toInt() and 0xFF) shl 8) or (hvcC[p + 1].toInt() and 0xFF)
                p += 2
                if (len <= 0 || p + len > hvcC.size) return null
                val data = hvcC.copyOfRange(p, p + len)
                p += len
                when (nalType) {
                    32 -> vps += data
                    33 -> sps += data
                    34 -> pps += data
                }
            }
        }
        if (sps.isEmpty() || pps.isEmpty()) return null
        val said = readSps { NalUnitUtil.parseH265SpsNalUnit(sps.first(), 0, sps.first().size, null) } ?: return null
        val ok = SeekPreviewRules.isEightBitSdrHevc(
            generalProfileIdc = generalProfileIdc,
            bitDepthLumaMinus8 = maxOf(bitDepthLumaMinus8, said.bitDepthLumaMinus8),
            bitDepthChromaMinus8 = maxOf(bitDepthChromaMinus8, said.bitDepthChromaMinus8),
            colourPrimaries = colourPrimaries,
            transferCharacteristics = transfer,
        ) && isSdr(said.colorSpace, said.colorTransfer)
        return CodecConfig(
            csd0 = joinAnnexB(vps + sps + pps),
            nalLenSize = nalLenSize,
            width = said.width,
            height = said.height,
            pixel = said.pixelWidthHeightRatio,
            eightBitSdr = ok,
        )
    }

    /** Converts length-prefixed MP4/MKV NALUs into Annex-B (`00 00 00 01`) for software `MediaCodec`. */
    fun lengthPrefixedToAnnexB(sample: ByteArray, nalLenSize: Int, stripPrefix: ByteArray? = null): ByteArray? {
        if (nalLenSize !in 1..4) return null
        val src = if (stripPrefix != null && stripPrefix.isNotEmpty()) stripPrefix + sample else sample
        var p = 0
        var total = 0
        while (p + nalLenSize <= src.size) {
            var len = 0
            for (i in 0 until nalLenSize) len = (len shl 8) or (src[p + i].toInt() and 0xFF)
            p += nalLenSize
            if (len < 0 || len > src.size - p) return null
            if (len > 0) total += 4 + len
            p += len
        }
        if (total == 0) return null
        val out = ByteArray(total)
        p = 0
        var wp = 0
        while (p + nalLenSize <= src.size) {
            var len = 0
            for (i in 0 until nalLenSize) len = (len shl 8) or (src[p + i].toInt() and 0xFF)
            p += nalLenSize
            if (len > 0) {
                ANNEX_B_START.copyInto(out, wp)
                wp += 4
                src.copyInto(out, wp, p, p + len)
                wp += len
            }
            p += len
        }
        return out
    }

    private fun joinAnnexB(nalus: List<ByteArray>): ByteArray {
        val total = nalus.sumOf { 4 + it.size }
        val out = ByteArray(total)
        var wp = 0
        for (nal in nalus) {
            ANNEX_B_START.copyInto(out, wp)
            wp += 4
            nal.copyInto(out, wp)
            wp += nal.size
        }
        return out
    }

    // -----------------------------------------------------------------------------------------------
    // MP4 parsing (stss + stsz + stsc + stco/co64 + stts + colr + avcC/hvcC)

    private class Box(val type: String, val from: Int, val to: Int)

    private fun mp4Boxes(b: ByteBuffer, from: Int, to: Int): List<Box> {
        val out = ArrayList<Box>()
        var at = from
        while (at + 8 <= to) {
            var size = b.getInt(at).toLong() and 0xFFFFFFFFL
            var head = 8
            if (size == 1L) {
                if (at + 16 > to) break
                size = b.getLong(at + 8)
                head = 16
            }
            if (size == 0L) size = (to - at).toLong()
            if (size < head || at + size > to) throw BorrowRefused("a box is broken")
            if (out.size >= MAX_PARTS) throw BorrowRefused("too many boxes")
            out += Box(fourCc(b, at + 4), at + head, (at + size).toInt())
            at += size.toInt()
        }
        return out
    }

    private fun fourCc(b: ByteBuffer, at: Int) = String(CharArray(4) { (b.get(at + it).toInt() and 0xFF).toChar() })

    private fun openMp4(bytes: BorrowBytes, head: ByteArray): SeekPreviewMedia {
        var at = 0L
        var steps = 0
        val moov: ByteArray
        while (true) {
            if (at >= bytes.size || ++steps > SeekPreviewRules.MAX_OPEN_STEPS) throw BorrowRefused("no moov index")
            val b = if (at + 16 <= head.size) ByteBuffer.wrap(head, at.toInt(), 16).slice() else ByteBuffer.wrap(bytes.read(at, 16))
            if (b.remaining() < 16) throw BorrowRefused("no moov index")
            var size = b.getInt(0).toLong() and 0xFFFFFFFFL
            if (size == 1L) size = b.getLong(8)
            if (fourCc(b, 4) == "moov") {
                if (size < 16 || size > MAX_INDEX_BYTES) throw BorrowRefused("moov index too large")
                moov = if (at + size <= head.size) head.copyOfRange(at.toInt(), (at + size).toInt()) else bytes.read(at, size.toInt())
                break
            }
            if (size < 8) throw BorrowRefused("no moov index")
            at += size
        }

        val b = ByteBuffer.wrap(moov)
        if (b.getInt(0) == 1) throw BorrowRefused("moov index too large")
        val top = mp4Boxes(b, 8, moov.size)
        val mvhd = top.firstOrNull { it.type == "mvhd" } ?: throw BorrowRefused("no mvhd")
        val mvhdLong = b.get(mvhd.from).toInt() == 1
        val movieScale = (b.getInt(mvhd.from + if (mvhdLong) 20 else 12).toLong() and 0xFFFFFFFFL).coerceAtLeast(1L)
        val movieDur = if (mvhdLong) b.getLong(mvhd.from + 24) else b.getInt(mvhd.from + 16).toLong() and 0xFFFFFFFFL
        val durationMs = movieDur * 1_000L / movieScale

        for (trak in top.filter { it.type == "trak" }) {
            fun find(vararg path: String): Box? = path.fold(trak as Box?) { box, t ->
                box?.let { mp4Boxes(b, it.from, it.to).firstOrNull { c -> c.type == t } }
            }
            val hdlr = find("mdia", "hdlr") ?: continue
            if (hdlr.to - hdlr.from < 12 || fourCc(b, hdlr.from + 8) != "vide") continue
            val stbl = find("mdia", "minf", "stbl")?.let { mp4Boxes(b, it.from, it.to).associateBy(Box::type) } ?: continue
            val stsd = stbl["stsd"] ?: continue
            if (stsd.to - stsd.from < 8) continue
            val entries = mp4Boxes(b, stsd.from + 8, stsd.to)
            val entry = entries.firstOrNull() ?: continue
            val codec = when (entry.type) {
                "avc1", "avc3" -> SeekVideoCodec.AVC
                "hvc1", "hev1" -> SeekVideoCodec.HEVC
                "dvh1", "dvhe", "dvav" -> throw BorrowRefused("dolby vision not supported")
                else -> throw BorrowRefused("unsupported video codec ${entry.type}")
            }
            if (entry.to - entry.from < 78) continue
            // (a phone's own video lies on its side, with a note to turn it)
            val tkhd = find("tkhd") ?: continue
            val turn = tkhd.from + if (b.get(tkhd.from).toInt() == 1) 52 else 40
            if (b.getInt(turn) <= 0 || b.getInt(turn + 4) != 0) throw BorrowRefused("a turned video")
            val childBoxes = mp4Boxes(b, entry.from + 78, entry.to)
            if (childBoxes.any { it.type == "dvcC" || it.type == "dvvC" || it.type == "sinf" }) {
                throw BorrowRefused("dolby vision or encrypted video")
            }
            var colourPrimaries: Int? = null
            var transfer: Int? = null
            childBoxes.firstOrNull { it.type == "colr" }?.let { colr ->
                if (colr.to - colr.from >= 10 && fourCc(b, colr.from) == "nclx") {
                    colourPrimaries = b.getShort(colr.from + 4).toInt() and 0xFFFF
                    transfer = b.getShort(colr.from + 6).toInt() and 0xFFFF
                }
            }
            val cfgBox = when (codec) {
                SeekVideoCodec.AVC -> childBoxes.firstOrNull { it.type == "avcC" }
                SeekVideoCodec.HEVC -> childBoxes.firstOrNull { it.type == "hvcC" }
            } ?: throw BorrowRefused("missing codec config box")
            val rawCfg = moov.copyOfRange(cfgBox.from, cfgBox.to)
            val cfg = when (codec) {
                SeekVideoCodec.AVC -> parseAvcConfig(rawCfg, colourPrimaries, transfer)
                SeekVideoCodec.HEVC -> parseHevcConfig(rawCfg, colourPrimaries, transfer)
            } ?: throw BorrowRefused("invalid codec config")
            if (!cfg.eightBitSdr) throw BorrowRefused("non-8-bit or HDR video")

            val mdhd = find("mdia", "mdhd") ?: continue
            val keyframes = parseMp4Keyframes(b, stbl, mdhd, find("edts", "elst"), movieScale)
            val pixel = childBoxes.firstOrNull { it.type == "pasp" && it.to - it.from >= 8 }?.let { b.getInt(it.from).toFloat() / b.getInt(it.from + 4) }
                ?.takeIf { it.isFinite() && it > 0f } ?: cfg.pixel
            return SeekPreviewMedia(
                isMp4 = true,
                codec = codec,
                width = cfg.width,
                height = cfg.height,
                aspect = cfg.width * pixel / cfg.height,
                durationMs = durationMs,
                fileSize = bytes.size,
                csd0 = cfg.csd0,
                nalLenSize = cfg.nalLenSize,
                keyframes = keyframes,
            )
        }
        throw BorrowRefused("no supported video track in MP4")
    }

    private fun parseMp4Keyframes(
        b: ByteBuffer,
        stbl: Map<String, Box>,
        mdhd: Box,
        elst: Box?,
        movieScale: Long,
    ): List<SeekKeyframe> {
        val stss = stbl["stss"] ?: throw BorrowRefused("MP4 missing stss sync table")
        val stsz = stbl["stsz"]?.from ?: throw BorrowRefused("MP4 missing stsz")
        val each = b.getInt(stsz + 4)
        val count = b.getInt(stsz + 8)
        if (count <= 0 || count > MAX_SAMPLES || each == 0 && stsz + 12 + 4 * count > b.capacity()) throw BorrowRefused("invalid MP4 sample count")
        val lengths = IntArray(count) { if (each != 0) each else b.getInt(stsz + 12 + 4 * it) }

        val far = stbl["co64"]
        val stco = (far ?: stbl["stco"])?.from ?: throw BorrowRefused("MP4 missing stco/co64")
        val chunks = b.getInt(stco + 4)
        val stsc = stbl["stsc"]?.from ?: throw BorrowRefused("MP4 missing stsc")
        val runs = b.getInt(stsc + 4)
        val offsets = LongArray(count)
        var sample = 0
        for (run in 0 until runs) {
            val first = b.getInt(stsc + 8 + 12 * run) - 1
            val per = b.getInt(stsc + 12 + 12 * run)
            val end = if (run + 1 < runs) b.getInt(stsc + 20 + 12 * run) - 1 else chunks
            if (end < first) throw BorrowRefused("invalid stsc")
            for (chunk in first until minOf(end, chunks)) {
                var place = if (far != null) b.getLong(stco + 8 + 8 * chunk) else b.getInt(stco + 8 + 4 * chunk).toLong() and 0xFFFFFFFFL
                repeat(minOf(per, count - sample)) {
                    offsets[sample] = place
                    place += lengths[sample++]
                }
            }
        }
        if (sample < count) throw BorrowRefused("incomplete stsc table")

        val scale = (b.getInt(mdhd.from + if (b.get(mdhd.from).toInt() == 1) 20 else 12).toLong() and 0xFFFFFFFFL).coerceAtLeast(1L)
        var shiftUs = 0L
        if (elst != null) {
            val wide = b.get(elst.from).toInt() == 1
            val step = if (wide) 20 else 12
            val entries = b.getInt(elst.from + 4)
            for (i in 0 until entries) {
                val e = elst.from + 8 + step * i
                val lasts = if (wide) b.getLong(e) else b.getInt(e).toLong() and 0xFFFFFFFFL
                val from = if (wide) b.getLong(e + 8) else b.getInt(e + 4).toLong()
                if (from == -1L) { shiftUs += lasts * 1_000_000L / movieScale; continue }
                if (i + 1 < entries) throw BorrowRefused("a video in several cuts") // (its times aren't the file's)
                shiftUs -= from * 1_000_000L / scale
            }
        }
        val stts = stbl["stts"]?.from ?: throw BorrowRefused("MP4 missing stts")
        val timesUs = LongArray(count)
        var t = 0L
        sample = 0
        for (run in 0 until b.getInt(stts + 4)) {
            val lasts = b.getInt(stts + 12 + 8 * run).toLong() and 0xFFFFFFFFL
            repeat(minOf(b.getInt(stts + 8 + 8 * run), count - sample)) {
                timesUs[sample++] = (t * 1_000_000L / scale + shiftUs).coerceAtLeast(0L)
                t += lasts
            }
        }
        if (sample < count) throw BorrowRefused("incomplete stts table")

        val syncCount = b.getInt(stss.from + 4)
        if (syncCount <= 0 || syncCount > count || stss.from + 8 + 4 * syncCount > stss.to) throw BorrowRefused("invalid stss")
        val out = ArrayList<SeekKeyframe>(syncCount)
        for (i in 0 until syncCount) {
            val idx = b.getInt(stss.from + 8 + 4 * i) - 1
            if (idx !in 0 until count) continue
            val len = lengths[idx]
            if (len <= 0 || len > SeekPreviewRules.MOST_FRAME_BYTES) continue
            out += SeekKeyframe(timesUs[idx], offsets[idx], len)
        }
        return out.sortedBy { it.timeUs }
    }

    // -----------------------------------------------------------------------------------------------
    // MKV parsing (Cues + Tracks + Colour + CodecPrivate)

    private fun ebmlId(b: ByteArray, at: Int): Pair<Long, Int>? {
        if (at >= b.size) return null
        val n = Integer.numberOfLeadingZeros((b[at].toInt() and 0xFF) shl 24) + 1
        if (n > 4) throw BorrowRefused("broken EBML id")
        return if (at + n > b.size) null else ebmlUint(b, at, n) to n
    }

    private fun ebmlSize(b: ByteArray, at: Int): Pair<Long, Int>? {
        if (at >= b.size) return null
        val n = Integer.numberOfLeadingZeros((b[at].toInt() and 0xFF) shl 24) + 1
        if (n > 8) throw BorrowRefused("broken EBML size")
        if (at + n > b.size) return null
        val v = ebmlUint(b, at, n) and ((1L shl (7 * n)) - 1L)
        return (if (v == (1L shl (7 * n)) - 1L) EBML_UNKNOWN else v) to n
    }

    private fun ebmlUint(b: ByteArray, at: Int, length: Int): Long {
        if (length > 8 || at + length > b.size) throw BorrowRefused("broken EBML number")
        var v = 0L
        for (i in at until at + length) v = (v shl 8) or (b[i].toLong() and 0xFF)
        return v
    }

    private class EbmlPart(val id: Long, val from: Int, val to: Int)

    private fun ebmlParts(b: ByteArray, from: Int, to: Int): List<EbmlPart> {
        val out = ArrayList<EbmlPart>()
        var at = from
        while (at < to) {
            val id = ebmlId(b, at) ?: break
            val size = ebmlSize(b, at + id.second) ?: break
            val start = at + id.second + size.second
            val end = if (size.first == EBML_UNKNOWN) to.toLong() else start + size.first
            if (end > to) throw BorrowRefused("broken EBML element")
            if (out.size >= MAX_PARTS) throw BorrowRefused("too many EBML elements")
            out += EbmlPart(id.first, start, end.toInt())
            at = end.toInt()
        }
        return out
    }

    private fun ebmlFloat(b: ByteArray, p: EbmlPart): Double =
        if (p.to - p.from == 4) java.lang.Float.intBitsToFloat(ebmlUint(b, p.from, 4).toInt()).toDouble()
        else java.lang.Double.longBitsToDouble(ebmlUint(b, p.from, 8))

    private fun openMkv(bytes: BorrowBytes, start: ByteArray): SeekPreviewMedia {
        fun at(place: Long, length: Int): ByteArray =
            if (place + length <= start.size) start.copyOfRange(place.toInt(), place.toInt() + length)
            else bytes.read(place, minOf(length.toLong(), bytes.size - place).toInt().also { if (it <= 0) throw BorrowRefused("MKV ends early") })

        val top = ebmlId(start, 0)?.let { id -> ebmlSize(start, id.second)?.let { id.second + it.second + it.first } }
            ?.takeIf { it in 1..4096 }?.toInt() ?: throw BorrowRefused("no EBML header")
        val segment = ebmlId(start, top)?.takeIf { it.first == EBML_SEGMENT } ?: throw BorrowRefused("no Segment")
        val body = top + segment.second + (ebmlSize(start, top + segment.second) ?: throw BorrowRefused("no Segment")).second.toLong()

        var info: ByteArray? = null
        var tracks: ByteArray? = null
        var cues: ByteArray? = null
        var cuesAt = -1L
        var place = body
        var steps = 0
        var firstCluster = -1L
        fun whole(offset: Long, headLen: Int, sz: Long): ByteArray {
            if (sz > MAX_INDEX_BYTES) throw BorrowRefused("MKV index too large")
            return at(offset + headLen, sz.toInt())
        }
        while (firstCluster < 0) {
            if (++steps > SeekPreviewRules.MAX_OPEN_STEPS || place >= bytes.size) throw BorrowRefused("no MKV cluster")
            val h = at(place, 12)
            val id = ebmlId(h, 0) ?: throw BorrowRefused("broken MKV header")
            val sz = ebmlSize(h, id.second) ?: throw BorrowRefused("broken MKV header")
            val headLen = id.second + sz.second
            if (id.first == EBML_CLUSTER) { firstCluster = place; break }
            if (sz.first == EBML_UNKNOWN) throw BorrowRefused("unknown-size MKV header")
            when (id.first) {
                EBML_INFO -> info = whole(place, headLen, sz.first)
                EBML_TRACKS -> tracks = whole(place, headLen, sz.first)
                EBML_CUES -> cues = whole(place, headLen, sz.first)
                EBML_SEEK_HEAD -> whole(place, headLen, sz.first).let { b ->
                    for (seek in ebmlParts(b, 0, b.size)) if (seek.id == 0x4DBBL) {
                        val say = ebmlParts(b, seek.from, seek.to)
                        val what = say.firstOrNull { it.id == 0x53ABL } ?: continue
                        val where = say.firstOrNull { it.id == 0x53ACL } ?: continue
                        if (ebmlUint(b, what.from, what.to - what.from) == EBML_CUES) {
                            cuesAt = (body + ebmlUint(b, where.from, where.to - where.from)).takeIf { it in body until bytes.size } ?: -1L
                        }
                    }
                }
            }
            place += headLen + sz.first
        }
        if (info == null || tracks == null) throw BorrowRefused("MKV missing Info or Tracks")
        if (cues == null) {
            if (cuesAt < 0 || ++steps > SeekPreviewRules.MAX_OPEN_STEPS) throw BorrowRefused("MKV missing Cues")
            val h = at(cuesAt, 12)
            val id = ebmlId(h, 0)?.takeIf { it.first == EBML_CUES } ?: throw BorrowRefused("MKV missing Cues")
            val sz = ebmlSize(h, id.second)?.takeIf { it.first != EBML_UNKNOWN } ?: throw BorrowRefused("MKV missing Cues")
            cues = whole(cuesAt, id.second + sz.second, sz.first)
        }

        val infoParts = ebmlParts(info, 0, info.size)
        val scale = infoParts.firstOrNull { it.id == 0x2AD7B1L }?.let { ebmlUint(info, it.from, it.to - it.from) } ?: 1_000_000L
        val durUnits = infoParts.firstOrNull { it.id == 0x4489L }?.let { ebmlFloat(info, it) } ?: throw BorrowRefused("MKV missing Duration")
        val durationMs = (durUnits * scale / 1_000_000.0).toLong()

        var chosen: SeekPreviewMedia? = null
        for (entry in ebmlParts(tracks, 0, tracks.size)) {
            if (entry.id != 0xAEL) continue
            val say = ebmlParts(tracks, entry.from, entry.to)
            fun num(id: Long) = say.firstOrNull { it.id == id }?.let { ebmlUint(tracks, it.from, it.to - it.from) }
            if (num(0x83L) != 1L) continue // TrackType == video
            val trackNum = num(0xD7L) ?: continue
            val codecId = say.firstOrNull { it.id == 0x86L }?.let { String(tracks, it.from, it.to - it.from, Charsets.ISO_8859_1) }.orEmpty()
            val codec = when (codecId) {
                "V_MPEG4/ISO/AVC" -> SeekVideoCodec.AVC
                "V_MPEGH/ISO/HEVC" -> SeekVideoCodec.HEVC
                else -> throw BorrowRefused("unsupported MKV video codec $codecId")
            }
            val videoPart = say.firstOrNull { it.id == 0xE0L } ?: throw BorrowRefused("MKV missing Video element")
            val vParts = ebmlParts(tracks, videoPart.from, videoPart.to)
            var primaries: Int? = null
            var transfer: Int? = null
            vParts.firstOrNull { it.id == 0x55B0L }?.let { col ->
                val cParts = ebmlParts(tracks, col.from, col.to)
                primaries = cParts.firstOrNull { it.id == 0x55BBL }?.let { ebmlUint(tracks, it.from, it.to - it.from).toInt() }
                transfer = cParts.firstOrNull { it.id == 0x55BAL }?.let { ebmlUint(tracks, it.from, it.to - it.from).toInt() }
            }
            // Reject Dolby Vision block addition mappings (dvcC / dvvC)
            if (say.any { it.id == 0x41E4L }) {
                val mapPart = say.first { it.id == 0x41E4L }
                val mapParts = ebmlParts(tracks, mapPart.from, mapPart.to)
                val typeId = mapParts.firstOrNull { it.id == 0x41E7L }?.let { ebmlUint(tracks, it.from, it.to - it.from) }
                val typeStr = mapParts.firstOrNull { it.id == 0x41A4L }?.let { String(tracks, it.from, it.to - it.from, Charsets.ISO_8859_1) }.orEmpty()
                if (typeId == 0x64766343L || typeId == 0x64767643L || typeId == 0x64766363L || typeId == 0x64767663L ||
                    typeStr.contains("dvc", ignoreCase = true) || typeStr.contains("dvv", ignoreCase = true)) {
                    throw BorrowRefused("dolby vision MKV not supported")
                }
            }
            val coding = say.firstOrNull { it.id == 0x6D80L }
            val stripPrefix = if (coding == null) null else parseStripPrefix(tracks, coding) ?: throw BorrowRefused("encrypted or unsupported MKV compression")
            val priv = say.firstOrNull { it.id == 0x63A2L }?.let { tracks.copyOfRange(it.from, it.to) }
                ?: throw BorrowRefused("MKV missing CodecPrivate")
            val cfg = when (codec) {
                SeekVideoCodec.AVC -> parseAvcConfig(priv, primaries, transfer)
                SeekVideoCodec.HEVC -> parseHevcConfig(priv, primaries, transfer)
            } ?: throw BorrowRefused("invalid MKV codec private")
            if (!cfg.eightBitSdr) throw BorrowRefused("non-8-bit or HDR MKV video")

            // Parse Cues for this video track (preserving earliest time per cluster)
            val byCluster = TreeMap<Long, SeekKeyframe>()
            for (cue in ebmlParts(cues, 0, cues.size)) {
                if (cue.id != 0xBBL) continue
                val cp = ebmlParts(cues, cue.from, cue.to)
                val timeUs = cp.firstOrNull { it.id == 0xB3L }?.let { ebmlUint(cues, it.from, it.to - it.from) * scale / 1_000L } ?: continue
                for (pos in cp) if (pos.id == 0xB7L) {
                    val pp = ebmlParts(cues, pos.from, pos.to)
                    val cueTrack = pp.firstOrNull { it.id == 0xF7L }?.let { ebmlUint(cues, it.from, it.to - it.from) }
                    if (cueTrack != null && cueTrack != trackNum) continue
                    val clusterPos = pp.firstOrNull { it.id == 0xF1L }?.let { body + ebmlUint(cues, it.from, it.to - it.from) } ?: continue
                    val relPos = pp.firstOrNull { it.id == 0xF0L }?.let { ebmlUint(cues, it.from, it.to - it.from) } ?: -1L
                    if (clusterPos in firstCluster until bytes.size) {
                        byCluster.putIfAbsent(clusterPos, SeekKeyframe(timeUs, clusterPos, -1, relPos))
                    }
                }
            }
            // (the size it's shown in; in other units than pixels it still says the shape)
            fun size(id: Long) = vParts.firstOrNull { it.id == id }?.let { ebmlUint(tracks, it.from, it.to - it.from) }?.takeIf { it > 0 }?.toFloat()
            val showsW = size(0x54B0L)
            val showsH = size(0x54BAL)
            chosen = SeekPreviewMedia(
                isMp4 = false,
                codec = codec,
                width = cfg.width,
                height = cfg.height,
                aspect = if (showsW != null && showsH != null) showsW / showsH else cfg.width * cfg.pixel / cfg.height,
                durationMs = durationMs,
                fileSize = bytes.size,
                csd0 = cfg.csd0,
                nalLenSize = cfg.nalLenSize,
                trackNumber = trackNum,
                contentStripPrefix = stripPrefix,
                keyframes = byCluster.values.sortedBy { it.timeUs },
            )
            break
        }
        return chosen ?: throw BorrowRefused("no supported video track in MKV")
    }

    private fun parseStripPrefix(b: ByteArray, coding: EbmlPart): ByteArray? {
        val one = ebmlParts(b, coding.from, coding.to).singleOrNull { it.id == 0x6240L } ?: return null
        val inner = ebmlParts(b, one.from, one.to)
        if (inner.any { it.id == 0x5035L }) return null // ContentEncryption
        val pack = inner.firstOrNull { it.id == 0x5034L } ?: return ByteArray(0)
        val say = ebmlParts(b, pack.from, pack.to)
        val way = say.firstOrNull { it.id == 0x4254L }?.let { ebmlUint(b, it.from, it.to - it.from) } ?: 0L
        if (way != 3L) return null
        return say.firstOrNull { it.id == 0x4255L }?.let { b.copyOfRange(it.from, it.to) } ?: ByteArray(0)
    }

    /**
     * The first keyframe of [trackNumber] from the Cluster that starts [data] on. [MkvFrameResult.NeedMore] when [data] ends before it does.
     * [data] is whatever a stranger's file holds: a broken one is [MkvFrameResult.Missing].
     */
    fun extractMkvVideoFrame(data: ByteArray, trackNumber: Long): MkvFrameResult = try {
        extract(data, trackNumber)
    } catch (e: BorrowRefused) {
        MkvFrameResult.Missing
    } catch (e: IndexOutOfBoundsException) {
        MkvFrameResult.Missing
    }

    private fun extract(data: ByteArray, trackNumber: Long): MkvFrameResult {
        var p = 0
        var groupEnd = -1L
        var clusterEnd = data.size
        val topId = ebmlId(data, p) ?: return MkvFrameResult.Missing
        if (topId.first == EBML_CLUSTER) {
            val topSz = ebmlSize(data, p + topId.second) ?: return MkvFrameResult.NeedMore(data.size * 2)
            p += topId.second + topSz.second
            if (topSz.first != EBML_UNKNOWN && p + topSz.first < clusterEnd) {
                clusterEnd = (p + topSz.first).toInt()
            }
        }
        while (p < clusterEnd) {
            val id = ebmlId(data, p) ?: return MkvFrameResult.Missing
            val sz = ebmlSize(data, p + id.second) ?: return MkvFrameResult.Missing
            val headLen = id.second + sz.second
            if (sz.first == EBML_UNKNOWN) return MkvFrameResult.Missing
            val whole = headLen + sz.first
            if (whole > Int.MAX_VALUE / 2) return MkvFrameResult.Missing
            if (id.first == EBML_GROUP) {
                groupEnd = p + whole
                p += headLen
                continue
            }
            if (id.first == EBML_SIMPLE || id.first == EBML_BLOCK) {
                if (sz.first < 5) return MkvFrameResult.Missing // (track, time and flags alone are four)
                if (p + headLen + 4 > data.size) {
                    return if (whole <= SeekPreviewRules.MOST_FRAME_BYTES) MkvFrameResult.NeedMore(p + whole.toInt()) else MkvFrameResult.Missing
                }
                val num = ebmlSize(data, p + headLen) ?: return MkvFrameResult.Missing
                if (num.first == trackNumber) {
                    val blockEnd = p + whole
                    if (blockEnd > data.size) {
                        return if (blockEnd <= SeekPreviewRules.MOST_FRAME_BYTES) MkvFrameResult.NeedMore(blockEnd.toInt()) else MkvFrameResult.Missing
                    }
                    val payloadStart = p + headLen + num.second + 3
                    if (payloadStart >= blockEnd.toInt()) return MkvFrameResult.Missing
                    // Reject laced video blocks (rare and unsupported for single-keyframe preview)
                    val flags = data[p + headLen + num.second + 2].toInt() and 0xFF
                    if ((flags and 0x06) != 0) return MkvFrameResult.Missing
                    if (id.first == EBML_SIMPLE && (flags and 0x80) == 0) {
                        p = blockEnd.toInt()
                        continue
                    }
                    if (id.first == EBML_BLOCK) {
                        // (a block in a group says it's no keyframe by naming the one it needs, after it)
                        if (groupEnd > data.size) return if (groupEnd <= SeekPreviewRules.MOST_FRAME_BYTES) MkvFrameResult.NeedMore(groupEnd.toInt()) else MkvFrameResult.Missing
                        if (ebmlParts(data, blockEnd.toInt(), groupEnd.toInt()).any { it.id == EBML_REFERENCE }) {
                            p = groupEnd.toInt()
                            continue
                        }
                    }
                    val payload = data.copyOfRange(payloadStart, blockEnd.toInt())
                    return MkvFrameResult.Ready(payload, blockEnd.toInt())
                }
            }
            if (p + whole > data.size) return MkvFrameResult.Missing
            p += whole.toInt()
        }
        return MkvFrameResult.Missing
    }
}
