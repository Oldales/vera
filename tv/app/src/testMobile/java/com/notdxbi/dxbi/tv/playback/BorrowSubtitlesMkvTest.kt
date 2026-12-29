package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.MimeTypes
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.util.zip.Deflater
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * JVM tests for [BorrowSubtitleMkv] against synthetic MKV files:
 * variable cluster headers (5..12 bytes), SRT, ASS + signs + fonts, WebVTT, zlib, header stripping,
 * blocks > 512 B (2nd pass), missing CueDuration -> BlockDuration, missing both dropped,
 * unindexed tracks refused, damaged cluster magic refused, zlib bombs refused, out-of-bounds refused,
 * and single-range servers refused.
 */
class BorrowSubtitlesMkvTest {

    // ---- EBML helpers ----

    private fun idBytes(id: Long): ByteArray {
        val len = when {
            id <= 0xFFL -> 1
            id <= 0xFFFFL -> 2
            id <= 0xFFFFFFL -> 3
            else -> 4
        }
        return ByteArray(len) { i -> ((id ushr (8 * (len - 1 - i))) and 0xFF).toByte() }
    }

    private fun vintSize(size: Long, width: Int): ByteArray {
        val out = ByteArray(width)
        val marker = 1L shl (7 * width)
        val v = marker or size
        for (i in 0 until width) out[i] = ((v ushr (8 * (width - 1 - i))) and 0xFF).toByte()
        return out
    }

    private fun minVintWidth(size: Long): Int = when {
        size < 0x7FL -> 1
        size < 0x3FFFL -> 2
        size < 0x1FFFFFL -> 3
        size < 0x0FFFFFFFL -> 4
        else -> 8
    }

    private fun el(id: Long, body: ByteArray, sizeWidth: Int = minVintWidth(body.size.toLong())): ByteArray =
        idBytes(id) + vintSize(body.size.toLong(), sizeWidth) + body

    private fun uintBytes(v: Long): ByteArray {
        val len = when {
            v <= 0xFFL -> 1
            v <= 0xFFFFL -> 2
            v <= 0xFFFFFFL -> 3
            v <= 0xFFFFFFFFL -> 4
            else -> 8
        }
        return ByteArray(len) { i -> ((v ushr (8 * (len - 1 - i))) and 0xFF).toByte() }
    }

    private fun float64(v: Double): ByteArray = ByteBuffer.allocate(8).putDouble(v).array()

    private fun concat(vararg parts: ByteArray): ByteArray {
        val out = ByteArrayOutputStream()
        for (p in parts) out.write(p)
        return out.toByteArray()
    }

    private fun simpleBlock(trackNo: Long, relTime: Int, payload: ByteArray): ByteArray {
        val head = concat(vintSize(trackNo, 1), byteArrayOf((relTime shr 8).toByte(), relTime.toByte(), 0x80.toByte()))
        return el(0xA3L, head + payload)
    }

    private fun blockGroup(trackNo: Long, relTime: Int, payload: ByteArray, blockDurationMs: Long?): ByteArray {
        val blkHead = concat(vintSize(trackNo, 1), byteArrayOf((relTime shr 8).toByte(), relTime.toByte(), 0x00.toByte()))
        val blk = el(0xA1L, blkHead + payload)
        val body = if (blockDurationMs != null) blk + el(0x9BL, uintBytes(blockDurationMs)) else blk
        return el(0xA0L, body)
    }

    private fun zlib(data: ByteArray): ByteArray {
        val deflater = Deflater()
        deflater.setInput(data)
        deflater.finish()
        val out = ByteArrayOutputStream()
        val buf = ByteArray(1024)
        while (!deflater.finished()) {
            val n = deflater.deflate(buf)
            if (n > 0) out.write(buf, 0, n)
        }
        deflater.end()
        return out.toByteArray()
    }

    private data class TrackSpec(
        val number: Long,
        val codecId: String,
        val lang: String = "eng",
        val name: String = "",
        val codecPrivate: ByteArray = ByteArray(0),
        val compAlgo: Long? = null,
        val compSettings: ByteArray? = null,
    )

    private data class CueSpec(
        val trackNo: Long,
        val timeMs: Long,
        val cueDurationMs: Long?,
        val clusterIndex: Int,
        val blockBytes: ByteArray,
    )

    private data class AttachmentSpec(val name: String, val mime: String, val data: ByteArray)

