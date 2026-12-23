package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastRelayQueue
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/** CastRelaySpec.lean, "Whose turn it is" */
class CastRelayQueueTest {
    private val queue = CastRelayQueue()

    private fun waits(ask: CastRelayQueue.Ask) = CompletableFuture.supplyAsync { queue.turn(ask) }
    private fun CompletableFuture<Boolean>.now() = get(5, TimeUnit.SECONDS)
    private fun CompletableFuture<Boolean>.stillWaits() = try { get(150, TimeUnit.MILLISECONDS); false } catch (_: TimeoutException) { true }

    @Test
    fun `the next part waits for the one being sent`() {
        val first = queue.ask(4)
        val second = queue.ask(5)
        val third = queue.ask(6)
        assertTrue(queue.turn(first))
        val turn = waits(second)
        val last = waits(third)
        assertTrue(turn.stillWaits())
        queue.done(first)
        assertTrue(turn.now())
        assertTrue(last.stillWaits())
        queue.done(second)
        assertTrue(last.now())
    }

    @Test
    fun `one given up while it waits doesn't let the one after it in early`() {
        val first = queue.ask(4)
        val second = queue.ask(5)
        val third = queue.ask(6)
        queue.done(second)
        assertFalse(queue.turn(second))
        val last = waits(third)
        assertTrue(last.stillWaits())
        queue.done(first)
        assertTrue(last.now())
    }

    @Test
    fun `a seek, or the same part again, ends those before it`() {
        for (again in listOf(4, 5, 20, 0)) {
            val first = queue.ask(4)
            val second = queue.ask(5)
            val ended = waits(second)
            val newest = queue.ask(again)
            assertEquals("$again", listOf(false, false, true), listOf(queue.turn(first), ended.now(), queue.turn(newest)))
            queue.done(newest)
        }
    }

    @Test
    fun `nothing is sent once the cast is over`() {
        val first = queue.ask(1)
        val second = waits(queue.ask(2))
        queue.close()
        assertFalse(second.now())
        assertFalse(queue.turn(first))
        assertFalse(queue.turn(queue.ask(3)))
    }
}
