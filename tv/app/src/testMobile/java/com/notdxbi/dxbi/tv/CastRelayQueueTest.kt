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
    fun `a skip ends those before it`() {
        for (to in listOf(3, 7, 20, 0)) {
            var ended = 0
            val first = queue.ask(4) { ended++ }
            val second = queue.ask(5) { ended++ }
            val waiting = waits(second)
            assertEquals(0, ended)
            val newest = queue.ask(to) { ended++ }
            assertEquals("$to", listOf(false, false, true), listOf(queue.turn(first), waiting.now(), queue.turn(newest)))
            assertEquals(1, ended)
            queue.done(newest)
        }
    }

    /** The TV gave up on a part too early, while the one before it was still on its way */
    @Test
    fun `asking again for a part that waits leaves the one being sent alone`() {
        var ended = 0
        val first = queue.ask(4) { ended++ }
        val second = waits(queue.ask(5) { ended++ })
        val third = queue.ask(6) { ended++ }
        val again = queue.ask(5) { ended++ }
        assertFalse(second.now())
        assertTrue(queue.turn(first))
        assertEquals(0, ended)
        val turn = waits(again)
        assertTrue(turn.stillWaits())
        queue.done(first)
        assertTrue(turn.now())
        queue.done(again)
        assertTrue(queue.turn(third))
    }

    @Test
    fun `the part being sent, asked for again, begins again`() {
        var ended = 0
        val first = queue.ask(4) { ended++ }
        val second = queue.ask(5) { ended++ }
        val again = queue.ask(4) { ended++ }
        assertEquals(1, ended)
        assertFalse(queue.turn(first))
        assertTrue(queue.turn(again))
        queue.done(again)
        assertTrue(queue.turn(second))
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