    private fun buildMkv(
        durationMs: Double,
        tracks: List<TrackSpec>,
        clusterSizeWidths: List<Int>,
        cues: List<CueSpec>,
        attachments: List<AttachmentSpec> = emptyList(),
        omitRelPos: Boolean = false,
        corruptClusterMagicIndex: Int = -1,
        extraBlocksBeforeSub: Int = 0,
    ): ByteArray {
        val ebml = el(0x1A45DFA3L, concat(el(0x4286L, uintBytes(1)), el(0x4282L, "matroska".toByteArray())))
        val info = el(0x1549A966L, concat(el(0x2AD7B1L, uintBytes(1_000_000L)), el(0x4489L, float64(durationMs))))
        val trackEntries = tracks.map { t ->
            val enc = if (t.compAlgo != null) {
                val compChildren = if (t.compSettings != null) {
                    concat(el(0x4254L, uintBytes(t.compAlgo)), el(0x4255L, t.compSettings))
                } else {
                    el(0x4254L, uintBytes(t.compAlgo))
                }
                el(0x6D80L, el(0x6240L, el(0x5034L, compChildren)))
            } else ByteArray(0)
            el(
                0xAEL,
                concat(
                    el(0xD7L, uintBytes(t.number)),
                    el(0x83L, uintBytes(0x11L)),
                    el(0x86L, t.codecId.toByteArray(Charsets.ISO_8859_1)),
                    el(0x22B59CL, t.lang.toByteArray(Charsets.ISO_8859_1)),
                    if (t.name.isNotEmpty()) el(0x536EL, t.name.toByteArray(Charsets.UTF_8)) else ByteArray(0),
                    if (t.codecPrivate.isNotEmpty()) el(0x63A2L, t.codecPrivate) else ByteArray(0),
                    enc,
                ),
            )
        }
        val tracksEl = el(0x1654AE6BL, concat(*trackEntries.toTypedArray()))
        val attachEl = if (attachments.isEmpty()) ByteArray(0) else {
            val files = attachments.map { a ->
                el(
                    0x61A7L,
                    concat(
                        el(0x466EL, a.name.toByteArray(Charsets.UTF_8)),
                        el(0x4660L, a.mime.toByteArray(Charsets.UTF_8)),
                        el(0x465CL, a.data),
                    ),
                )
            }
            el(0x1941A469L, concat(*files.toTypedArray()))
        }

        // Build clusters with explicit size VINT widths (1..8 => 5..12 byte cluster headers!)
        val segBodyHead = concat(info, tracksEl, attachEl)
        val clusterBodies = ArrayList<ByteArray>()
        val clusterRelOffsets = ArrayList<Long>()
        val cuePoints = ArrayList<ByteArray>()
        var cursor = segBodyHead.size.toLong()

        for (ci in clusterSizeWidths.indices) {
            val w = clusterSizeWidths[ci]
            val bodyOut = ByteArrayOutputStream()
            bodyOut.write(el(0xE7L, uintBytes(ci * 10_000L)))
            repeat(extraBlocksBeforeSub) {
                bodyOut.write(simpleBlock(99L, 0, ByteArray(16) { 0x42 }))
            }
            for (c in cues.filter { it.clusterIndex == ci }) {
                val relPos = bodyOut.size().toLong()
                bodyOut.write(c.blockBytes)
                val posChildren = ArrayList<ByteArray>()
                posChildren += el(0xF7L, uintBytes(c.trackNo))
                posChildren += el(0xF1L, uintBytes(cursor))
                if (!omitRelPos) posChildren += el(0xF0L, uintBytes(relPos))
                if (c.cueDurationMs != null) posChildren += el(0xB2L, uintBytes(c.cueDurationMs))
                cuePoints += el(
                    0xBBL,
                    concat(
                        el(0xB3L, uintBytes(c.timeMs)),
                        el(0xB7L, concat(*posChildren.toTypedArray())),
                    ),
                )
            }
            val cBody = bodyOut.toByteArray()
            val cId = if (ci == corruptClusterMagicIndex) byteArrayOf(0x1F, 0x43, 0xB6.toByte(), 0x76) else idBytes(0x1F43B675L)
            val clusterEl = cId + vintSize(cBody.size.toLong(), w) + cBody
            clusterRelOffsets += cursor
            clusterBodies += clusterEl
            cursor += clusterEl.size.toLong()
        }

        val cuesEl = el(0x1C53BB6BL, concat(*cuePoints.toTypedArray()))
        val segPayload = concat(segBodyHead, *clusterBodies.toTypedArray(), cuesEl)
        val cuesRelOffset = (segBodyHead.size + clusterBodies.sumOf { it.size }).toLong()
        val seekEntry = el(0x4DBBL, concat(el(0x53ABL, idBytes(0x1C53BB6BL)), el(0x53ACL, uintBytes(cuesRelOffset))))
        val seekHead = el(0x114D9B74L, seekEntry)

        // Rebuild with SeekHead included in segment body offsets.
        val segBodyHead2 = concat(seekHead, info, tracksEl, attachEl)
        val shift = seekHead.size.toLong()
        val cuePoints2 = ArrayList<ByteArray>()
        var cursor2 = segBodyHead2.size.toLong()
        for (ci in clusterSizeWidths.indices) {
            val bodyOut = ByteArrayOutputStream()
            bodyOut.write(el(0xE7L, uintBytes(ci * 10_000L)))
            repeat(extraBlocksBeforeSub) {
                bodyOut.write(simpleBlock(99L, 0, ByteArray(16) { 0x42 }))
            }
            for (c in cues.filter { it.clusterIndex == ci }) {
                val relPos = bodyOut.size().toLong()
                bodyOut.write(c.blockBytes)
                val posChildren = ArrayList<ByteArray>()
                posChildren += el(0xF7L, uintBytes(c.trackNo))
                posChildren += el(0xF1L, uintBytes(cursor2))
                if (!omitRelPos) posChildren += el(0xF0L, uintBytes(relPos))
                if (c.cueDurationMs != null) posChildren += el(0xB2L, uintBytes(c.cueDurationMs))
                cuePoints2 += el(
                    0xBBL,
                    concat(
                        el(0xB3L, uintBytes(c.timeMs)),
                        el(0xB7L, concat(*posChildren.toTypedArray())),
                    ),
                )
            }
            val cBody = bodyOut.toByteArray()
            val clusterHeaderLen = 4 + clusterSizeWidths[ci]
            cursor2 += clusterHeaderLen + cBody.size.toLong()
        }
        val cuesEl2 = el(0x1C53BB6BL, concat(*cuePoints2.toTypedArray()))
        val finalSeekEntry = el(0x4DBBL, concat(el(0x53ABL, idBytes(0x1C53BB6BL)), el(0x53ACL, uintBytes(cursor2))))
        val finalSeekHead = el(0x114D9B74L, finalSeekEntry)
        val pad = finalSeekHead.size - seekHead.size
        assertEquals(0, pad) // ensure SeekHead length stayed stable
        val _unused = shift
        val segment = el(0x18538067L, concat(finalSeekHead, info, tracksEl, attachEl, *clusterBodies.toTypedArray(), cuesEl2))
        return ebml + segment
    }

