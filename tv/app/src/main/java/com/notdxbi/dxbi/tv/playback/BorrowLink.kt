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

/** A file from one place on, in one answer that stays open for as long as it's read. The thread of its [BorrowBytes]. */
interface BorrowStream {
    /** Where in the file the next byte is */
    val at: Long
    /** What came next: waits for some of it. Nothing at the end of the file. */
    fun read(): ByteArray
    /** That was enough: what's on its way isn't waited for */
    fun close()
}

/** The file's bytes, any of them. Safe for up to [maxParallelReads] concurrent [read] calls. */
interface BorrowBytes {
    /** Known once something was read */
    val size: Long
    /** [pieces]: in the file's order, none over another. One request for a hundred. */
    fun read(pieces: List<BorrowPiece>): List<ByteArray>
    fun read(piece: BorrowPiece): ByteArray = read(listOf(piece)).first()
    fun read(at: Long, length: Int): ByteArray = read(BorrowPiece(at, length))
    /** From [at] to the end, or until it's closed. One request, whatever is read. */
    fun stream(at: Long): BorrowStream
    /** Bounded range stream from [at] to [endExclusive]. Defaults to unbounded [stream] for test fakes. */
    fun stream(at: Long, endExclusive: Long): BorrowStream = stream(at)
    /** How many requests may still go out now, in thousandths */
    val left: Long get() = Long.MAX_VALUE
    /** How many concurrent [read] calls this source safely supports; default 1 preserves single-thread fakes. */
    val maxParallelReads: Int get() = 1
}

/** The host said no, or the file isn't one its sound can be read from: asking again won't help */
open class BorrowRefused(message: String) : IOException(message)

/** The host answered a multi-range request with fewer pieces than asked (e.g. single-range only). */
class BorrowSinglePiece(message: String) : BorrowRefused(message)

/** The copy was blocked by the 18+ / media guard: never retry with another range shape. */
class BorrowBlocked(message: String) : BorrowRefused(message)

/** Someone else wants the thread */
class BorrowStopped : IOException("stopped")

/**
 * [BorrowBytes] over a link. Many pieces go into one request (`Range: bytes=a-b,c-d,…`), which most file hosts answer with
 * all of them; one that sends just the first is refused. Never asks a host more often than [BorrowPace] allows, and every
 * request passes the guard at each place it's led to, a stream's too.
 */
