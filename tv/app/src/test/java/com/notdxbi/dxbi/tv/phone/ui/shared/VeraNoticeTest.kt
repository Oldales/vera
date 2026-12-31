package com.notdxbi.dxbi.tv.phone.ui.shared

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.Notice
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test

/** A delete in History waits for its notice to go: it's told once, whichever way the notice went, and never after Undo */
class VeraNoticeTest {
    private val said = mutableListOf<String>()
    private val notice = Notice("Deleted", "Undo", onAction = { said += "undo" }, onGone = { said += "gone" })

    @Test
    fun `Undo is the only thing told when it's tapped`() = runBlocking {
        notice.run({ true }) { said += "dismissed" }
        assertEquals(listOf("undo"), said)
    }

    @Test
    fun `its time is up`() = runBlocking {
        notice.run({ false }) { said += "dismissed" }
        assertEquals(listOf("gone"), said)
    }

    @Test
    fun `another notice takes its place`() = runBlocking {
        val showing = launch(start = CoroutineStart.UNDISPATCHED) { notice.run({ awaitCancellation() }) { said += "dismissed" } }
        showing.cancelAndJoin()
        // (a close that comes after it has nothing left to take off the screen)
        notice.close()
        assertEquals(listOf("gone"), said)
    }

    @Test
    fun `closed, while it shows and before it does`() = runBlocking {
        for (early in listOf(false, true)) {
            said.clear()
            val one = Notice("Deleted", "Undo", onAction = { said += "undo" }, onGone = { said += "gone" })
            val off = CompletableDeferred<Boolean>()
            if (early) one.close()
            val showing = launch(start = CoroutineStart.UNDISPATCHED) { one.run({ off.await() }) { said += "dismissed"; off.complete(false) } }
            one.close()
            showing.join()
            assertEquals(listOf("dismissed", "gone"), said)
        }
    }
}