    private class FakeBytes(private val data: ByteArray, private val singleRangeOnly: Boolean = false) : BorrowBytes {
        var requests = 0
        var bytesRead = 0L
        override val size: Long get() = data.size.toLong()
        override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
            requests++
            if (singleRangeOnly && pieces.size > 1) throw BorrowRefused("the link sends one piece at a time")
            return pieces.map { p ->
                val end = minOf(p.end, data.size.toLong()).toInt()
                val from = p.at.toInt().coerceIn(0, data.size)
                val out = data.copyOfRange(from, end)
                bytesRead += out.size
                out
            }
        }
        override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
    }

    @Test
    fun variableClusterHeaderLengths5To12BytesSrtAndMissingDurations() {
        val mkv = buildMkv(
            durationMs = 60_000.0,
            tracks = listOf(TrackSpec(3, "S_TEXT/UTF8", lang = "eng", name = "English SRT")),
            // VINT widths 1, 2, 4, 8 -> cluster header lengths 5, 6, 8, 12 bytes!
            clusterSizeWidths = listOf(1, 2, 4, 8),
            cues = listOf(
                CueSpec(3, 1_000, 2_000, 0, simpleBlock(3, 1_000, "First line\u0000".toByteArray())),
                CueSpec(3, 10_000, null, 1, blockGroup(3, 0, "From BlockDuration".toByteArray(), blockDurationMs = 1_500)),
                CueSpec(3, 20_000, null, 2, simpleBlock(3, 0, "No duration at all".toByteArray())),
                CueSpec(3, 30_000, 2_500, 3, simpleBlock(3, 0, "Twelve byte header".toByteArray())),
            ),
            extraBlocksBeforeSub = 2,
        )
        val bytes = FakeBytes(mkv)
        val idx = BorrowSubtitleMkv.openIndex(bytes)!!
        assertEquals(60_000L, idx.durationMs)
        assertEquals(1, idx.tracks.size)
        val result = BorrowSubtitleMkv.fetchTrack(bytes, idx, idx.tracks[0])
        assertEquals(MimeTypes.APPLICATION_SUBRIP, result.mime)
        val srt = String(result.bytes, Charsets.UTF_8)
        assertTrue(srt.contains("First line"))
        assertTrue(srt.contains("00:00:01,000 --> 00:00:03,000"))
        assertTrue(srt.contains("From BlockDuration"))
        assertTrue(srt.contains("00:00:10,000 --> 00:00:11,500"))
        assertFalse("cue without BlockDuration or CueDuration must be dropped", srt.contains("No duration at all"))
        assertTrue(srt.contains("Twelve byte header"))
        assertTrue(srt.contains("00:00:30,000 --> 00:00:32,500"))
    }

    @Test
    fun assWithSignsFontsAndFontsPostedBeforeReturn() {
        val assHead = """
            [Script Info]
            PlayResX: 1920
            PlayResY: 1080
            [V4+ Styles]
            Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
            Style: Default,MyTestFont,60,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,2,0,2,20,20,20,1
            [Events]
            Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
        """.trimIndent().toByteArray(Charsets.UTF_8)
        val fontBytes = ByteArray(1024) { (it % 251).toByte() }
        val mkv = buildMkv(
            durationMs = 30_000.0,
            tracks = listOf(TrackSpec(4, "S_TEXT/ASS", lang = "jpn", name = "Styled ASS", codecPrivate = assHead)),
            clusterSizeWidths = listOf(1),
            cues = listOf(
                CueSpec(4, 2_000, 3_000, 0, simpleBlock(4, 2_000, "0,0,Default,,0,0,0,,{\\pos(960,180)}SIGN".toByteArray())),
            ),
            attachments = listOf(AttachmentSpec("MyTestFont.ttf", "font/ttf", fontBytes)),
        )
        val bytes = FakeBytes(mkv)
        val idx = BorrowSubtitleMkv.openIndex(bytes)!!
        val events = ArrayList<String>()
        val result = BorrowSubtitleMkv.fetchTrack(bytes, idx, idx.tracks[0], onFonts = { fonts ->
            for ((name, data) in fonts) {
                assertEquals("MyTestFont.ttf", name)
                assertEquals(1024, data.size)
                events += "font:$name"
            }
        })
        events += "returned"
        assertEquals(listOf("font:MyTestFont.ttf", "returned"), events)
        assertEquals(MimeTypes.TEXT_SSA, result.mime)
        val ass = String(result.bytes, Charsets.UTF_8)
        assertTrue(ass.contains("Dialogue: 0,0:00:02.00,0:00:05.00,Default,,0,0,0,,{\\pos(960,180)}SIGN"))
    }

    @Test
    fun webvttZlibAndHeaderStrippingWork() {
        val longText = "Long subtitle line " + "x".repeat(900)
        val compressed = zlib("Compressed hello\u0000".toByteArray())
        val mkv = buildMkv(
            durationMs = 30_000.0,
            tracks = listOf(
                TrackSpec(2, "S_TEXT/UTF8", lang = "eng", name = "Zlib SRT", compAlgo = 0L),
                TrackSpec(3, "S_TEXT/UTF8", lang = "spa", name = "Stripped SRT", compAlgo = 3L, compSettings = "PRE:".toByteArray()),
                TrackSpec(4, "S_TEXT/WEBVTT", lang = "fra", name = "French VTT"),
            ),
            clusterSizeWidths = listOf(1),
            cues = listOf(
                CueSpec(2, 1_000, 1_000, 0, simpleBlock(2, 0, compressed)),
                CueSpec(3, 2_000, 1_000, 0, simpleBlock(3, 0, "body".toByteArray())),
                CueSpec(4, 3_000, 2_000, 0, simpleBlock(4, 0, longText.toByteArray())),
            ),
        )
        val bytes = FakeBytes(mkv)
        val idx = BorrowSubtitleMkv.openIndex(bytes)!!
        assertEquals(3, idx.tracks.size)
        val z = String(BorrowSubtitleMkv.fetchTrack(bytes, idx, idx.tracks[0]).bytes, Charsets.UTF_8)
        assertTrue(z.contains("Compressed hello"))
        val s = String(BorrowSubtitleMkv.fetchTrack(bytes, idx, idx.tracks[1]).bytes, Charsets.UTF_8)
        assertTrue(s.contains("PRE:body"))
        val vtt = String(BorrowSubtitleMkv.fetchTrack(bytes, idx, idx.tracks[2]).bytes, Charsets.UTF_8)
        assertTrue(vtt.startsWith("WEBVTT\n\n"))
        assertTrue("block > 512 B must trigger 2nd pass and arrive intact", vtt.contains(longText))
    }

    @Test
    fun unindexedTrackRefused() {
        val mkv = buildMkv(
            durationMs = 30_000.0,
            tracks = listOf(TrackSpec(3, "S_TEXT/UTF8")),
            clusterSizeWidths = listOf(1),
            cues = listOf(CueSpec(3, 1_000, 2_000, 0, simpleBlock(3, 0, "Hi".toByteArray()))),
            omitRelPos = true,
        )
        assertNull(BorrowSubtitleMkv.openIndex(FakeBytes(mkv)))
    }

    @Test
    fun corruptClusterMagicRefused() {
        // Cluster 0 has valid magic so openIndex finds the first cluster; cluster 1 is corrupt so fetchTrack catches it.
        val mkv = buildMkv(
            durationMs = 30_000.0,
            tracks = listOf(TrackSpec(3, "S_TEXT/UTF8")),
            clusterSizeWidths = listOf(1, 1),
            cues = listOf(
                CueSpec(3, 1_000, 1_000, 0, simpleBlock(3, 0, "Good".toByteArray())),
                CueSpec(3, 10_000, 1_000, 1, simpleBlock(3, 0, "Bad".toByteArray())),
            ),
            corruptClusterMagicIndex = 1,
        )
        val bytes = FakeBytes(mkv)
        val idx = BorrowSubtitleMkv.openIndex(bytes)!!
        try {
            BorrowSubtitleMkv.fetchTrack(bytes, idx, idx.tracks[0])
            fail("expected BorrowRefused for corrupt cluster magic")
        } catch (e: BorrowRefused) {
            assertTrue(e.message.orEmpty().contains("magic"))
        }
    }

    @Test
    fun outOfBoundsCueBlockRefused() {
        val mkv = buildMkv(
            durationMs = 30_000.0,
            tracks = listOf(TrackSpec(3, "S_TEXT/UTF8")),
            clusterSizeWidths = listOf(1),
            cues = listOf(CueSpec(3, 1_000, 1_000, 0, simpleBlock(3, 0, "Hi".toByteArray()))),
        )
        val bytes = FakeBytes(mkv)
        val idx = BorrowSubtitleMkv.openIndex(bytes)!!
        val badCue = idx.tracks[0].cues[0].copy(relPos = mkv.size.toLong() + 1000L)
        val badTrack = idx.tracks[0].copy(cues = listOf(badCue))
        try {
            BorrowSubtitleMkv.fetchTrack(bytes, idx, badTrack)
            fail("expected BorrowRefused for out-of-bounds block offset")
        } catch (e: BorrowRefused) {
            assertTrue(e.message.orEmpty().contains("out of bounds"))
        }
    }

    @Test
    fun zlibBombRefused() {
        val bomb = zlib(ByteArray(BorrowSubtitleRules.MOST_BLOCK + 4096) { 'A'.code.toByte() })
        try {
            BorrowSubtitleMkv.inflateBounded(bomb, BorrowSubtitleRules.MOST_BLOCK)
            fail("expected BorrowRefused for zlib bomb")
        } catch (e: BorrowRefused) {
            assertTrue(e.message.orEmpty().contains("too large"))
        }
    }

    @Test
    fun singleRangeServerRefused() {
        val mkv = buildMkv(
            durationMs = 30_000.0,
            tracks = listOf(TrackSpec(3, "S_TEXT/UTF8")),
            clusterSizeWidths = listOf(1),
            cues = listOf(CueSpec(3, 1_000, 2_000, 0, simpleBlock(3, 0, "Hi".toByteArray()))),
        )
        // Pad past 4112 bytes so the 2-piece probe fires.
        val padded = mkv + ByteArray(5000)
        try {
            BorrowSubtitleMkv.openIndex(FakeBytes(padded, singleRangeOnly = true))
            fail("expected BorrowRefused for single-range host")
        } catch (_: BorrowRefused) {
            // expected
        }
    }
}
