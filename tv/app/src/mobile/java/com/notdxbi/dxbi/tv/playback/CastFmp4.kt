package com.notdxbi.dxbi.tv.playback

import java.util.Locale
import kotlin.math.roundToInt

/**
 * The MP4 a cast device is sent (fragmented, as HLS wants it): the picture's own bytes repacked, next to AAC sound.
 * Track 1 is the picture, track 2 the sound.
 */
object CastFmp4 {
    const val PICTURE_RATE = 90_000

    /** A picture that can be repacked: its kind for the TV ([codecs]) and its setup box */
    class Picture(val codecs: String, val width: Int, val height: Int, val pixelRatio: Float, internal val entry: String, internal val setup: ByteArray, val nals: Boolean)

    /** One picture or frame of sound: how long it lasts and how much later than decoded it is shown, in its track's rate */
    class Sample(val bytes: ByteArray, val duration: Int, val shownAfter: Int = 0, val key: Boolean = false)

    fun ticks(timeUs: Long): Long = Math.floorDiv(timeUs * 9 + 50, 100L)

    // ---- what the picture is

    /** Null for a picture that isn't repacked here (it's cast as it is) */
    fun picture(mime: String?, codecs: String?, setup: List<ByteArray>, width: Int, height: Int, pixelRatio: Float): Picture? = runCatching {
        if (width <= 0 || height <= 0 || setup.isEmpty()) return null
        val said = codecs.orEmpty().lowercase(Locale.US)
        // (Dolby Vision without an ordinary picture under it: wrong colours on a TV that isn't told)
        if (said.startsWith("dvhe.05") || said.startsWith("dvh1.05") || said.startsWith("dav1")) return null
        when {
            mime == "video/avc" || said.startsWith("dva") -> avc(setup, width, height, pixelRatio)
            mime == "video/hevc" || said.startsWith("dvh") -> hevc(setup, width, height, pixelRatio)
            mime == "video/av01" -> av1(setup[0], width, height, pixelRatio)
            else -> null
        }
    }.getOrNull()

    private fun avc(setup: List<ByteArray>, width: Int, height: Int, pixelRatio: Float): Picture? {
        val units = setup.flatMap(::units)
        val sps = units.filter { it.isNotEmpty() && it[0].toInt() and 0x1f == 7 }
        val pps = units.filter { it.isNotEmpty() && it[0].toInt() and 0x1f == 8 }
        if (sps.isEmpty() || pps.isEmpty()) return null
        val first = sps[0]
        val profile = first[1].toInt() and 0xff
        val box = Bytes().apply {
            u8(1); bytes(first, 1, 3); u8(0xff)
            u8(0xe0 or sps.size); sps.forEach { u16(it.size); bytes(it) }
            u8(pps.size); pps.forEach { u16(it.size); bytes(it) }
            if (profile == 100 || profile == 110 || profile == 122 || profile == 144) {
                val bits = Bits(unescaped(first)).apply { skip(32); ue() }
                val chroma = bits.ue()
                if (chroma == 3) bits.skip(1)
                u8(0xfc or chroma); u8(0xf8 or bits.ue()); u8(0xf8 or bits.ue()); u8(0)
            }
        }
        val codecs = String.format(Locale.US, "avc1.%02X%02X%02X", first[1], first[2], first[3])
        return Picture(codecs, width, height, pixelRatio, "avc1", Bytes().box("avcC") { bytes(box.done()) }.done(), nals = true)
    }

