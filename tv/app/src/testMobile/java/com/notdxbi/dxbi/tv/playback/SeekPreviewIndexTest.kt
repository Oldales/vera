package com.notdxbi.dxbi.tv.playback

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SeekPreviewIndexTest {
    private class MemoryBytes(private val data: ByteArray) : BorrowBytes {
        override val size: Long get() = data.size.toLong()
        override fun read(pieces: List<BorrowPiece>): List<ByteArray> =
            pieces.map { p -> data.copyOfRange(p.at.toInt(), minOf(p.end, size).toInt()) }
        override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
    }

    private fun box(type: String, payload: ByteArray): ByteArray {
        val bb = ByteBuffer.allocate(8 + payload.size)
        bb.putInt(8 + payload.size)
        bb.put(type.toByteArray(Charsets.ISO_8859_1))
        bb.put(payload)
        return bb.array()
    }

    private fun concat(vararg parts: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        parts.forEach(out::write)
        return out.toByteArray()
    }

    private fun makeAvcC(profileIdc: Int = 100): ByteArray {
        // Minimal avcC: 1 SPS (Baseline/Main/High 8-bit 4:2:0) + 1 PPS, 4-byte NAL length prefix
        val sps = byteArrayOf(0x67, profileIdc.toByte(), 0x00, 0x1E, 0x80.toByte(), 0x00)
        val pps = byteArrayOf(0x68, 0xCE.toByte(), 0x3C, 0x80.toByte())
        return byteArrayOf(
            1, profileIdc.toByte(), 0x00, 0x1E, 0xFF.toByte(), 0xE1.toByte(),
            0, sps.size.toByte(), *sps,
            1, 0, pps.size.toByte(), *pps,
        )
    }

    private fun makeHvcC(profileIdc: Int = 1, bitDepthMinus8: Int = 0): ByteArray {
        val vps = byteArrayOf(0x40, 0x01, 0x0C)
        val sps = byteArrayOf(0x42, 0x01, 0x01)
        val pps = byteArrayOf(0x44, 0x01, 0xC0.toByte())
        val out = ByteArrayOutputStream()
        val head = ByteArray(23)
        head[0] = 1
        head[1] = profileIdc.toByte()
        head[16] = 1 // 4:2:0
        head[17] = bitDepthMinus8.toByte()
        head[18] = bitDepthMinus8.toByte()
        head[21] = 0x03 // nalLenSize = 4
        head[22] = 3 // VPS, SPS, PPS arrays
        out.write(head)
        for ((type, nal) in listOf(32 to vps, 33 to sps, 34 to pps)) {
            out.write(byteArrayOf(type.toByte(), 0, 1, 0, nal.size.toByte()))
            out.write(nal)
        }
        return out.toByteArray()
    }

    private fun syntheticMp4(
        sampleEntryType: String = "avc1",
        codecBoxType: String = "avcC",
        codecBoxPayload: ByteArray = makeAvcC(),
        width: Int = 854,
        height: Int = 480,
        colr: ByteArray? = null,
    ): ByteArray {
        val ftyp = box("ftyp", "isom\u0000\u0000\u0200isom".toByteArray(Charsets.ISO_8859_1))
        val mvhd = box("mvhd", ByteBuffer.allocate(100).apply {
            put(0); put(0); put(0); put(0)
            putInt(0); putInt(0)
            putInt(1000) // timescale
            putInt(20_000) // duration 20s
        }.array())
        val hdlr = box("hdlr", ByteBuffer.allocate(24).apply {
            putInt(0); putInt(0)
            put("vide".toByteArray(Charsets.ISO_8859_1))
        }.array())
        val mdhd = box("mdhd", ByteBuffer.allocate(24).apply {
            putInt(0); putInt(0); putInt(0)
            putInt(1000) // timescale
            putInt(20_000)
        }.array())
        val entryBody = ByteBuffer.allocate(78).apply {
            put(ByteArray(24))
            putShort(width.toShort())
            putShort(height.toShort())
        }.array()
        val extra = if (colr != null) concat(box(codecBoxType, codecBoxPayload), box("colr", colr)) else box(codecBoxType, codecBoxPayload)
        val stsd = box("stsd", concat(ByteArray(4), ByteBuffer.allocate(4).putInt(1).array(), box(sampleEntryType, concat(entryBody, extra))))
        val stts = box("stts", ByteBuffer.allocate(16).apply { putInt(0); putInt(1); putInt(4); putInt(5_000) }.array())
        val stsc = box("stsc", ByteBuffer.allocate(20).apply { putInt(0); putInt(1); putInt(1); putInt(1); putInt(1) }.array())
        val stsz = box("stsz", ByteBuffer.allocate(28).apply {
            putInt(0); putInt(0); putInt(4)
            putInt(100); putInt(50); putInt(120); putInt(60)
        }.array())
        val stss = box("stss", ByteBuffer.allocate(16).apply { putInt(0); putInt(2); putInt(1); putInt(3) }.array())
        val mdatOffset = ftyp.size + 8 + mvhd.size // placeholder recomputed below
        val stcoBuf = ByteBuffer.allocate(24).apply { putInt(0); putInt(4); putInt(0); putInt(0); putInt(0); putInt(0) }
        val stbl = box("stbl", concat(stsd, stts, stsc, stsz, stss, box("stco", stcoBuf.array())))
        val minf = box("minf", stbl)
        val mdia = box("mdia", concat(mdhd, hdlr, minf))
        val trak = box("trak", mdia)
        val moovSize = 8 + mvhd.size + trak.size
        val base = ftyp.size + moovSize + 8
        val stcoFinal = ByteBuffer.allocate(24).apply {
            putInt(0); putInt(4)
            putInt(base); putInt(base + 100); putInt(base + 150); putInt(base + 270)
        }.array()
        val stblFinal = box("stbl", concat(stsd, stts, stsc, stsz, stss, box("stco", stcoFinal)))
        val moov = box("moov", concat(mvhd, box("trak", box("mdia", concat(mdhd, hdlr, box("minf", stblFinal))))))
        assertEquals(moovSize, moov.size)
        val mdat = box("mdat", ByteArray(330))
        return concat(ftyp, moov, mdat)
    }

    @Test
    fun parsesMp4KeyframesAndAnnexB() {
        val file = syntheticMp4()
        val media = SeekPreviewIndex.open(MemoryBytes(file))
        assertTrue(media.isMp4)
        assertEquals(SeekVideoCodec.AVC, media.codec)
        assertEquals(854, media.width)
        assertEquals(480, media.height)
        assertEquals(20_000L, media.durationMs)
        assertEquals(2, media.keyframes.size)
        assertEquals(0L, media.keyframes[0].timeUs)
        assertEquals(100, media.keyframes[0].length)
        assertEquals(10_000_000L, media.keyframes[1].timeUs)
        assertEquals(120, media.keyframes[1].length)
        assertEquals(4, media.nalLenSize)
        assertNotNull(media.keyframeForSlot(1))
        assertEquals(media.keyframes[1].offset, media.keyframeForSlot(1)!!.offset)
    }

    @Test(expected = BorrowRefused::class)
    fun rejectsMp4Main10Hevc() {
        SeekPreviewIndex.open(MemoryBytes(syntheticMp4("hvc1", "hvcC", makeHvcC(profileIdc = 2, bitDepthMinus8 = 2))))
    }

    @Test(expected = BorrowRefused::class)
    fun rejectsMp4HdrPqColour() {
        val colr = ByteBuffer.allocate(11).apply {
            put("nclx".toByteArray(Charsets.ISO_8859_1))
            putShort(9) // BT.2020
            putShort(16) // PQ
            putShort(9)
            put(0)
        }.array()
        SeekPreviewIndex.open(MemoryBytes(syntheticMp4(colr = colr)))
    }

    @Test(expected = BorrowRefused::class)
    fun rejectsMp4DolbyVision() {
        SeekPreviewIndex.open(MemoryBytes(syntheticMp4("dvh1", "hvcC", makeHvcC())))
    }

    @Test(expected = BorrowRefused::class)
    fun rejectsMp4Above720p() {
        SeekPreviewIndex.open(MemoryBytes(syntheticMp4(width = 1920, height = 1080)))
    }

    @Test
    fun avccAndHvccConfigValidation() {
        val avcOk = SeekPreviewIndex.parseAvcConfig(makeAvcC(100))!!
        assertTrue(avcOk.eightBitSdr)
        assertEquals(4, avcOk.nalLenSize)
        assertArrayEquals(byteArrayOf(0, 0, 0, 1), avcOk.csd0.copyOfRange(0, 4))

        val hevcOk = SeekPreviewIndex.parseHevcConfig(makeHvcC(1, 0))!!
        assertTrue(hevcOk.eightBitSdr)
        val hevc10 = SeekPreviewIndex.parseHevcConfig(makeHvcC(2, 2))!!
        assertFalse(hevc10.eightBitSdr)
    }

    @Test
    fun lengthPrefixedConvertsToAnnexB() {
        val sample = byteArrayOf(0, 0, 0, 3, 0x65, 0x11, 0x22, 0, 0, 0, 2, 0x41, 0x33)
        val annex = SeekPreviewIndex.lengthPrefixedToAnnexB(sample, 4)!!
        assertArrayEquals(
            byteArrayOf(0, 0, 0, 1, 0x65, 0x11, 0x22, 0, 0, 0, 1, 0x41, 0x33),
            annex,
        )
        // Truncated/invalid length prefix is rejected cleanly
        val bad = byteArrayOf(0, 0, 0, 99, 0x65, 0x11)
        assertEquals(null, SeekPreviewIndex.lengthPrefixedToAnnexB(bad, 4))
    }

    @Test
    fun extractsMkvKeyframeAndDetectsTruncation() {
        fun elem(id: ByteArray, body: ByteArray): ByteArray =
            concat(id, byteArrayOf((0x80 or body.size).toByte()), body)

        val nonKey = elem(byteArrayOf(0xA3.toByte()), byteArrayOf(0x81.toByte(), 0, 0, 0x00, 0x01, 0x02))
        val keyPayload = byteArrayOf(0, 0, 0, 4, 0x65, 0xAA.toByte(), 0xBB.toByte(), 0xCC.toByte())
        val keyBlock = elem(byteArrayOf(0xA3.toByte()), concat(byteArrayOf(0x81.toByte(), 0, 10, 0x80.toByte()), keyPayload))
        val cluster = elem(byteArrayOf(0x1F, 0x43, 0xB6.toByte(), 0x75), concat(elem(byteArrayOf(0xE7.toByte()), byteArrayOf(0)), nonKey, keyBlock))

        val ready = SeekPreviewIndex.extractMkvVideoFrame(cluster, trackNumber = 1L)
        assertTrue(ready is MkvFrameResult.Ready)
        assertArrayEquals(keyPayload, (ready as MkvFrameResult.Ready).payload)

        val truncated = cluster.copyOf(cluster.size - 3)
        val more = SeekPreviewIndex.extractMkvVideoFrame(truncated, trackNumber = 1L)
        assertTrue(more is MkvFrameResult.NeedMore)
        assertEquals(cluster.size, (more as MkvFrameResult.NeedMore).neededBytes)
    }

    private fun ebmlElem(id: ByteArray, payload: ByteArray): ByteArray {
        val len = payload.size
        val vint = if (len < 127) byteArrayOf((0x80 or len).toByte())
        else byteArrayOf((0x40 or (len shr 8)).toByte(), (len and 0xFF).toByte())
        return concat(id, vint, payload)
    }

    private fun u32Bytes(v: Long): ByteArray = ByteBuffer.allocate(4).putInt(v.toInt()).array()

    @Test
    fun parsesSyntheticMkvCues() {
        val ebmlHeader = ebmlElem(byteArrayOf(0x1A, 0x45, 0xDF.toByte(), 0xA3.toByte()), byteArrayOf(0x42, 0x86.toByte(), 0x81.toByte(), 1))
        val durBytes = ByteBuffer.allocate(8).putDouble(20_000.0).array()
        val info = ebmlElem(
            byteArrayOf(0x15, 0x49, 0xA9.toByte(), 0x66),
            concat(ebmlElem(byteArrayOf(0x2A, 0xD7.toByte(), 0xB1.toByte()), u32Bytes(1_000_000)), ebmlElem(byteArrayOf(0x44, 0x89.toByte()), durBytes)),
        )
        val video = ebmlElem(
            byteArrayOf(0xE0.toByte()),
            concat(ebmlElem(byteArrayOf(0xB0.toByte()), byteArrayOf(0x03, 0x56)), ebmlElem(byteArrayOf(0xBA.toByte()), byteArrayOf(0x01, 0xE0.toByte()))),
        )
        val trackEntry = ebmlElem(
            byteArrayOf(0xAE.toByte()),
            concat(
                ebmlElem(byteArrayOf(0xD7.toByte()), byteArrayOf(1)),
                ebmlElem(byteArrayOf(0x83.toByte()), byteArrayOf(1)),
                ebmlElem(byteArrayOf(0x86.toByte()), "V_MPEG4/ISO/AVC".toByteArray(Charsets.ISO_8859_1)),
                ebmlElem(byteArrayOf(0x63, 0xA2.toByte()), makeAvcC(100)),
                video,
            ),
        )
        val tracks = ebmlElem(byteArrayOf(0x16, 0x54, 0xAE.toByte(), 0x6B), trackEntry)
        val cluster0 = ebmlElem(byteArrayOf(0x1F, 0x43, 0xB6.toByte(), 0x75), ebmlElem(byteArrayOf(0xE7.toByte()), byteArrayOf(0)))
        val cluster1 = ebmlElem(byteArrayOf(0x1F, 0x43, 0xB6.toByte(), 0x75), ebmlElem(byteArrayOf(0xE7.toByte()), byteArrayOf(10)))
        // Placeholder cues to get exact segment-relative cluster offsets
        fun makeCues(pos0: Long, pos1: Long) = ebmlElem(
            byteArrayOf(0x1C, 0x53, 0xBB.toByte(), 0x6B),
            concat(
                ebmlElem(byteArrayOf(0xBB.toByte()), concat(ebmlElem(byteArrayOf(0xB3.toByte()), u32Bytes(0)), ebmlElem(byteArrayOf(0xB7.toByte()), concat(ebmlElem(byteArrayOf(0xF7.toByte()), byteArrayOf(1)), ebmlElem(byteArrayOf(0xF1.toByte()), u32Bytes(pos0)))))),
                ebmlElem(byteArrayOf(0xBB.toByte()), concat(ebmlElem(byteArrayOf(0xB3.toByte()), u32Bytes(10_000)), ebmlElem(byteArrayOf(0xB7.toByte()), concat(ebmlElem(byteArrayOf(0xF7.toByte()), byteArrayOf(1)), ebmlElem(byteArrayOf(0xF1.toByte()), u32Bytes(pos1)))))),
            ),
        )
        val dummyCues = makeCues(0, 0)
        val c0Rel = (info.size + tracks.size + dummyCues.size).toLong()
        val c1Rel = c0Rel + cluster0.size
        val realCues = makeCues(c0Rel, c1Rel)
        val segBody = concat(info, tracks, realCues, cluster0, cluster1)
        val mkv = concat(ebmlHeader, ebmlElem(byteArrayOf(0x18, 0x53, 0x80.toByte(), 0x67), segBody))

        val media = SeekPreviewIndex.open(MemoryBytes(mkv))
        assertFalse(media.isMp4)
        assertEquals(SeekVideoCodec.AVC, media.codec)
        assertEquals(854, media.width)
        assertEquals(480, media.height)
        assertEquals(20_000L, media.durationMs)
        assertEquals(2, media.keyframes.size)
        assertEquals(0L, media.keyframes[0].timeUs)
        assertEquals(10_000_000L, media.keyframes[1].timeUs)
    }
}
