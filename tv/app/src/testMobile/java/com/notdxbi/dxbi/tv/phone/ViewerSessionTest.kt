package com.notdxbi.dxbi.tv.phone

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ViewerSessionTest {

    @Test
    fun viewerSwitchCancelsAllViewerJobsWhileParentJobsSurvive() = runBlocking {
        val parentScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val session = ViewerSession(parentScope)
            val parentStarted = CompletableDeferred<Unit>()
            val parentJob = parentScope.launch {
                parentStarted.complete(Unit)
                awaitCancellation()
            }
            val viewerStarted1 = CompletableDeferred<Unit>()
            val viewerStarted2 = CompletableDeferred<Unit>()
            val viewerJob1 = session.launchForViewer {
                viewerStarted1.complete(Unit)
                awaitCancellation()
            }
            val viewerJob2 = session.launchForViewer {
                viewerStarted2.complete(Unit)
                awaitCancellation()
            }
            parentStarted.await()
            viewerStarted1.await()
            viewerStarted2.await()

            val gen1 = session.onViewerSwitch()
            viewerJob1.join()
            viewerJob2.join()

            assertEquals(1L, gen1)
            assertEquals(1L, session.viewerGeneration.get())
            assertTrue("viewerJob1 cancelled atomically", viewerJob1.isCancelled)
            assertTrue("viewerJob2 cancelled atomically", viewerJob2.isCancelled)
            assertTrue("parent-scope account collector still active", parentJob.isActive)

            // New viewer-scoped work runs cleanly on the refreshed viewerScope
            val freshRan = CompletableDeferred<Boolean>()
            val freshJob = session.launchForViewer { freshRan.complete(true) }
            assertTrue(freshRan.await())
            freshJob.join()
            assertTrue(parentJob.isActive)

            val gen2 = session.resetViewerScope()
            assertEquals(2L, gen2)
            assertEquals(2L, session.viewerGeneration.get())
            assertTrue(parentJob.isActive)
        } finally {
            parentScope.cancel()
        }
    }

    @Test
    fun switchBuffersFieldUpdatesAndReplaysLatestInArrivalOrder() {
        val parentScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val session = ViewerSession(parentScope)
            val delivered = mutableListOf<Pair<String, String>>()
            session.registerFieldHandler("continue_watching_preview") { delivered += "continue" to it.optString("v") }
            session.registerFieldHandler("board") { delivered += "board" to it.optString("v") }

            // Outside a switch: delivered immediately
            session.onFieldUpdate("continue_watching_preview", JSONObject().put("v", "initial"))
            assertEquals(listOf("continue" to "initial"), delivered)
            delivered.clear()

            // During a switch: buffered, latest payload per field kept
            session.beginSwitch()
            assertTrue(session.switching)
            session.onFieldUpdate("board", JSONObject().put("v", "b1"))
            session.onFieldUpdate("continue_watching_preview", JSONObject().put("v", "c1"))
            session.onFieldUpdate("board", JSONObject().put("v", "b2"))
            assertTrue("nothing delivered while switching", delivered.isEmpty())

            session.endSwitch()
            assertFalse(session.switching)
            assertEquals(
                listOf("board" to "b2", "continue" to "c1"),
                delivered,
            )

            // A second endSwitch does not replay twice
            delivered.clear()
            session.endSwitch()
            assertTrue(delivered.isEmpty())

            // beginSwitch discards any stray state and replayFieldNow invokes handler directly
            session.replayFieldNow("continue_watching_preview", JSONObject().put("v", "reread"))
            assertEquals(listOf("continue" to "reread"), delivered)
        } finally {
            parentScope.cancel()
        }
    }

    @Test
    fun twoTierCleanupRegistryIsolatesViewerFromAccountAndPassesSigningOut() {
        val parentScope = CoroutineScope(SupervisorJob() + Dispatchers.Unconfined)
        try {
            val session = ViewerSession(parentScope)
            val events = mutableListOf<String>()

            session.registerViewerCleanup("cache-a") { events += "viewer:a" }
            session.registerViewerCleanup("cache-b") { events += "viewer:b" }
            // Re-registering by name updates in place without duplicating
            session.registerViewerCleanup("cache-a") { events += "viewer:a2" }

            session.registerAccountCleanup("acct-net") { events += "acct:net" }
            session.registerAccountCleanup("acct-signout") { signingOut ->
                events += "acct:signout=$signingOut"
            }

            assertEquals(listOf("cache-a", "cache-b"), session.cleanup.viewerCleanupNames())
            assertEquals(listOf("acct-net", "acct-signout"), session.cleanup.accountCleanupNames())

            // Viewer switch runs viewer tier only and leaves accountGeneration untouched
            session.onViewerSwitch()
            assertEquals(listOf("viewer:a2", "viewer:b"), events)
            assertEquals(1L, session.viewerGeneration.get())
            assertEquals(0L, session.accountGeneration.get())

            // Account switch runs viewer tier then account tier with signingOut=false
            events.clear()
            val acctGen1 = session.onAccountChange(signingOut = false)
            assertEquals(1L, acctGen1)
            assertEquals(2L, session.viewerGeneration.get())
            assertEquals(1L, session.accountGeneration.get())
            assertEquals(
                listOf("viewer:a2", "viewer:b", "acct:net", "acct:signout=false"),
                events,
            )

            // Sign-out runs both tiers with signingOut=true and advances both generations
            events.clear()
            val acctGen2 = session.onAccountChange(signingOut = true)
            assertEquals(2L, acctGen2)
            assertEquals(3L, session.viewerGeneration.get())
            assertEquals(2L, session.accountGeneration.get())
            assertEquals(
                listOf("viewer:a2", "viewer:b", "acct:net", "acct:signout=true"),
                events,
            )

            // Key-change tier runs independently without disturbing viewer or account generations
            session.registerKeyChangeCleanup("ui-about") { events += "key:about" }
            session.registerKeyChangeCleanup("net-keys") { events += "key:net" }
            // Re-registering by name updates in place without duplicating
            session.registerKeyChangeCleanup("ui-about") { events += "key:about2" }
            assertEquals(listOf("ui-about", "net-keys"), session.cleanup.keyChangeCleanupNames())

            events.clear()
            val keyGen1 = session.onKeyChange()
            assertEquals(1L, keyGen1)
            assertEquals(1L, session.keyChangeGeneration.get())
            assertEquals(3L, session.viewerGeneration.get())
            assertEquals(2L, session.accountGeneration.get())
            assertEquals(listOf("key:about2", "key:net"), events)
        } finally {
            parentScope.cancel()
        }
    }
}
