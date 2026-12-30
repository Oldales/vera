package engine

import com.notdxbi.dxbi.tv.diagnostics.VeraWire
import com.notdxbi.dxbi.tv.diagnostics.WireAnswer
import com.notdxbi.dxbi.tv.diagnostics.WireAsk
import com.notdxbi.dxbi.tv.phone.VeraMediaDestination
import front.Front
import front.FrontHost
import front.FrontJob
import front.FrontStart
import front.SyncFront
import kotlinx.cinterop.addressOf
import kotlinx.cinterop.usePinned
import okhttp3.Call
import platform.Foundation.NSData
import platform.posix.memcpy

/**
 * All Swift sees of the shared engine, and only `ios/Dxbi/Shared/SharedEngine.swift` does: names and JSON text. What is
 * behind it is in [Front]; everything given here to be called can be called from any thread.
 */
class EngineFront private constructor(private val front: Front) {
    fun ask(name: String, args: String, done: (String?) -> Unit): EngineJob = EngineJob(front.ask(name, args, done))
    fun listen(name: String, args: String, each: (String) -> Unit, done: () -> Unit): EngineJob = EngineJob(front.listen(name, args, each, done))
    fun tell(name: String, args: String) = front.tell(name, args)

    companion object {
        fun permitsMedia(path: String, title: String, adultAllowed: Boolean): Boolean =
            VeraMediaDestination(title, adultAllowed).permits(path)

        /** Reads what was kept from before: never on the main thread */
        fun start(version: String, beta: Boolean, folder: String, posterPx: Float, settings: String?, app: EngineApp): EngineFront =
            EngineFront(Front.start(FrontStart(version, beta, folder, posterPx, settings), Wire(app), Host(app)))
    }
}

class EngineJob internal constructor(private val job: FrontJob) { fun cancel() = job.cancel() }

/** What the app does for the engine (see [FrontHost] and [VeraWire]) */
interface EngineApp {
    /** Sends one request, without following a redirect, and answers it once */
    fun send(ask: EngineAsk, answer: EngineAnswer): EngineStop
    fun page(method: String, args: String, viewer: String, done: (String?) -> Unit)
    fun resend()
    fun log(text: String)
}

/** One request: a POST when there's a [post], and no more than [maxBytes] of what comes back */
class EngineAsk internal constructor(ask: WireAsk) {
    val url: String = ask.url
    val headers: Map<String, String> = ask.headers
    val post: String? = ask.post
    val timeoutMs: Int = ask.timeoutMs
    val maxBytes: Long = ask.maxBytes
    val statusOnly: Boolean = ask.statusOnly
}

class EngineAnswer internal constructor(private val done: (WireAnswer) -> Unit) {
    fun got(code: Int, body: String, location: String?, cacheControl: String?) = done(WireAnswer(code, body, location, cacheControl))
    /** [why]: "timed out", "no connection", "too large", "no answer" */
    fun failed(why: String) = done(WireAnswer(0, "", failed = why))
}

interface EngineStop { fun stop() }

/** Subtitles that sync themselves, for one video: see [SyncFront]. One thread at a time, never the main one */
class EngineSync private constructor(private val front: SyncFront) {
    fun show(args: String) = front.show(args)
    fun off() = front.off()
    fun press() = front.press()
    fun again() = front.again()
    fun wanted(): List<String> = front.wanted()
    fun fetched(file: String, text: NSData?) = front.fetched(file, text?.copied())
    fun next(now: Double, pieces: Int, most: Int): EnginePieces? = front.next(now, pieces, most)?.let { EnginePieces(it.first, it.last - it.first + 1) }
    /** [sound]: 16 bits a sample, as the phone keeps them, one channel at [rate] a second. It starts at [timeUs] */
    fun hear(first: Int, count: Int, timeUs: Long, rate: Int, sound: NSData) =
        front.hear(first until first + count, timeUs, rate, 1, sound.samples())
    fun afresh() = front.afresh()
    fun step(now: Double, deaf: Boolean, why: String?): String? = front.step(now, deaf, why)

    companion object {
        /** Null when [weights] isn't speech.bin, whole */
        fun start(weights: NSData): EngineSync? = try {
            EngineSync(SyncFront(weights.copied()))
        } catch (e: Exception) {
            null
        }
    }
}

class EnginePieces internal constructor(val first: Int, val count: Int)

private fun NSData.copied(): ByteArray = ByteArray(length.toInt()).also { all ->
    if (all.isNotEmpty()) all.usePinned { memcpy(it.addressOf(0), bytes, length) }
}

private fun NSData.samples(): ShortArray = ShortArray(length.toInt() / 2).also { all ->
    if (all.isNotEmpty()) all.usePinned { memcpy(it.addressOf(0), bytes, (all.size * 2).toULong()) }
}

private class Wire(private val app: EngineApp) : VeraWire {
    override fun send(ask: WireAsk, done: (WireAnswer) -> Unit): Call {
        val sent = app.send(EngineAsk(ask), EngineAnswer(done))
        return object : Call { override fun cancel() = sent.stop() }
    }
}

private class Host(private val app: EngineApp) : FrontHost {
    override fun page(method: String, args: String, viewer: String, done: (String?) -> Unit) = app.page(method, args, viewer, done)
    override fun resend() = app.resend()
    override fun log(text: String) = app.log(text)
}
