package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastFmp4
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The picture's setup is checked against what FFmpeg writes for the same videos */
class CastFmp4Test {
    private fun bytes(hex: String) = hex.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    private fun started(vararg units: String) = units.map { bytes("00000001$it") }.reduce(ByteArray::plus)
    private fun hex(b: ByteArray) = b.joinToString("") { "%02x".format(it) }

    private val sps264 = "67640028acd940780227e5c044000003000400000300c03c60c65801"
    private val pps264 = "68eae3cb22c0"
    private val vps265 = "40010c01ffff02200000030090000003000003009695940 9".replace(" ", "")
    private val sps265 = "420101022000000300900000030000030096a001e020021c4d965654a4c2f016a122012080000003008000000c04a2"
    private val pps265 = "4401c073c18927"

    @Test fun h264() {
        val p = CastFmp4.picture("video/avc", "avc1.640028", listOf(started(sps264), started(pps264)), 1920, 1080, 1f)!!
        assertEquals("avc1.640028", p.codecs)
        val setup = "01640028ffe1001c${sps264}010006${pps264}fdf8f800"
        assertTrue(hex(CastFmp4.init(p, 48_000, 192_000)).contains(hex("avcC".toByteArray()) + setup))
    }

    @Test fun h265In10Bit() {
        val p = CastFmp4.picture("video/hevc", null, listOf(started(vps265, sps265, pps265)), 3840, 2160, 1f)!!
        assertEquals("hvc1.2.4.L150.90", p.codecs)
        val setup = "01022000000090000000000096f000fcfdfafa00000f03" +
            "a000010018$vps265" + "a10001002f$sps265" + "a200010007$pps265"
        assertTrue(hex(CastFmp4.init(p, 48_000, 192_000)).contains(hex("hvcC".toByteArray()) + setup))
        // (Dolby Vision over an ordinary picture is sent as that picture; alone, it isn't repacked)
        assertEquals(p.codecs, CastFmp4.picture("video/dolby-vision", "dvhe.08.06", listOf(started(vps265, sps265, pps265)), 3840, 2160, 1f)!!.codecs)
        assertNull(CastFmp4.picture("video/dolby-vision", "dvhe.05.06", listOf(started(vps265, sps265, pps265)), 3840, 2160, 1f))
    }

    @Test fun av1() {
        val setup = bytes("81054c000a0c0200002d6a67fd9e017c2020")
        assertEquals("av01.0.05M.10", CastFmp4.picture("video/av01", null, listOf(setup), 1280, 720, 1f)!!.codecs)
    }

    @Test fun whatIsntRepackedIsCastAsItIs() {
        assertNull(CastFmp4.picture("video/mpeg2", null, listOf(ByteArray(4)), 720, 576, 1f))
        assertNull(CastFmp4.picture("video/avc", null, emptyList(), 1920, 1080, 1f))
        assertNull(CastFmp4.picture("video/avc", null, listOf(started(sps264)), 1920, 1080, 1f)) // (half its setup)
        assertNull(CastFmp4.picture("video/avc", null, listOf(started(sps264.take(8)), started(pps264)), 1920, 1080, 1f))
    }

    @Test fun startCodesBecomeLengths() {
        assertArrayEquals(bytes("00000002aabb" + "0000000500000301cc" + "0000000100"), CastFmp4.withLengths(bytes("00000001aabb" + "0000000100000301cc" + "0000000100")))
        assertArrayEquals(bytes("00000003000000"), CastFmp4.withLengths(bytes("00000001000000")))
        val long = ByteArray(300) { if (it == 3) 1 else if (it < 3) 0 else 7 }
        assertEquals("00000128", hex(CastFmp4.withLengths(long).copyOf(4)))
    }
}