    private fun hevc(setup: List<ByteArray>, width: Int, height: Int, pixelRatio: Float): Picture? {
        fun kind(unit: ByteArray) = unit[0].toInt() shr 1 and 0x3f
        val units = setup.flatMap(::units).filter { it.size > 2 }
        val kept = listOf(32, 33, 34).map { type -> type to units.filter { kind(it) == type } }
        if (kept.any { it.second.isEmpty() }) return null
        val sps = unescaped(kept[1].second[0])
        val layers = sps[2].toInt() shr 1 and 7
        val nested = sps[2].toInt() and 1
        val bits = Bits(sps).apply { skip((3 + 12) * 8) }
        val present = BooleanArray(layers * 2) { bits.flag() }
        if (layers > 0) bits.skip((8 - layers) * 2)
        for (layer in 0 until layers) bits.skip((if (present[layer * 2]) 88 else 0) + if (present[layer * 2 + 1]) 8 else 0)
        bits.ue()
        val chroma = bits.ue()
        if (chroma == 3) bits.skip(1)
        bits.ue(); bits.ue()
        if (bits.flag()) repeat(4) { bits.ue() }
        val luma = bits.ue()
        val chromaDepth = bits.ue()
        val box = Bytes().apply {
            u8(1); bytes(sps, 3, 12)
            u16(0xf000); u8(0xfc); u8(0xfc or chroma); u8(0xf8 or luma); u8(0xf8 or chromaDepth)
            u16(0); u8((layers + 1 shl 3) or (nested shl 2) or 3)
            u8(kept.size)
            for ((type, list) in kept) { u8(0x80 or type); u16(list.size); list.forEach { u16(it.size); bytes(it) } }
        }
        // hvc1.2.4.L153.B0: profile, what it's compatible with (bits in reverse), tier and level, limits
        val head = sps[3].toInt()
        val space = listOf("", "A", "B", "C")[head shr 6 and 3]
        val compatible = Integer.reverse((4..7).fold(0) { all, i -> (all shl 8) or (sps[i].toInt() and 0xff) })
        val limits = (8..13).map { sps[it].toInt() and 0xff }.dropLastWhile { it == 0 }
        val codecs = "hvc1.$space${head and 0x1f}.${Integer.toHexString(compatible).uppercase(Locale.US)}." +
            (if (head and 0x20 != 0) "H" else "L") + (sps[14].toInt() and 0xff) + limits.joinToString("") { "." + Integer.toHexString(it).uppercase(Locale.US) }
        return Picture(codecs, width, height, pixelRatio, "hvc1", Bytes().box("hvcC") { bytes(box.done()) }.done(), nals = true)
    }

    private fun av1(setup: ByteArray, width: Int, height: Int, pixelRatio: Float): Picture? {
        if (setup.size < 4 || setup[0].toInt() and 0xff != 0x81) return null
        val a = setup[1].toInt()
        val b = setup[2].toInt()
        val profile = a shr 5 and 7
        val depth = if (b and 0x40 == 0) 8 else if (profile == 2 && b and 0x20 != 0) 12 else 10
        val codecs = String.format(Locale.US, "av01.%d.%02d%s.%02d", profile, a and 0x1f, if (b and 0x80 != 0) "H" else "M", depth)
        return Picture(codecs, width, height, pixelRatio, "av01", Bytes().box("av1C") { bytes(setup) }.done(), nals = false)
    }

    /** The units in a picture the phone's reader gave: each after 0 0 0 1, which can't be inside one */
    private inline fun eachUnit(data: ByteArray, use: (from: Int, to: Int) -> Unit) {
        var from = -1
        var i = 0
        while (i + 3 < data.size) {
            if (data[i + 3].toInt() and 0xfe != 0) { i += 4; continue } // (no start code can end here or in the three bytes before it)
            if (data[i].toInt() == 0 && data[i + 1].toInt() == 0 && data[i + 2].toInt() == 0 && data[i + 3].toInt() == 1) {
                if (from >= 0) use(from, i)
                from = i + 4
                i += 4
            } else {
                i++
            }
        }
        if (from >= 0) use(from, data.size)
    }

    internal fun units(data: ByteArray): List<ByteArray> = buildList { eachUnit(data) { from, to -> add(data.copyOfRange(from, to)) } }

