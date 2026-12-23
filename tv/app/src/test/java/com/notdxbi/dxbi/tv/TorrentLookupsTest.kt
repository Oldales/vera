package com.notdxbi.dxbi.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** A torrent nobody answers for never holds up the next one opened */
class TorrentLookupsTest {
    private fun CountDownLatch.soon() = await(5, TimeUnit.SECONDS)

    /** Waits for [latch] whatever happens, as a lookup that can't be stopped at once */
    private fun stubborn(latch: CountDownLatch) {
        while (true) try { latch.await(); return } catch (_: InterruptedException) { }
    }

    @Test
    fun `the next opening starts while the one before still waits for peers`() {
        val lookups = TorrentLookups()
        val asked = CountDownLatch(1)
        val release = CountDownLatch(1)
        val next = CountDownLatch(1)
        lookups.open("a/0") { asked.countDown(); stubborn(release) }
        assertTrue(asked.soon())
        lookups.open("b/0") { next.countDown() }
        assertTrue(next.soon())
        release.countDown()
    }

    @Test
    fun `the one before is told to stop, and knows it no longer counts`() {
        val lookups = TorrentLookups()
        val asked = CountDownLatch(1)
        val stopped = CountDownLatch(1)
        var counted = true
        lookups.open("a/0") { me ->
            asked.countDown()
            try { CountDownLatch(1).await() } catch (_: InterruptedException) { counted = lookups.isCurrent(me); stopped.countDown() }
        }
        assertTrue(asked.soon())
        lookups.cancel()
        assertTrue(stopped.soon())
        assertFalse(counted)
        assertNull(lookups.current)
    }

    @Test
    fun `the same torrent opened again is another opening`() {
        val lookups = TorrentLookups()
        val first = arrayOfNulls<TorrentLookups.Opening>(1)
        val ran = CountDownLatch(1)
        lookups.open("a/0") { first[0] = it; ran.countDown() }
        assertTrue(ran.soon())
        lookups.open("a/0") { }
        assertFalse(lookups.isCurrent(first[0]!!))
        assertEquals("a/0", lookups.current!!.key)
    }

    @Test
    fun `no more than three run at once, and only the newest of those waiting does`() {
        val lookups = TorrentLookups()
        val release = CountDownLatch(1)
        val started = CountDownLatch(3)
        val running = AtomicInteger()
        repeat(3) { n ->
            val here = CountDownLatch(1)
            lookups.open("a$n/0") { running.incrementAndGet(); started.countDown(); here.countDown(); stubborn(release) }
            assertTrue(here.soon())
        }
        assertTrue(started.soon())
        val skipped = AtomicInteger()
        val last = CountDownLatch(1)
        lookups.open("b/0") { skipped.incrementAndGet() }
        lookups.open("c/0") { last.countDown() }
        assertFalse(last.await(200, TimeUnit.MILLISECONDS))
        assertEquals(3, running.get())
        release.countDown()
        assertTrue(last.soon())
        assertEquals(0, skipped.get())
    }

    @Test
    fun `the time limit starts with the lookup, not with the wait for its turn`() {
        var now = 1_000L
        val lookups = TorrentLookups(now = { now })
        val go = CountDownLatch(1)
        val asked = CountDownLatch(1)
        lookups.open("a/0") { me -> go.await(); lookups.asking(me); asked.countDown() }
        now = 41_000L
        assertEquals(25_000L, lookups.timeLeft("a/0", askedAt = 1_000L, limitMs = 65_000L))
        go.countDown()
        assertTrue(asked.soon())
        assertEquals(65_000L, lookups.timeLeft("a/0", askedAt = 1_000L, limitMs = 65_000L))
        now = 106_000L
        assertEquals(0L, lookups.timeLeft("a/0", askedAt = 1_000L, limitMs = 65_000L))
    }
}
