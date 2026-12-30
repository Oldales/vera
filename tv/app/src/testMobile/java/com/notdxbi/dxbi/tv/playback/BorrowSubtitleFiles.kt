package com.notdxbi.dxbi.tv.playback

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.nio.ByteBuffer
import java.util.Collections
import java.util.zip.Deflater
import kotlin.concurrent.thread

// Made-up MKVs, and where they're read from

fun id(id: Long): ByteArray = ByteBuffer.allocate(8).putLong(id).array().dropWhile { it == 0.toByte() }.toByteArray()
fun size(n: Long, width: Int) = ByteArray(width) { i -> (((1L shl (7 * width)) or n) ushr (8 * (width - 1 - i))).toByte() }
fun el(id: Long, vararg body: ByteArray, width: Int = 8): ByteArray = ByteArrayOutputStream().apply {
    write(id(id)); write(size(body.sumOf { it.size.toLong() }, width)); body.forEach(::write)
}.toByteArray()
fun num(n: Long): ByteArray = ByteBuffer.allocate(8).putLong(n).array()
fun zlib(b: ByteArray): ByteArray = ByteArrayOutputStream().also { out ->
    val d = Deflater().apply { setInput(b); finish() }
    val some = ByteArray(8192)
    while (!d.finished()) out.write(some, 0, d.deflate(some))
}.toByteArray()

/** [way]: 0 zlib, 3 the lines all begin with [before] */
class MadeTrack(val number: Long, val codec: String, val lang: String? = "eng", val name: String = "", val header: String = "", val way: Long? = null, val before: String = "")

/** [cueMs]: how long the index says it shows. [blockMs]: how long the line itself does; neither: it doesn't say. */
class MadeLine(
    val track: Long, val ms: Long, val text: ByteArray, val cueMs: Long? = null, val blockMs: Long? = null, val settings: String? = null,
    val place: Boolean = true, val asTrack: Long = track,
) {
    constructor(track: Long, ms: Long, text: String, cueMs: Long? = null, blockMs: Long? = null, settings: String? = null) :
        this(track, ms, text.toByteArray(), cueMs, blockMs, settings)

    fun block(): ByteArray {
        val said = size(asTrack, 1) + byteArrayOf(0, 0, 0) + text
        if (blockMs == null && settings == null) return el(0xA3, said, width = 3)
        val more = if (settings == null) ByteArray(0) else el(0x75A1, el(0xA6, el(0xA5, settings.toByteArray())))
        return el(0xA0, el(0xA1, said, width = 3), if (blockMs == null) ByteArray(0) else el(0x9B, num(blockMs)), more, width = 3)
    }
}

/** A film with [lines], ten seconds of them to a cluster, whose own header is 5 to 12 bytes long, one after another.
 *  [fonts]: names with their bytes, in front of the film as mkvmerge puts them. [between]: other things in the file. */
fun made(
    tracks: List<MadeTrack>, lines: List<MadeLine>, lengthMs: Double = 60_000.0, fonts: List<Pair<String, ByteArray>> = emptyList(), between: Int = 0,
    shiftCluster: Long = 0,
): ByteArray {
    val info = el(0x1549A966, el(0x2AD7B1, num(1_000_000)), el(0x4489, ByteBuffer.allocate(8).putDouble(lengthMs).array()))
    val entries = el(0x1654AE6B, *tracks.map { t ->
        el(
            0xAE, el(0xD7, num(t.number)), el(0x83, num(0x11)), el(0x86, t.codec.toByteArray()),
            if (t.lang == null) ByteArray(0) else el(0x22B59C, t.lang.toByteArray()), el(0x536E, t.name.toByteArray()), el(0x63A2, t.header.toByteArray()),
            if (t.way == null) ByteArray(0) else el(0x6D80, el(0x6240, el(0x5034, el(0x4254, num(t.way)), if (t.way == 3L) el(0x4255, t.before.toByteArray()) else ByteArray(0)))),
        )
    }.toTypedArray())
    val attached = if (fonts.isEmpty()) ByteArray(0) else el(0x1941A469, *fonts.map { (name, data) ->
        el(0x61A7, el(0x467E, "a font".toByteArray()), el(0x466E, name.toByteArray()), el(0x4660, "font/ttf".toByteArray()), el(0x465C, data), el(0x46AE, num(7)))
    }.toTypedArray())
    fun seek(id: Long, at: Long) = el(0x4DBB, el(0x53AB, id(id)), el(0x53AC, num(at)))
    fun seeks(cues: Long, fonts: Long) = el(0x114D9B74, seek(0x1C53BB6B, cues), seek(0x1941A469, fonts))
    val front = seeks(0, 0).size + info.size + entries.size + attached.size
    val film = ByteArrayOutputStream()
    val index = ByteArrayOutputStream()
    for ((n, some) in lines.groupBy { it.ms / 10_000 }.entries) {
        val at = front + film.size()
        val body = ByteArrayOutputStream().apply { write(el(0xE7, num(n * 10_000))); write(el(0xEC, ByteArray(between))) }
        for (line in some) {
            index.write(el(0xBB, el(0xB3, num(line.ms)), el(0xB7,
                el(0xF7, num(line.track)), el(0xF1, num(at + shiftCluster)), if (line.place) el(0xF0, num(body.size().toLong())) else ByteArray(0),
                if (line.cueMs == null) ByteArray(0) else el(0xB2, num(line.cueMs)),
            )))
            body.write(line.block())
        }
        // (two bytes hold what's in it at least)
        film.write(el(0x1F43B675, body.toByteArray(), width = if (body.size() < 16000) 2 + (n % 7).toInt() else 4 + (n % 5).toInt()))
    }
    val at = (seeks(0, 0) + info + entries).size.toLong()
    val segment = seeks((front + film.size()).toLong(), at) + info + entries + attached + film.toByteArray() + el(0x1C53BB6B, index.toByteArray())
    return el(0x1A45DFA3, el(0x4282, "matroska".toByteArray())) + el(0x18538067, segment)
}

