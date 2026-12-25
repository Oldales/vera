package java.lang

import kotlin.concurrent.Volatile
import kotlin.native.concurrent.ObsoleteWorkersApi
import kotlin.native.concurrent.TransferMode
import kotlin.native.concurrent.Worker
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull

/** Java's thread, as far as Android's tests start one */
@OptIn(ObsoleteWorkersApi::class)
class Thread(private val work: () -> Unit, @Suppress("UNUSED_PARAMETER") name: String) {
    constructor(work: () -> Unit) : this(work, "")

    var isDaemon = false
    private val over = CompletableDeferred<Unit>()
    @Volatile private var started = false
    val isAlive get() = started && !over.isCompleted

    fun start() {
        started = true
        val worker = Worker.start()
        worker.execute(TransferMode.SAFE, { this }) { it.run() }
        worker.requestTermination()
    }

    private fun run() { try { work() } finally { over.complete(Unit) } }

    /** (nothing here waits in a way that can be broken off) */
    fun interrupt() {}

    fun join(ms: Long = 0) = runBlocking { if (!started) Unit else if (ms > 0) { withTimeoutOrNull(ms) { over.await() }; Unit } else over.await() }

    companion object {
        fun sleep(ms: Long) = platform.posix.usleep((ms * 1000).toUInt()).let {}
    }
}