    /** The same picture as MP4 holds it: each unit after its length. Changed in place: a start code is as long. */
    fun withLengths(data: ByteArray): ByteArray {
        eachUnit(data) { from, to ->
            val n = to - from
            data[from - 4] = (n ushr 24).toByte(); data[from - 3] = (n ushr 16).toByte(); data[from - 2] = (n ushr 8).toByte(); data[from - 1] = n.toByte()
        }
        return data
    }

    private fun unescaped(unit: ByteArray): ByteArray {
        val out = Bytes(unit.size)
        var zeros = 0
        for (b in unit) {
            if (zeros >= 2 && b.toInt() == 3) { zeros = 0; continue }
            zeros = if (b.toInt() == 0) zeros + 1 else 0
            out.u8(b.toInt())
        }
        return out.done()
    }

    private class Bits(private val data: ByteArray) {
        private var at = 0
        fun flag(): Boolean = (data[at shr 3].toInt() shr (7 - (at and 7)) and 1 == 1).also { at++ }
        fun skip(bits: Int) { at += bits }
        fun ue(): Int {
            var zeros = 0
            while (!flag()) zeros++
            var value = 1
            repeat(zeros) { value = value shl 1 or if (flag()) 1 else 0 }
            return value - 1
        }
    }

    // ---- the boxes

    private val MATRIX = intArrayOf(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000)
    private val AAC_RATES = listOf(96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000)
    const val AAC = "mp4a.40.2"

    /** What every part needs first. Stereo AAC-LC at [rate]. */
    fun init(picture: Picture, rate: Int, bitrate: Int): ByteArray = Bytes().apply {
        box("ftyp") { tag("iso6"); u32(0); tag("iso6"); tag("cmfc"); tag("mp41") }
        box("moov") {
            full("mvhd") { u32(0); u32(0); u32(1000); u32(0); u32(0x10000); u16(0x100); zeros(10); MATRIX.forEach(::u32); zeros(24); u32(3) }
            trak(1, PICTURE_RATE, picture) {
                box(picture.entry) {
                    zeros(6); u16(1); zeros(16); u16(picture.width); u16(picture.height); u32(0x480000); u32(0x480000); u32(0); u16(1)
                    zeros(32); u16(0x18); u16(0xffff)
                    bytes(picture.setup)
                    box("pasp") { u32((picture.pixelRatio * 10_000).roundToInt()); u32(10_000) }
                }
            }
            trak(2, rate, null) {
                box("mp4a") {
                    zeros(6); u16(1); zeros(8); u16(2); u16(16); u32(0); u32(rate shl 16)
                    full("esds") {
                        u8(3); u8(25); u16(2); u8(0)
                        u8(4); u8(17); u8(0x40); u8(0x15); u24(0); u32(bitrate); u32(bitrate)
                        u8(5); u8(2); u16((2 shl 11) or (AAC_RATES.indexOf(rate) shl 7) or (2 shl 3))
                        u8(6); u8(1); u8(2)
                    }
                }
            }
            box("mvex") { for (track in 1..2) full("trex") { u32(track); u32(1); u32(0); u32(0); u32(0) } }
        }
    }.done()

    /** What a part begins with */
    fun start(): ByteArray = Bytes().box("styp") { tag("msdh"); u32(0); tag("msdh"); tag("msix") }.done()

    fun playsAt(rate: Int) = rate in AAC_RATES && rate <= 48_000

    private fun Bytes.trak(id: Int, rate: Int, picture: Picture?, entry: Bytes.() -> Unit) = box("trak") {
        full("tkhd", flags = 7) {
            u32(0); u32(0); u32(id); u32(0); u32(0); zeros(8); u16(0); u16(0); u16(if (picture == null) 0x100 else 0); u16(0)
            MATRIX.forEach(::u32)
            u32(picture?.let { (it.width * it.pixelRatio * 65536).roundToInt() } ?: 0); u32(picture?.let { it.height shl 16 } ?: 0)
        }
        box("mdia") {
            full("mdhd") { u32(0); u32(0); u32(rate); u32(0); u16(0x55c4); u16(0) }
            full("hdlr") { u32(0); tag(if (picture != null) "vide" else "soun"); zeros(12); u8(0) }
            box("minf") {
                if (picture != null) full("vmhd", flags = 1) { zeros(8) } else full("smhd") { u32(0) }
                box("dinf") { full("dref") { u32(1); full("url ", flags = 1) {} } }
                box("stbl") {
                    full("stsd") { u32(1); entry() }
                    full("stts") { u32(0) }; full("stsc") { u32(0) }; full("stsz") { u32(0); u32(0) }; full("stco") { u32(0) }
                }
            }
        }
    }

