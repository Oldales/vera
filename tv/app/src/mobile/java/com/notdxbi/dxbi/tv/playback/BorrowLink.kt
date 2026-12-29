package com.notdxbi.dxbi.tv.playback

import java.io.IOException
import okhttp3.Call
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/** A stretch of a file */
data class BorrowPiece(val at: Long, val length: Int) {
    val end get() = at + length
}

/** The file's bytes, any of them. One thread at a time. */
interface BorrowBytes {
    /** Known once something was read */
    val size: Long
    /** [pieces]: in the file's order, none over another. One request for a hundred. */
    fun read(pieces: List<BorrowPiece>): List<ByteArray>
    fun read(at: Long, length: Int): ByteArray = read(listOf(BorrowPiece(at, length))).first()
    /** How many requests may still go out now, in thousandths */
    val left: Long get() = Long.MAX_VALUE
}

/** The host said no, or the file isn't one its sound can be read from: asking again won't help */
class BorrowRefused(message: String) : IOException(message)

/** Someone else wants the thread */
class BorrowStopped : IOException("stopped")

/**
 * [BorrowBytes] over a link. Many pieces go into one request (`Range: bytes=a-b,c-d,…`), which most file hosts answer with
 * all of them; one that sends just the first is refused. Never asks a host more often than [BorrowPace] allows.
 */
class BorrowLink(
    client: OkHttpClient.Builder, private val url: String, private val agent: String,
    guard: VeraMediaGuard, private val onBlocked: () -> Unit,
    private val pace: (String) -> BorrowPace = BorrowPace::of,
) : BorrowBytes {
    // A later range can redirect again, even after a successful first read.
    private val http = client.addNetworkInterceptor(guard).build()
    override var size = -1L
        private set
    private val lock = Object()
    private var call: Call? = null
    private var closed = false
    private var left_ = false
    /** Where the link led: asked first the next time */
    private var led: String? = null

    override val left get() = pace((led ?: url).toHttpUrl().host).left()

    fun close() = synchronized(lock) { closed = true; call?.cancel(); lock.notifyAll() }

    /** Whoever reads now stops with [BorrowStopped], as does whoever tries to until [again] */
    fun hurry() = synchronized(lock) { left_ = true; call?.cancel(); lock.notifyAll() }
    fun again() = synchronized(lock) { left_ = false }

    private fun check() { if (closed || left_) throw BorrowStopped() }

    /** Waits, unless it's told to stop */
    fun pause(ms: Long) {
        val until = System.nanoTime() + ms * 1_000_000
        synchronized(lock) {
            while (true) {
                check()
                val more = (until - System.nanoTime()) / 1_000_000
                if (more <= 0) return
                lock.wait(more)
            }
        }
    }

    override fun read(pieces: List<BorrowPiece>): List<ByteArray> = pieces.chunked(BorrowRules.SIDE_BY_SIDE).flatMap(::ask)

    private fun ask(pieces: List<BorrowPiece>): List<ByteArray> {
        var tries = 0
        while (true) {
            try {
                return once(pieces)
            } catch (e: VeraMediaGuard.Blocked) {
                onBlocked()
                throw BorrowRefused("blocked audio copy")
            } catch (e: BorrowRefused) {
                throw e
            } catch (e: IOException) {
                synchronized(lock) { check() }
                if (++tries > RETRIES) throw e
                pause(400L shl (2 * tries - 2))
            }
        }
    }

    private fun once(pieces: List<BorrowPiece>): List<ByteArray> {
        val target = led ?: url
        val host = pace(target.toHttpUrl().host)
        while (true) {
            val wait = host.ask()
            if (wait == 0L) break
            pause(wait)
        }
        val want = pieces.joinToString(",", "bytes=") { "${it.at}-${it.end - 1}" }
        val request = Request.Builder().url(target).header("User-Agent", agent).header("Accept-Encoding", "identity").header("Range", want).build()
        val asked = synchronized(lock) { check(); http.newCall(request).also { call = it } }
        asked.execute().use { answer ->
            if (answer.code != 206) return refuse(answer)
            led = answer.request.url.toString()
            return take(answer, pieces)
        }
    }

    private fun refuse(answer: Response): Nothing {
        // (a link that led somewhere can have run out: the first one leads to a new place)
        if (led != null && answer.code in 400..499 && answer.code != 429) { led = null; throw IOException("the link answered ${answer.code}") }
        if (answer.code in 500..599 && answer.code != 503) throw IOException("the link answered ${answer.code}")
        throw BorrowRefused("the link answered ${answer.code}")
    }

    private fun take(answer: Response, pieces: List<BorrowPiece>): List<ByteArray> {
        val body = answer.body ?: throw IOException("the link answered nothing")
        val type = body.contentType()
        val most = pieces.sumOf { it.length.toLong() } + pieces.size * 1024L + 64 * 1024
        if (body.contentLength() > most) throw BorrowRefused("the link sent more than it was asked for")
        val all = body.source().let { source ->
            source.request(most + 1)
            if (source.buffer.size > most) throw BorrowRefused("the link sent more than it was asked for")
            source.readByteArray()
        }
        val parts = if (type?.type == "multipart") parts(all, type.parameter("boundary") ?: throw BorrowRefused("no boundary"))
            else listOf((range(answer.header("Content-Range")) ?: throw BorrowRefused("no Content-Range")) to (0 to all.size))
        return pieces.map { piece ->
            val (range, place) = parts.firstOrNull { (r, _) -> r.first <= piece.at && piece.at <= r.last }
                ?: throw if (parts.size < pieces.size) BorrowRefused("the link sends one piece at a time") else IOException("a piece is missing")
            val end = minOf(piece.end, size) // (the file can end inside the last piece)
            val from = place.first + (piece.at - range.first).toInt()
            val to = from + (end - piece.at).toInt()
            if (to > place.second || end > range.last + 1) throw IOException("a piece was cut off")
            all.copyOfRange(from, to)
        }
    }

    /** `bytes 10-19/200`: which bytes, and the file's size */
    private fun range(header: String?): LongRange? {
        val m = RANGE.find(header ?: return null) ?: return null
        size = m.groupValues[3].toLong()
        return m.groupValues[1].toLong()..m.groupValues[2].toLong()
    }

    /** Each part's bytes in the file, and where they are in [all] */
    private fun parts(all: ByteArray, boundary: String): List<Pair<LongRange, Pair<Int, Int>>> {
        val mark = "--$boundary".toByteArray(Charsets.ISO_8859_1)
        val found = ArrayList<Pair<LongRange, Pair<Int, Int>>>()
        var at = find(all, mark, 0)
        while (at >= 0) {
            val head = at + mark.size
            if (head + 1 < all.size && all[head] == '-'.code.toByte() && all[head + 1] == '-'.code.toByte()) break
            val text = find(all, BLANK, head)
            if (text < 0) break
            val range = range(String(all, head, text - head, Charsets.ISO_8859_1)) ?: throw IOException("a part without its range")
            val from = text + BLANK.size
            val to = from + (range.last - range.first + 1).toInt()
            if (to > all.size) throw IOException("a part was cut off")
            found += range to (from to to)
            at = find(all, mark, to)
        }
        return found
    }

    private fun find(all: ByteArray, what: ByteArray, from: Int): Int {
        for (i in from..all.size - what.size) if (what.indices.all { all[i + it] == what[it] }) return i
        return -1
    }

    private companion object {
        const val RETRIES = 3
        val BLANK = "\r\n\r\n".toByteArray()
        val RANGE = Regex("""bytes (\d+)-(\d+)/(\d+)""")
    }
}
