package engine

import com.notdxbi.dxbi.tv.diagnostics.VeraWire
import com.notdxbi.dxbi.tv.diagnostics.WireAnswer
import com.notdxbi.dxbi.tv.diagnostics.WireAsk
import com.notdxbi.dxbi.tv.phone.VeraMediaDestination
import front.Front
import front.FrontHost
import front.FrontJob
import front.FrontStart
import okhttp3.Call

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