    /** One fragment of a part: pictures from [pictureAt] and sound from [soundAt] (each in its track's rate) */
    fun fragment(number: Int, pictureAt: Long, pictures: List<Sample>, soundAt: Long, sound: List<Sample>): ByteArray {
        val pictureBytes = pictures.sumOf { it.bytes.size }
        val out = Bytes(pictureBytes + sound.sumOf { it.bytes.size } + pictures.size * 16 + sound.size * 8 + 256)
        val offsets = ArrayList<Int>(2) // (where each run says its bytes begin, known once the boxes are written)
        out.box("moof") {
            full("mfhd") { u32(number) }
            if (pictures.isNotEmpty()) box("traf") {
                full("tfhd", flags = 0x020000) { u32(1) }
                full("tfdt", version = 1) { u64(pictureAt) }
                full("trun", version = 1, flags = 0xf01) {
                    u32(pictures.size); offsets += size; u32(0)
                    for (s in pictures) { u32(s.duration); u32(s.bytes.size); u32(if (s.key) 0x02000000 else 0x01010000); u32(s.shownAfter) }
                }
            }
            if (sound.isNotEmpty()) box("traf") {
                full("tfhd", flags = 0x020028) { u32(2); u32(CastRelayPlan.FRAME_SAMPLES); u32(0x02000000) }
                full("tfdt", version = 1) { u64(soundAt) }
                full("trun", flags = 0x201) { u32(sound.size); offsets += size; u32(0); for (s in sound) u32(s.bytes.size) }
            }
        }
        var data = out.size + 8
        if (pictures.isNotEmpty()) { out.set32(offsets.removeAt(0), data); data += pictureBytes }
        if (sound.isNotEmpty()) out.set32(offsets.removeAt(0), data)
        out.box("mdat") { for (s in pictures) bytes(s.bytes); for (s in sound) bytes(s.bytes) }
        return out.done()
    }

    /** Bytes written one after the other, big end first, in boxes that know their size */
    internal class Bytes(room: Int = 1024) {
        private var data = ByteArray(room)
        var size = 0
            private set

        private fun fit(more: Int) { if (size + more > data.size) data = data.copyOf(maxOf(data.size * 2, size + more)) }
        fun u8(v: Int) { fit(1); data[size++] = v.toByte() }
        fun u16(v: Int) { u8(v shr 8); u8(v) }
        fun u24(v: Int) { u8(v shr 16); u16(v) }
        fun u32(v: Int) { u16(v ushr 16); u16(v) }
        fun u64(v: Long) { u32((v ushr 32).toInt()); u32(v.toInt()) }
        fun zeros(n: Int) { fit(n); data.fill(0, size, size + n); size += n }
        fun tag(four: String) = four.forEach { u8(it.code) }
        fun bytes(b: ByteArray, from: Int = 0, count: Int = b.size) { fit(count); b.copyInto(data, size, from, from + count); size += count }
        fun set32(at: Int, v: Int) { for (i in 0..3) data[at + i] = (v ushr (24 - 8 * i)).toByte() }
        fun box(four: String, inside: Bytes.() -> Unit): Bytes {
            val at = size
            u32(0); tag(four); inside()
            set32(at, size - at)
            return this
        }
        fun full(four: String, version: Int = 0, flags: Int = 0, inside: Bytes.() -> Unit) = box(four) { u8(version); u24(flags); inside() }
        fun done(): ByteArray = data.copyOf(size)
    }
}