/** Holds readers to what [BorrowBytes] asks of them */
class HeldBytes(private val data: ByteArray) : BorrowBytes {
    val asked = ArrayList<List<BorrowPiece>>()
    val got get() = asked.sumOf { some -> some.sumOf { it.length.toLong() } }
    override val size get() = data.size.toLong()
    override fun read(pieces: List<BorrowPiece>): List<ByteArray> {
        asked += pieces
        check(pieces.size in 1..BorrowRules.SIDE_BY_SIDE) { "${pieces.size} pieces" }
        for ((a, b) in pieces.zipWithNext()) check(a.end <= b.at) { "$a lies over $b" }
        return pieces.map { p ->
            check(p.at in 0 until size && p.length > 0) { "$p of $size" }
            data.copyOfRange(p.at.toInt(), minOf(p.end, size).toInt())
        }
    }
    override fun stream(at: Long): BorrowStream = throw UnsupportedOperationException()
}

/** Sends files by their paths, several pieces at once. What isn't among [files] is refused with 403. */
class FileServer(private val files: Map<String, ByteArray>) : AutoCloseable {
    private val socket = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    /** Every request, by its path */
    val asked: MutableList<String> = Collections.synchronizedList(ArrayList())
    /** From this request on answers wait, until it's let go */
    @Volatile var holdFrom = Int.MAX_VALUE
    /** Everything is refused */
    @Volatile var no = false
    fun url(path: String) = "http://127.0.0.1:${socket.localPort}/$path"

    init {
        thread(isDaemon = true) {
            while (!socket.isClosed) {
                val one = try { socket.accept() } catch (_: IOException) { break }
                thread(isDaemon = true) { try { one.use(::serve) } catch (_: IOException) { /* the reader went away, which is what's tested */ } }
            }
        }
    }

    private fun serve(one: Socket) {
        val from = one.getInputStream().bufferedReader(Charsets.ISO_8859_1)
        val to = one.getOutputStream()
        while (true) {
            val path = (from.readLine() ?: return).split(' ')[1].drop(1)
            val ranges = generateSequence { from.readLine() }.takeWhile { it.isNotEmpty() }.toList()
                .first { it.startsWith("Range:", ignoreCase = true) }.substringAfter("bytes=").split(',').map { r -> r.split('-').map(String::toInt) }
            val number = synchronized(asked) { asked += path; asked.size }
            while (number >= holdFrom && !socket.isClosed) Thread.sleep(5)
            val file = files[path]?.takeIf { !no } ?: run { to.write("HTTP/1.1 403 No\r\nContent-Length: 0\r\n\r\n".toByteArray()); null } ?: continue
            val body = ByteArrayOutputStream()
            var said = ""
            for ((a, b) in ranges) {
                val end = minOf(b, file.size - 1)
                said = "Content-Range: bytes $a-$end/${file.size}\r\n"
                if (ranges.size > 1) body.write("\r\n--cut\r\n$said\r\n".toByteArray())
                body.write(file, a, end - a + 1)
            }
            if (ranges.size > 1) { body.write("\r\n--cut--\r\n".toByteArray()); said = "Content-Type: multipart/byteranges; boundary=cut\r\n" }
            to.write("HTTP/1.1 206 Partial\r\n${said}Content-Length: ${body.size()}\r\n\r\n".toByteArray())
            to.write(body.toByteArray())
            to.flush()
        }
    }

    override fun close() = socket.close()
}
