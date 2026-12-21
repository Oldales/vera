package com.notdxbi.dxbi.tv.phone

import kotlinx.coroutines.launch
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/**
 * The phone app's way into Stremio: the page underneath (Stremio's web app, dx.bi's plugin and
 * dxbi-engine.js) does Stremio's work, and the native screens read its state and ask it for things.
 *
 * To the page: `window.__dxbiEngine.handle({id, op, args})`, run by [run].
 * From the page (through Bridge.engine): `{type: "reply", id, ok, data | error}`,
 * `{type: "state", field, data}` for each watched model as it changes, and `{type: "ready"}`.
 */
class Engine(
    private val run: (String) -> Unit,
    private val clock: () -> Long = { android.os.SystemClock.uptimeMillis() },
) {

    class Failure(message: String) : Exception(message)

    private val ids = AtomicInteger()
    private val pending = ConcurrentHashMap<Int, CompletableDeferred<Any?>>()
    private val states = ConcurrentHashMap<String, MutableStateFlow<JSONObject?>>()
    private val watched = ConcurrentHashMap.newKeySet<String>()

    /** Whether Stremio's core is up in the page (it starts again with the page after a crash) */
    val ready = MutableStateFlow(false)
    @Volatile private var seenReady = false
    @Volatile private var gone = false

    /** Side-channel addon manifests & restriction rules synced from dxbi-engine.js for native HTTP */
    val addons = MutableStateFlow<JSONObject?>(null)
    val rules = MutableStateFlow<JSONObject?>(null)

    fun clearSideChannels() {
        addons.value = null
        rules.value = null
        states["meta_details"]?.value = null
        states["installed_addons"]?.value = null
        // (REV 106 review: the page had often just sent the new account's, and its duplicate check kept it from
        // sending them again, so Home, Search and Discover waited for good: it's asked for both afresh)
        resendSideChannels()
    }

    /** Asks the page to send its addon list and rules again, past its duplicate check */
    fun resendSideChannels() {
        run("window.__dxbiEngine && window.__dxbiEngine.veraResendSideChannels && window.__dxbiEngine.veraResendSideChannels()")
    }

    /** Stremio's core events: UserAuthenticated, Error ({source, error: {message}}), LibraryItemsPulledFromAPI… */
    val events = MutableSharedFlow<Pair<String, JSONObject?>>(extraBufferCapacity = 16)

    /** A model's state as the screens need it (dxbi-engine.js trims it), kept current; null until it arrives */
    fun veraProblem(kind: String, code: String, error: Exception) {
        val details = JSONObject().put("error", error.javaClass.simpleName)
        run("window.veraLog?.add(" + JSONObject.quote(kind) + "," + JSONObject.quote(code) + "," + details + ")")
    }

    fun veraLog(kind: String, code: String, details: JSONObject = JSONObject()) {
        run("window.veraLog?.enabled?.() && window.veraLog.add(" + JSONObject.quote(kind) + "," + JSONObject.quote(code) + "," + details + ")")
    }

    /** REV 120: what the app timed itself (VeraOpTimes), handed to the page's problem log */
    suspend fun veraTimings() {
        if (!ready.value) return
        val times = com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.next() ?: return
        val args = JSONObject().put("list", times.list).put("notes", times.notes).put("id", times.id).put("account", times.owner ?: JSONObject.NULL)
        val taken = try {
            call("veraTimings", args) == true
        } catch (_: kotlinx.coroutines.TimeoutCancellationException) {
            false
        } catch (_: Failure) {
            false
        }
        if (taken) com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.taken(times)
    }

    // (REV 120: when the page began to load)
    private val veraBegan = clock()
    private var veraStartTimed = false

    fun state(field: String): StateFlow<JSONObject?> {
        val flow = states.getOrPut(field) { MutableStateFlow(null) }
        if (watched.add(field)) send("watch", JSONObject().put("fields", JSONArray(watched.toList())))
        return flow
    }

    /** Asks the page for something and waits for its answer (a JSONObject, JSONArray, string, number… or null) */
    suspend fun call(op: String, args: JSONObject = JSONObject(), timeoutMs: Long = 20_000): Any? {
        if (gone && !ready.value) throw Failure("The page restarted")
        val id = ids.incrementAndGet()
        val answer = CompletableDeferred<Any?>()
        pending[id] = answer
        if (gone && !ready.value) {
            pending.remove(id)
            throw Failure("The page restarted")
        }
        send(op, args, id)
        val startedAt = clock()
        val onScreen = inFront()
        // (REV 120: a page that hangs can't say so itself: which call it left waiting, told once it's back)
        fun failed(code: String, sum: String, name: String, ms: Long = clock() - startedAt) {
            if (op == "veraTimings" || op == "veraPing") return
            // (told after the page was asked: it's still the account's it began under)
            val ago = (clock() - startedAt - ms).coerceAtLeast(0)
            com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.add(sum, ms, failed = true, ago = ago)
            com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.note(code, name, ms, ago)
        }
        return try {
            withTimeout(timeoutMs) { answer.await() }
        } catch (e: kotlinx.coroutines.TimeoutCancellationException) {
            if (clock() - startedAt >= timeoutMs) {
                val field = args.optString("field")
                val name = if (op == "dx") args.optString("method") else if (field.isNotEmpty()) "$op $field" else op
                // (REV 122: a page that isn't running at all, paused in the background, hasn't left the call hanging: it
                // says so itself once it's back, as "page not running")
                if (op != "veraPing" && op != "veraTimings") {
                    val ms = clock() - startedAt
                    val seen = onScreen && inFront()
                    checks.launch { if (ranAllAlong(ms, seen)) failed("waiting", "bridge timeout", name, ms) }
                }
            }
            throw e
        } catch (e: Failure) {
            if (e.message.orEmpty().startsWith("dx.bi didn't load in time")) failed("failed", "plugin load timeout", "plugin load timeout")
            throw e
        } finally {
            pending.remove(id)
        }
    }

    // (REV 122) Whether the page ran while a call waited [ms]: it answers the simplest call in 3 s, and says it wasn't
    // paused for 5 s or more meanwhile. One that doesn't answer with the app in front ([seen]) hangs; in the background
    // it's only paused
    private val checks = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.Default)
    internal suspend fun ranAllAlong(ms: Long, seen: Boolean): Boolean {
        if (!ready.value) return false
        return try {
            ((call("veraPing", JSONObject().put("ms", ms + 3_000), 3_000) as? JSONObject)?.optLong("paused", 0) ?: 0) < 5_000
        } catch (_: kotlinx.coroutines.TimeoutCancellationException) {
            seen && inFront()
        } catch (_: Failure) {
            false
        }
    }

    private fun inFront(): Boolean = try {
        val state = android.app.ActivityManager.RunningAppProcessInfo()
        android.app.ActivityManager.getMyMemoryState(state)
        state.importance <= android.app.ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
    } catch (_: RuntimeException) {
        false
    }

    /** Fire and forget */
    fun send(op: String, args: JSONObject = JSONObject(), id: Int = 0) {
        val message = JSONObject().put("id", id).put("op", op).put("args", args).put("at", System.currentTimeMillis())
        run("window.__dxbiEngine && window.__dxbiEngine.handle($message)")
    }

    fun onMessage(json: String) {
        val message = try { JSONObject(json) } catch (_: Exception) { return }
        when (message.optString("type")) {
            "reply" -> pending.remove(message.optInt("id"))?.let { answer ->
                if (message.optBoolean("ok")) answer.complete(message.opt("data").takeUnless { it == JSONObject.NULL })
                else answer.completeExceptionally(Failure(message.optString("error", "the page couldn't do that")))
            }
            "state" -> {
                val field = message.optString("field")
                states.getOrPut(field) { MutableStateFlow(null) }.value = message.optJSONObject("data")
            }
            "ready" -> {
                seenReady = true
                gone = false
                if (!veraStartTimed) {
                    veraStartTimed = true
                    val ms = clock() - veraBegan
                    com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.add("engine start", ms)
                    if (ms >= 10_000) com.notdxbi.dxbi.tv.diagnostics.VeraOpTimes.note("waiting", "engine start", ms)
                }
                ready.value = true
                // A page that started again has forgotten what was watched
                if (watched.isNotEmpty()) send("watch", JSONObject().put("fields", JSONArray(watched.toList())))
            }
            "addons" -> addons.value = message.optJSONObject("data")
            "rules" -> rules.value = message.optJSONObject("data")
            "event" -> events.tryEmit(message.optString("event") to message.optJSONObject("args"))
            "gone" -> {
                if (seenReady) gone = true
                ready.value = false
                pending.keys.toList().forEach { pending.remove(it)?.completeExceptionally(Failure("The page restarted")) }
            }
        }
    }
}
