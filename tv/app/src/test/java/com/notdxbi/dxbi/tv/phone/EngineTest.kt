package com.notdxbi.dxbi.tv.phone

import com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

class EngineTest {

    @Before
    fun setUp() {
        VeraOpTimes.reset()
    }

    @After
    fun tearDown() {
        VeraOpTimes.reset()
    }

    private fun parseSent(script: String): JSONObject =
        JSONObject(script.substringAfter(".handle(").removeSuffix(")"))

    private fun reply(id: Int, ok: Boolean, data: Any? = null, error: String? = null): String =
        JSONObject().put("type", "reply").put("id", id).put("ok", ok).apply {
            if (ok) put("data", data ?: JSONObject.NULL)
            if (error != null) put("error", error)
        }.toString()

    @Test
    fun coldStartCallsQueueBeforeFirstReadyAndResolveOnReply() = runBlocking {
        var now = 1_000L
        val sent = mutableListOf<JSONObject>()
        val engine = Engine({ sent += parseSent(it) }, clock = { now })

        assertFalse(engine.ready.value)

        val pending = async(start = CoroutineStart.UNDISPATCHED) {
            engine.call("dx", JSONObject().put("method", "phone.viewers"), timeoutMs = 5_000)
        }
        assertEquals(1, sent.size)
        val id = sent[0].getInt("id")
        assertEquals("dx", sent[0].getString("op"))
        assertFalse(pending.isCompleted)

        now = 1_400L
        engine.onMessage("""{"type":"ready"}""")
        assertTrue(engine.ready.value)

        engine.onMessage(reply(id, ok = true, data = "ok"))
        assertEquals("ok", pending.await())
    }

    @Test
    fun goneDrainsInFlightPendingCallsWithPageRestartedFailure() = runBlocking {
        var now = 2_000L
        val sent = mutableListOf<JSONObject>()
        val engine = Engine({ sent += parseSent(it) }, clock = { now })

        engine.onMessage("""{"type":"ready"}""")
        assertTrue(engine.ready.value)

        val first = async(start = CoroutineStart.UNDISPATCHED) {
            runCatching { engine.call("get", JSONObject().put("field", "ctx"), timeoutMs = 5_000) }
        }
        val second = async(start = CoroutineStart.UNDISPATCHED) {
            runCatching { engine.call("dx", JSONObject().put("method", "phone.download"), timeoutMs = 5_000) }
        }
        assertEquals(2, sent.size)
        assertFalse(first.isCompleted)
        assertFalse(second.isCompleted)

        now = 2_500L
        engine.onMessage("""{"type":"gone"}""")
        assertFalse(engine.ready.value)

        for (call in listOf(first, second)) {
            val err = call.await().exceptionOrNull()
            assertTrue("Expected Engine.Failure, got $err", err is Engine.Failure)
            assertEquals("The page restarted", err?.message)
        }
    }

    @Test
    fun postGoneCallsFailFastWithoutSending() = runBlocking {
        val sent = mutableListOf<JSONObject>()
        val engine = Engine({ sent += parseSent(it) }, clock = { 3_000L })

        engine.onMessage("""{"type":"ready"}""")
        engine.onMessage("""{"type":"gone"}""")
        sent.clear()

        try {
            engine.call("get", JSONObject().put("field", "ctx"), timeoutMs = 5_000)
            fail("Expected Engine.Failure")
        } catch (e: Engine.Failure) {
            assertEquals("The page restarted", e.message)
        }
        assertTrue(sent.isEmpty())
    }

    @Test
    fun nextReadyRecoversFromGoneAndRewatchesFields() = runBlocking {
        val sent = mutableListOf<JSONObject>()
        val engine = Engine({ sent += parseSent(it) }, clock = { 4_000L })

        engine.state("ctx")
        engine.onMessage("""{"type":"ready"}""")
        engine.onMessage("""{"type":"gone"}""")

        try {
            engine.call("get", JSONObject().put("field", "ctx"), timeoutMs = 5_000)
            fail("Expected Engine.Failure while gone")
        } catch (e: Engine.Failure) {
            assertEquals("The page restarted", e.message)
        }

        sent.clear()
        engine.onMessage("""{"type":"ready"}""")
        assertTrue(engine.ready.value)
        assertEquals(1, sent.size)
        assertEquals("watch", sent[0].getString("op"))
        assertEquals("ctx", sent[0].getJSONObject("args").getJSONArray("fields").getString(0))

        val call = async(start = CoroutineStart.UNDISPATCHED) {
            engine.call("get", JSONObject().put("field", "ctx"), timeoutMs = 5_000)
        }
        assertEquals(2, sent.size)
        val id = sent[1].getInt("id")
        engine.onMessage(reply(id, ok = true, data = "recovered"))
        assertEquals("recovered", call.await())
    }

    @Test
    fun ranAllAlongReturnsFalseImmediatelyWhenNotReady() = runBlocking {
        val sent = mutableListOf<JSONObject>()
        var nextPaused = 1_000L
        lateinit var engine: Engine
        engine = Engine(
            run = { script ->
                val msg = parseSent(script)
                sent += msg
                if (msg.getString("op") == "veraPing") {
                    engine.onMessage(reply(msg.getInt("id"), ok = true, data = JSONObject().put("paused", nextPaused)))
                }
            },
            clock = { 5_000L },
        )

        // Cold start (not ready yet)
        assertFalse(engine.ranAllAlong(20_000L, seen = true))
        assertTrue(sent.isEmpty())

        // Ready -> pings the page
        engine.onMessage("""{"type":"ready"}""")
        assertTrue(engine.ranAllAlong(20_000L, seen = true))
        assertEquals(1, sent.size)
        assertEquals("veraPing", sent[0].getString("op"))

        nextPaused = 5_000L
        assertFalse(engine.ranAllAlong(20_000L, seen = true))

        // Gone -> returns false immediately without pinging
        engine.onMessage("""{"type":"gone"}""")
        sent.clear()
        nextPaused = 0L
        assertFalse(engine.ranAllAlong(20_000L, seen = true))
        assertTrue(sent.isEmpty())
    }

    @Test
    fun goneBeforeInitialReadyDrainsInFlightWithoutBlockingColdStart() = runBlocking {
        val sent = mutableListOf<JSONObject>()
        val engine = Engine({ sent += parseSent(it) }, clock = { 6_000L })

        val first = async(start = CoroutineStart.UNDISPATCHED) {
            runCatching { engine.call("dx", JSONObject().put("method", "phone.viewers"), timeoutMs = 5_000) }
        }
        engine.onMessage("""{"type":"gone"}""")
        val err = first.await().exceptionOrNull()
        assertTrue("Expected Engine.Failure, got $err", err is Engine.Failure)
        assertEquals("The page restarted", err?.message)

        // Still before initial ready: a subsequent cold-start call queues instead of failing fast
        val second = async(start = CoroutineStart.UNDISPATCHED) {
            engine.call("dx", JSONObject().put("method", "phone.viewers"), timeoutMs = 5_000)
        }
        assertEquals(2, sent.size)
        assertFalse(second.isCompleted)

        engine.onMessage("""{"type":"ready"}""")
        engine.onMessage(reply(sent[1].getInt("id"), ok = true, data = "ready-ok"))
        assertEquals("ready-ok", second.await())
    }
}
