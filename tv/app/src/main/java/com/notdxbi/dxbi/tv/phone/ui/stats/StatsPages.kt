package com.notdxbi.dxbi.tv.phone.ui.stats

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.notdxbi.dxbi.tv.phone.ui.StatsHistory
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * History as far as it was looked at: 200 rows an answer, one question at a time. [ask] gets where the last answer stopped,
 * "" for the start, and gives null when there was no answer.
 */
internal class StatsPages(
    private val scope: CoroutineScope,
    private val ask: suspend (String) -> StatsHistory?,
    private val pause: suspend (Long) -> Unit = { delay(it) },
) {
    var all by mutableStateOf<StatsHistory?>(null)
        private set
    /** The last look at its start never came. (With rows from before, those stay) */
    var failed by mutableStateOf(false)
        private set
    private val asking = Mutex()
    private var going: Job? = null

    /** From its start again, as far as it was there already: true when it's new. An answer that stops halfway leaves what there was */
    suspend fun again(): Boolean = asking.withLock {
        val had = all?.rows?.size ?: 0
        var now = ask("") ?: run { failed = true; return@withLock false }
        while (now.next.isNotEmpty() && now.rows.size < had.coerceAtLeast(1)) {
            now = now.plus(ask(now.next) ?: if (had == 0) break else return@withLock false)
        }
        all = now
        failed = false
        true
    }

    /** The end of the list is near. It waits for a look that's going on, and tries again when there's no answer: the list
     *  says so once, not again while its end stays in sight */
    fun more() {
        if (going?.isActive == true || all?.next.isNullOrEmpty()) return
        going = scope.launch {
            for (wait in RETRY_MS) {
                if (further()) return@launch
                pause(wait)
            }
        }
    }

    private suspend fun further(): Boolean = asking.withLock {
        var now = all ?: return@withLock true
        val had = now.rows.size
        // (an answer can have no rows and still say there are more)
        while (now.next.isNotEmpty() && now.rows.size == had) now = now.plus(ask(now.next) ?: return@withLock false)
        all = now
        true
    }

    /** As far back as [day], "2025-11-18", or all of a month, "2025-11" */
    suspend fun reach(day: String) = asking.withLock {
        var now = all ?: return@withLock
        while (now.next.isNotEmpty() && now.rows.lastOrNull().let { it == null || it.day >= day }) now = now.plus(ask(now.next) ?: break)
        all = now
    }

    /** What was just changed here, before the next look says the same */
    fun change(to: (StatsHistory) -> StatsHistory) {
        all = all?.let(to)
    }

    fun tryAgain() {
        failed = false
    }

    private companion object {
        val RETRY_MS = listOf(2_000L, 5_000L, 15_000L, 0L)
    }
}
