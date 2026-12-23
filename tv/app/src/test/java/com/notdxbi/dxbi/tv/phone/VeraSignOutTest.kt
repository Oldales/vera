package com.notdxbi.dxbi.tv.phone

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Sign out has to reach Stremio's page, however early it's tapped (mirrors `vera/proofs/AccountWatchSpec.lean`) */
class VeraSignOutTest {

    private class Page(scope: CoroutineScope, heldBefore: Boolean = false, retryMs: Long = 60_000) {
        val ready = MutableStateFlow(false)
        val asked = MutableStateFlow(0)
        var confirmed = 0
        val signOut = VeraSignOut(scope, ready, heldBefore, retryMs, askPage = { asked.value++ }, confirmed = { confirmed++ })
    }

    @Test
    fun aSignedInSnapshotIsNotTakenUntilThePageSignedOut() {
        assertEquals(HeldSignOut(take = false, held = true), heldSignOut(held = true, signedIn = true))
        assertEquals(HeldSignOut(take = true, held = false), heldSignOut(held = true, signedIn = false))
        assertEquals(HeldSignOut(take = true, held = false), heldSignOut(held = false, signedIn = true))
        assertEquals(HeldSignOut(take = true, held = false), heldSignOut(held = false, signedIn = false))
    }

    @Test
    fun aSignOutTappedBeforeThePageIsUpIsAskedForOnceItIs() = runBlocking {
        val page = Page(this)
        page.signOut.begin()
        val job = page.signOut.finish()
        repeat(3) { yield() }
        assertEquals("nothing to ask while the page starts", 0, page.asked.value)

        page.ready.value = true
        withTimeout(5_000) { page.asked.first { it == 1 } }
        assertFalse("the account it's signing out doesn't come back", page.signOut.takes(signedIn = true))
        assertFalse(page.signOut.takes(signedIn = true))
        assertEquals(0, page.confirmed)

        assertTrue(page.signOut.takes(signedIn = false))
        withTimeout(5_000) { job.join() }
        assertEquals(1, page.confirmed)
        assertEquals(1, page.asked.value)
        assertTrue("the next account signs in", page.signOut.takes(signedIn = true))
    }

    @Test
    fun aSignOutFromBeforeARestartStillHolds() = runBlocking {
        val page = Page(this, heldBefore = true)
        assertTrue(page.signOut.waiting)
        assertFalse(page.signOut.takes(signedIn = true))
        page.ready.value = true
        val job = page.signOut.finish()
        withTimeout(5_000) { page.asked.first { it == 1 } }
        page.signOut.takes(signedIn = false)
        withTimeout(5_000) { job.join() }
        assertFalse(page.signOut.waiting)
    }

    @Test
    fun aPageThatDoesNotAnswerIsAskedAgain() = runBlocking {
        val page = Page(this, retryMs = 10)
        page.ready.value = true
        page.signOut.begin()
        page.signOut.finish()
        withTimeout(5_000) { page.asked.first { it >= 3 } }
        assertTrue(page.signOut.waiting)
        page.signOut.takes(signedIn = false)
        withTimeout(5_000) { page.signOut.finish().join() }
    }

    @Test
    fun signingInWaitsForIt() = runBlocking {
        val page = Page(this)
        assertTrue("nothing to wait for", page.signOut.settled(ms = 1))
        page.signOut.begin()
        assertFalse("the page never came up", page.signOut.settled(ms = 30))
        page.ready.value = true
        val settled = async(start = CoroutineStart.UNDISPATCHED) { page.signOut.settled(ms = 5_000) }
        withTimeout(5_000) { page.asked.first { it == 1 } }
        assertFalse(settled.isCompleted)
        page.signOut.takes(signedIn = false)
        assertTrue(settled.await())
        assertEquals(1, page.confirmed)
        coroutineContext.cancelChildren()
    }
}