class BorrowLink(
    client: OkHttpClient.Builder, private val url: String, private val agent: String,
    guard: VeraMediaGuard, private val onBlocked: () -> Unit,
    private val pace: (String) -> BorrowPace = BorrowPace::of,
    /** How long the file is, when its index was read over another link. A host can answer the same link with something else. */
    expects: Long = -1L,
    /** Keeps at least this much host allowance untouched (borrowed subtitles leave [BorrowPace.RESERVE] for audio). */
    private val reserve: Long = 0L,
) : BorrowBytes {
    // Count each hop against the host that receives it, then check the destination after any wait.
    private val http = client.addNetworkInterceptor { chain ->
        val request = chain.request()
        val host = pace(request.url.host)
        while (true) {
            val wait = synchronized(lock) { check(); host.ask(reserve) }
            if (wait == 0L) break
            pause(wait)
        }
        chain.proceed(request)
    }.addNetworkInterceptor(guard).build()
    override var size = expects
        private set
    private val lock = Object()
    /** Those under way: a stream's for as long as it's open */
    private val calls = HashSet<Call>()
    private var closed = false
    private var left_ = false
    /** Where the link led: asked first the next time */
    private var led: String? = null
    private var lastDisp: List<String> = emptyList()
    private val reqs = java.util.concurrent.atomic.AtomicInteger(0)
    private val received = java.util.concurrent.atomic.AtomicLong(0)
    @Volatile var lastHttpCode: Int = 0
        private set
    /** True once a multi-range request (`pieces.size >= 2`) succeeded on this link, avoiding a separate probe RTT. */
    @Volatile var confirmedMultipart: Boolean = false
        private set

    val ledUrl: String? get() = synchronized(lock) { led }
    val lastDispositions: List<String> get() = synchronized(lock) { lastDisp }
    val requestCount: Int get() = reqs.get()
    val byteCount: Long get() = received.get()

    override val left get() = pace((led ?: url).toHttpUrl().host).left()
    override val maxParallelReads: Int get() = 3

    fun close() = synchronized(lock) { closed = true; calls.forEach(Call::cancel); lock.notifyAll() }

    /** Whoever reads now stops with [BorrowStopped], as does whoever tries to until [again] */
    fun hurry() = synchronized(lock) { left_ = true; calls.forEach(Call::cancel); lock.notifyAll() }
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

    override fun read(pieces: List<BorrowPiece>): List<ByteArray> = pieces.chunked(BorrowRules.SIDE_BY_SIDE).flatMap { some ->
        persist {
            val asked = ask(some.joinToString(",") { "${it.at}-${it.end - 1}" })
            try { asked.answer.use { take(it, some) } } finally { asked.over() }
        }
    }

    override fun stream(at: Long): BorrowStream = Stream(at)

    override fun stream(at: Long, endExclusive: Long): BorrowStream = Stream(at, maxEnd = endExclusive)

    /** [what], and again after a moment when the connection broke */
    private fun <T> persist(what: () -> T): T {
        var tries = 0
        while (true) {
            try {
                return what()
            } catch (e: VeraMediaGuard.Blocked) {
                onBlocked()
                throw BorrowBlocked("blocked audio copy")
            } catch (e: BorrowRefused) {
                throw e
            } catch (e: IOException) {
                synchronized(lock) { check() }
                if (++tries > RETRIES) throw e
                pause(400L shl (2 * tries - 2))
            }
        }
    }

    private inner class Asked(val call: Call, val answer: Response) {
        fun over() { synchronized(lock) { calls -= call } }
    }

    /** One request, when the host may be asked. [ranges]: `a-b,c-d` */
    private fun ask(ranges: String): Asked {
        val target = synchronized(lock) { led ?: url }
        val request = Request.Builder().url(target).header("User-Agent", agent).header("Accept-Encoding", "identity").header("Range", "bytes=$ranges").build()
        val call = synchronized(lock) { check(); http.newCall(request).also { calls += it } }
        var answer: Response? = null
        var handedOff = false
        try {
            reqs.incrementAndGet()
            answer = call.execute()
            lastHttpCode = answer.code
            if (answer.code != 206) refuse(answer, target)
            synchronized(lock) {
                led = answer.request.url.toString()
                lastDisp = answer.headers("Content-Disposition")
            }
            return Asked(call, answer).also { handedOff = true }
        } finally {
            if (!handedOff) {
                call.cancel()
                try { answer?.close() } finally { synchronized(lock) { calls -= call } }
            }
        }
    }

    private inner class Stream(override var at: Long, private val maxEnd: Long = -1L) : BorrowStream {
        private var asked: Asked? = null
        private var finished = false
        /** Where the answer that's open ends: a host can send less than it was asked for */
        private var ends = at

        override fun read(): ByteArray {
            if (finished) throw BorrowStopped()
            return persist {
                try {
                    synchronized(lock) { check() }
                    if ((maxEnd > 0L && at >= maxEnd) || (size in 0..at)) return@persist ByteArray(0)
                    val source = (asked ?: open()).answer.body!!.source()
                    val remaining = ends - at
                    val cut = try {
                        !source.request(minOf(remaining, STRETCH))
                    } catch (e: IOException) {
                        if (source.buffer.size == 0L) throw e
                        true
                    }
                    synchronized(lock) { check() }
                    val count = minOf(source.buffer.size, remaining)
                    if (count == 0L) throw IOException("the link's answer was cut off")
                    val chunk = source.buffer.readByteArray(count)
                    received.addAndGet(count)
                    at += count
                    if (cut || at == ends) release(cancel = cut)
                    chunk
                } catch (e: IOException) {
                    release(cancel = true)
                    throw e
                }
            }
        }

        private fun open(): Asked {
            val endLimit = when {
                maxEnd > 0L && size >= 0 -> minOf(size, maxEnd)
                maxEnd > 0L -> maxEnd
                else -> size
            }
            val asked = ask("$at-${if (endLimit >= 0) endLimit - 1 else ""}").also { asked = it }
            val range = range(asked.answer.header("Content-Range")) ?: throw BorrowRefused("no valid Content-Range")
            val body = asked.answer.body ?: throw BorrowRefused("the link answered nothing")
            if (range.first != at) throw BorrowRefused("the link sent another place than it was asked for")
            ends = range.last + 1
            if (body.contentLength() > ends - at) throw BorrowRefused("the link sent more than it was asked for")
            return asked
        }

        override fun close() {
            finished = true
            release(cancel = true)
        }

        private fun release(cancel: Boolean) {
            val asked = asked ?: return
            this.asked = null
            // Closing an unread body can drain it to keep the connection. Cancel first when we want to stop.
            if (cancel) asked.call.cancel()
            try { asked.answer.close() } finally { asked.over() }
        }
    }

    private fun refuse(answer: Response, target: String): Nothing {
        // (a link that led somewhere can have run out: the first one leads to a new place)
        // Check this request's own target so concurrent workers hitting an expired redirect all retry cleanly.
        if (target != url && answer.code in 400..499 && answer.code != 429) {
            synchronized(lock) { if (led == target) led = null }
            throw IOException("the link answered ${answer.code}")
        }
        if (answer.code in 500..599 && answer.code != 503) throw IOException("the link answered ${answer.code}")
        throw BorrowRefused("the link answered ${answer.code}")
    }

    private fun take(answer: Response, pieces: List<BorrowPiece>): List<ByteArray> {
        val body = answer.body ?: throw IOException("the link answered nothing")
        val type = body.contentType()
        val most = pieces.sumOf { it.length.toLong() } + pieces.size * 1024L + 64 * 1024
        if (body.contentLength() > most) throw BorrowRefused("the link sent more than it was asked for")
        val all = (if (body.contentLength() >= 0) exactly(body.source(), body.contentLength().toInt()) else body.source().let { source ->
            try { source.request(most + 1) } finally { received.addAndGet(source.buffer.size) }
            if (source.buffer.size > most) throw BorrowRefused("the link sent more than it was asked for")
            source.readByteArray()
        })
        val parts = if (type?.type == "multipart") parts(all, type.parameter("boundary") ?: throw BorrowRefused("no boundary"))
            else listOf((range(answer.header("Content-Range")) ?: throw BorrowRefused("no Content-Range")) to (0 to all.size))
        return pieces.map { piece ->
            val (range, place) = parts.firstOrNull { (r, _) -> r.first <= piece.at && piece.at <= r.last }
                ?: throw if (parts.size < pieces.size) BorrowSinglePiece("the link sends one piece at a time") else IOException("a piece is missing")
            val end = minOf(piece.end, size) // (the file can end inside the last piece)
            val from = place.first + (piece.at - range.first)
            val to = from + (end - piece.at)
            if (to > place.second || end > range.last + 1) throw IOException("a piece was cut off")
            if (from == 0L && to == all.size.toLong()) all else all.copyOfRange(from.toInt(), to.toInt())
        }.also {
            if (pieces.size >= 2) confirmedMultipart = true
        }
    }

    /** Straight into its place: an index can be 24 MB, four are opened at once, and a buffer in between would double it */
    private fun exactly(source: okio.BufferedSource, length: Int): ByteArray {
        val all = ByteArray(length)
        var at = 0
        while (at < length) {
            val n = source.read(all, at, length - at)
            if (n < 0) throw IOException("the link's answer was cut off")
            // (counted as it comes: one that breaks off and is asked for again took its data too)
            received.addAndGet(n.toLong())
            at += n
        }
        return all
    }

    /** `bytes 10-19/200`: which bytes, and the file's size */
    private fun range(header: String?): LongRange? {
        val m = RANGE.matchEntire(header?.trim() ?: return null) ?: return null
        val first = m.groupValues[1].toLongOrNull() ?: return null
        val last = m.groupValues[2].toLongOrNull() ?: return null
        val total = m.groupValues[3].toLongOrNull() ?: return null
        if (first > last || last >= total) return null
        if (size >= 0 && size != total) throw BorrowRefused("the link's file size changed")
        size = total
        return first..last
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
            val header = String(all, head, text - head, Charsets.ISO_8859_1).lineSequence()
                .firstOrNull { it.substringBefore(':').equals("Content-Range", ignoreCase = true) }
            val range = range(header?.substringAfter(':')) ?: throw IOException("a part without its range")
            val from = text + BLANK.size
            val length = range.last - range.first + 1
            if (length > all.size - from) throw IOException("a part was cut off")
            val to = from + length.toInt()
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
        /** How much of a stream is waited for at a time */
        const val STRETCH = 64L * 1024
        val BLANK = "\r\n\r\n".toByteArray()
        val RANGE = Regex("""bytes (\d+)-(\d+)/(\d+)""")
    }
}
