package java.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.diagnostics.VeraWire
import com.notdxbi.dxbi.tv.diagnostics.WireAnswer
import com.notdxbi.dxbi.tv.diagnostics.WireAsk
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

// The local servers in Android's network tests, without a network: what's written on one end is read on the other. The
// "wire" the engine sends with here speaks HTTP to them, as far as those tests do

object InetAddress { fun getByName(@Suppress("UNUSED_PARAMETER") name: String) = this }

class ServerSocket(@Suppress("UNUSED_PARAMETER") port: Int, @Suppress("UNUSED_PARAMETER") backlog: Int = 0, @Suppress("UNUSED_PARAMETER") at: InetAddress = InetAddress) {
    val localPort: Int = ports.incrementAndGet()
    private val calls = Channel<Socket>(Channel.UNLIMITED)
    val isClosed: Boolean get() = open[localPort] !== this

    init {
        open[localPort] = this
        VeraHttp.init(LoopbackWire)
    }

    fun accept(): Socket = runBlocking { calls.receiveCatching().getOrNull() } ?: throw IOException("Socket closed")
    fun close() { open.remove(localPort); calls.close() }

    /** Null: it closed just now */
    fun connect(): Socket? {
        val there = Channel<ByteArray>(Channel.UNLIMITED)
        val back = Channel<ByteArray>(Channel.UNLIMITED)
        return if (calls.trySend(Socket(there, back)).isSuccess) Socket(back, there) else null
    }

    companion object {
        private val ports = AtomicInteger(20_000)
        val open = ConcurrentHashMap<Int, ServerSocket>()
    }
}

class Socket(val incoming: Channel<ByteArray>, val outgoing: Channel<ByteArray>) {
    var soTimeout = 0

    private val reads = object : InputStream() {
        private var chunk = ByteArray(0)
        private var at = 0
        override fun read(): Int {
            while (at >= chunk.size) {
                val next = runBlocking {
                    if (soTimeout > 0) withTimeoutOrNull(soTimeout.toLong()) { incoming.receiveCatching() } ?: throw SocketTimeoutException("Read timed out")
                    else incoming.receiveCatching()
                }
                chunk = next.getOrNull() ?: return -1
                at = 0
            }
            return chunk[at++].toInt() and 0xFF
        }
    }
    private val writes = object : OutputStream() {
        override fun write(bytes: ByteArray) { if (outgoing.trySend(bytes).isFailure) throw IOException("Broken pipe") }
    }

    fun getInputStream(): InputStream = reads
    fun getOutputStream(): OutputStream = writes
    fun close() { outgoing.close(); incoming.cancel() }
}

/** Sends to the servers above; any other site can't be reached. [route]: another address for some of them */
class TestWire(private val route: (HttpUrl, VeraHttp.VeraCachePolicy?) -> HttpUrl) : VeraWire {
    private val scope = CoroutineScope(Dispatchers.IO)

    override fun send(ask: WireAsk, done: (WireAnswer) -> Unit): Call {
        val job = scope.launch {
            val answer = try {
                withTimeout(ask.timeoutMs.toLong()) { answer(ask) }
            } catch (_: TimeoutCancellationException) {
                WireAnswer(0, "", failed = "timed out")
            } catch (_: CancellationException) {
                WireAnswer(0, "", failed = VeraHttp.NO_ANSWER)
            }
            done(answer)
        }
        return object : Call { override fun cancel() = job.cancel() }
    }

    private suspend fun answer(ask: WireAsk): WireAnswer {
        val url = route(ask.url.toHttpUrlOrNull()!!, ask.policy)
        val socket = ServerSocket.open[url.port]?.takeIf { url.host == "127.0.0.1" }?.connect() ?: return WireAnswer(0, "", failed = "no connection")
        try {
            val body = ask.post?.encodeToByteArray()
            socket.outgoing.send(buildString {
                append(if (body == null) "GET " else "POST ").append(url.encodedPath).append(url.encodedQuery?.let { "?$it" } ?: "").append(" HTTP/1.1\r\n")
                append("Host: ").append(url.host).append("\r\n")
                if (ask.headers.keys.none { it.equals("User-Agent", ignoreCase = true) }) append("User-Agent: test\r\n")
                ask.headers.forEach { (k, v) -> append(k).append(": ").append(v).append("\r\n") }
                if (body != null) append("Content-Type: application/json; charset=utf-8\r\nContent-Length: ").append(body.size).append("\r\n")
                append("\r\n")
            }.encodeToByteArray())
            if (body != null) socket.outgoing.send(body)
            var got = ByteArray(0)
            var end = -1
            while (end < 0) {
                got += socket.incoming.receiveCatching().getOrNull() ?: return WireAnswer(0, "", failed = VeraHttp.NO_ANSWER)
                end = got.decodeToString().indexOf("\r\n\r\n")
            }
            // (what the servers write in a head is ASCII: characters are bytes)
            val head = got.decodeToString(0, end).split("\r\n")
            val code = head[0].split(" ")[1].toInt()
            val fields = head.drop(1).associate { it.substringBefore(':').trim().lowercase() to it.substringAfter(':').trim() }
            val length = fields["content-length"]?.toLongOrNull()
            val rest = ByteArrayOutputStream()
            if (!ask.statusOnly && code !in 300..399) {
                if (length != null && length > ask.maxBytes) return WireAnswer(code, "", failed = VeraHttp.TOO_LARGE)
                rest.write(got.copyOfRange(end + 4, got.size))
                while (length == null || rest.size() < length) {
                    rest.write(socket.incoming.receiveCatching().getOrNull() ?: break)
                    if (rest.size() > ask.maxBytes) return WireAnswer(code, "", failed = VeraHttp.TOO_LARGE)
                }
                if (length != null && rest.size() < length) return WireAnswer(0, "", failed = VeraHttp.NO_ANSWER)
            }
            return WireAnswer(code, rest.toString("UTF-8"), fields["location"], fields["cache-control"])
        } finally {
            socket.close()
        }
    }
}

val LoopbackWire = TestWire { url, _ -> url }
