package front

import com.notdxbi.dxbi.tv.BuildConfig
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.diagnostics.VeraWire
import com.notdxbi.dxbi.tv.phone.CatalogAgePipeline
import com.notdxbi.dxbi.tv.phone.awaitSideChannels
import com.notdxbi.dxbi.tv.phone.net.AddonBundle
import com.notdxbi.dxbi.tv.phone.net.AddonDescriptor
import com.notdxbi.dxbi.tv.phone.net.PluginSettings
import com.notdxbi.dxbi.tv.phone.net.RulesSnapshot
import com.notdxbi.dxbi.tv.phone.net.VeraAgeLookup
import com.notdxbi.dxbi.tv.phone.net.VeraDiskCache
import com.notdxbi.dxbi.tv.phone.net.VeraMetaKeep
import com.notdxbi.dxbi.tv.phone.net.VeraMoreAnswer
import com.notdxbi.dxbi.tv.phone.net.VeraNet
import com.notdxbi.dxbi.tv.phone.net.VeraPluginSettings
import com.notdxbi.dxbi.tv.phone.net.parseAddonBundle
import com.notdxbi.dxbi.tv.phone.ui.gridPosterSize
import com.notdxbi.dxbi.tv.phone.ui.search.SearchGridKept
import com.notdxbi.dxbi.tv.phone.ui.veraTmdbPosterSize
import java.io.File
import kotlin.concurrent.Volatile
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import standin.locked

/** What the app does for the engine. Every call can come from any thread */
interface FrontHost {
    /** Asks the hidden page for [method] ("phone.veraMore") with [args] (a JSON list) as [viewer]; [done] once, null when it has no answer */
    fun page(method: String, args: String, viewer: String, done: (String?) -> Unit)
    /** Asks the page to send its addons and rules again */
    fun resend()
    /** The names of what failed, never an address or a key */
    fun log(text: String)
}

/** [folder]: where the system may throw things away (Caches). [posterPx]: how wide a grid's poster is drawn. [settings]: the plugin's, as saved */
class FrontStart(val version: String, val beta: Boolean, val folder: String, val posterPx: Float, val settings: String?)

/**
 * What the iPhone app talks to, through [VeraShared.swift]: functions by name, JSON in and out, as listed in
 * `ios/Dxbi/Shared`. [ask] has one answer, [listen] several that each replace the one before, and [tell] none.
 *
 * Everything runs off the caller's thread, and as the viewer the page last sent the rules of: when that changes, all that
 * runs is called off, so nothing of one viewer reaches the next. An answer of null says it couldn't be found out.
 */
class Front internal constructor(
    private val host: FrontHost,
    private val folder: File,
    settingsText: String?,
    net: ((settings: () -> PluginSettings) -> VeraNet),
    internal val work: CoroutineDispatcher = Dispatchers.IO,
) {
    private val lock = Any()
    private var savedText = settingsText
    /** The account it was last told of, as a print. Nil: not told yet since the app opened */
    private var accountPrint: String? = null
    private var account = ""

    @Volatile
    internal var settings: PluginSettings = VeraPluginSettings.fromJson(settingsText)
        private set
    internal val net: VeraNet = net { settings }
    internal val ready = MutableStateFlow(false)
    internal val rules = MutableStateFlow<RulesSnapshot?>(null)
    private val bundle = MutableStateFlow<AddonBundle?>(null)

    private val failed = CoroutineExceptionHandler { _, e -> log("stopped", e) }
    private val app = CoroutineScope(SupervisorJob() + work + failed)
    private var viewing = newViewing()
    @Volatile
    private var agesAsked = false

    internal val browsing = Browsing(this)

    internal val pipeline = CatalogAgePipeline(
        applyRowFilter = this.net.addons::applyRowFilter,
        resolveBatch = this.net.ageLookup::resolveBatch,
        currentRules = { rules.value },
        currentViewerId = { viewerId },
        knownAge = this.net.ageLookup::known,
        knownGenres = this.net.ageLookup::knownGenres,
        ageVersion = { this.net.ageLookup.version.get() },
    )
    internal val moreAnswer = VeraMoreAnswer(
        settings = { settings },
        moreLike = this.net.moreLike,
        pipeline = pipeline,
        rules = { rules.value },
        viewerId = { viewerId },
        viewerKids = { kids },
        pageReady = { ready.value },
        page = { who, method, args -> page(who, method, *args) },
        diskCache = this.net.diskCache,
    )

    internal val viewerId: String? get() = rules.value?.viewerId
    internal val kids: Boolean get() = (rules.value?.kidsAge ?: 0) > 0

    private val asks: Map<String, suspend (JSONObject) -> Any?> = titleAsks() + searchAsks() + otherAsks()
    private val listens: Map<String, suspend (JSONObject, (Any) -> Unit) -> Unit> =
        titleListens() + searchListens() + otherListens()

    // MARK: What the app calls

    /** One answer as JSON text, or null. [done] is called once, whatever happens */
    fun ask(name: String, args: String, done: (String?) -> Unit): FrontJob {
        val what = asks[name] ?: return nothing(name, done)
        val answer = CompletableDeferred<String?>()
        return run(name, { cause -> done(if (cause == null && answer.isCompleted) answer.getCompletedOrNull() else null) }) {
            answer.complete(what(JSONObject(args))?.let(::textOf))
        }
    }

    /** [each]: one after the other, never two at once. [done]: once, after the last */
    fun listen(name: String, args: String, each: (String) -> Unit, done: () -> Unit): FrontJob {
        val what = listens[name] ?: return nothing(name) { done() }
        val turn = Any()
        return run(name, { done() }) {
            what(JSONObject(args)) { answer -> locked(turn) { each(textOf(answer)) } }
        }
    }

    /** What the page and the app say, in the order they said it: call it from one thread at a time, not the main one */
    fun tell(name: String, args: String) {
        try {
            val o = JSONObject(args)
            when (name) {
                "page" -> fromPage(o)
                "account" -> accountIs(o.optString("key"), o.optString("share"))
                "settings" -> settingsAre(if (o.isNull("text")) null else o.optString("text"))
                "browse" -> browsing.tell(o)
                "watched" -> browsing.watched(o.optString("type"), o.optString("id"), o.optBoolean("on"))
                "moodsChanged" -> SearchGridKept.clear()
                else -> host.log("$name: not something the engine is told")
            }
        } catch (e: Exception) {
            log(name, e)
        }
    }

    // MARK: Who's watching

    private fun newViewing() = CoroutineScope(SupervisorJob() + work + failed)

    private fun fromPage(o: JSONObject) {
        val data = o.optJSONObject("data")
        when (o.optString("type")) {
            "ready" -> ready.value = true
            "gone" -> ready.value = false
            "addons" -> bundle.value = parseAddonBundle(data)
            "rules" -> rulesAre(RulesSnapshot.fromJson(data))
        }
    }

    private fun rulesAre(new: RulesSnapshot?) {
        val old = rules.value
        val before = locked(lock) {
            val stop = if (old != null && old.viewerId != new?.viewerId) viewing.also { viewing = newViewing() } else null
            rules.value = new
            stop
        }
        before?.cancel()
        // (hidden or shown again: the grids kept for coming back to follow, as after Android's Hide)
        if (new != null && old?.viewerId == new.viewerId) {
            if (old.adultContent != new.adultContent || old.kidsAge != new.kidsAge) {
                SearchGridKept.clear()
                browsing.clearLeft(new.viewerId)
            } else {
                for (key in new.hidden - old.hidden) SearchGridKept.onTitleHidden(new.viewerId, key.substringBefore(':'), key.substringAfter(':'), true)
                for (key in old.hidden - new.hidden) SearchGridKept.onTitleHidden(new.viewerId, key.substringBefore(':'), key.substringAfter(':'), false)
            }
        }
        if (new != null && !agesAsked) {
            agesAsked = true
            app.launch { importAges(new.viewerId) }
        }
    }

    /** The ages the page's own lookup had found, so a kids profile isn't empty the first time (as Android's veraSeedAges) */
    private suspend fun importAges(who: String) {
        val list = page(who, "phone.veraKnownAges") as? JSONArray
        if (list == null) { agesAsked = false; return }
        net.ageLookup.importKnown((0 until list.length()).mapNotNull { i ->
            val e = list.optJSONArray(i) ?: return@mapNotNull null
            val age = (e.opt(1) as? Number)?.toInt() ?: return@mapNotNull null
            e.optString(0, "").takeIf { it.isNotEmpty() }?.let { it to age }
        })
    }

    /**
     * [key]: the account's own (empty: signed out), [share]: the one its borrowed keys are under. Only a print of it is kept,
     * to know the next time the app opens whether what's saved is still this account's
     */
    private fun accountIs(key: String, share: String) {
        val print = VeraPluginSettings.fingerprint(key)
        val file = File(folder, "vera-account")
        // (the page says who's signed in over and over, a guest too: only another account than the last one clears anything.
        // The system may throw the file away while the app is open)
        val last = accountPrint ?: if (file.exists()) file.readText() else null
        accountPrint = print
        if (last != print) {
            if (last != null) {
                moreAnswer.clearMemory()
                net.clearAccountCaches()
                browsing.clear()
                SearchGridKept.clear()
                agesAsked = false
                val before = locked(lock) {
                    rules.value = null
                    bundle.value = null
                    viewing.also { viewing = newViewing() }
                }
                before.cancel()
            }
            folder.mkdirs()
            file.writeText(print)
        }
        if (account != share) { account = share; readSettings() }
    }

    private fun settingsAre(text: String?) {
        if (text == savedText) return
        savedText = text
        readSettings()
    }

    private fun readSettings() {
        val old = settings
        val new = VeraPluginSettings.fromJson(savedText, account)
        settings = new
        if (old.tmdbKey != new.tmdbKey || old.tvdbKey != new.tvdbKey || old.mdblistKey != new.mdblistKey || old.veraOpenRouterKey != new.veraOpenRouterKey) net.onKeysChanged()
    }

    // MARK: What the functions use

    /** The page's answer as [who], or null: none, a failed one, or another viewer by now */
    internal suspend fun page(who: String, method: String, vararg args: Any?): Any? {
        if (viewerId != who) return null
        if (!ready.value && withTimeoutOrNull(PAGE_WAIT_MS) { ready.first { it } } == null) return null
        val answer = CompletableDeferred<String?>()
        host.page(method, JSONArray(args.toList()).toString(), who) { answer.complete(it) }
        val text = answer.await()
        return if (viewerId != who || text == null) null else parse(text)
    }

    /** Tells the page something as [who]; what it answers isn't waited for */
    internal fun say(who: String, method: String, vararg args: Any?) {
        if (viewerId == who && ready.value) host.page(method, JSONArray(args.toList()).toString(), who) { }
    }

    /** The viewer's addons, once the page has sent both them and the rules */
    internal suspend fun addons(): List<AddonDescriptor> = awaitSideChannels(resend = host::resend) {
        combine(bundle, rules) { b, r -> b?.takeIf { it.settled && r != null && it.viewer == r.viewerId } }.filterNotNull().first().addons
    }

    /** The viewer, once the page has sent their rules */
    internal suspend fun viewer(): String = rules.value?.viewerId ?: awaitSideChannels(resend = host::resend) { rules.filterNotNull().first().viewerId }

    /** Goes on when the asker has stopped waiting, until the viewer changes */
    internal fun forViewer(name: String, block: suspend CoroutineScope.() -> Unit): Job =
        locked(lock) { viewing }.launch { guarded(name) { block() } }

    internal fun log(name: String, e: Throwable) = host.log("$name: ${e::class.simpleName}")

    internal suspend fun guarded(name: String, block: suspend () -> Unit) {
        try {
            block()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            log(name, e)
        }
    }

    private fun run(name: String, over: (Throwable?) -> Unit, block: suspend () -> Unit): FrontJob {
        val job = forViewer(name) { block() }
        job.invokeOnCompletion(over)
        return object : FrontJob { override fun cancel() = job.cancel() }
    }

    private fun nothing(name: String, done: (String?) -> Unit): FrontJob {
        host.log("$name: not something the engine can do")
        done(null)
        return object : FrontJob { override fun cancel() {} }
    }

    companion object {
        /** As Android waits for the page to be up before it gives a title's streams up */
        private const val PAGE_WAIT_MS = 30_000L

        fun start(from: FrontStart, wire: VeraWire, host: FrontHost): Front {
            BuildConfig.VERSION_NAME = from.version
            BuildConfig.IS_BETA = from.beta
            gridPosterSize = veraTmdbPosterSize(from.posterPx)
            val folder = File(from.folder)
            VeraHttp.init(wire)
            VeraHttp.initApiCacheDir(File(folder, "vera-http"))
            return Front(host, folder, from.settings, { settings ->
                VeraNet.create(
                    settings = settings,
                    diskCache = VeraDiskCache(File(folder, "vera-tier1")),
                    metaCache = VeraDiskCache(File(folder, "vera-meta"), VeraMetaKeep.ENTRIES),
                    userAgent = VeraAgeLookup.wikidataUserAgent(from.version),
                )
            })
        }
    }
}

/** Something asked for, to be called off: it ends with no answer */
interface FrontJob { fun cancel() }

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
private fun <T> CompletableDeferred<T>.getCompletedOrNull(): T? = if (isCancelled) null else getCompleted()

internal fun textOf(answer: Any): String = when (answer) {
    is String -> JSONObject.quote(answer)
    is List<*> -> JSONArray(answer).toString()
    else -> answer.toString()
}

/** Any JSON value; null for JSON's own null, and for what isn't JSON */
internal fun parse(text: String): Any? = runCatching { JSONArray("[$text]").opt(0) }.getOrNull()?.takeIf { it != JSONObject.NULL }

/** An object from its fields; the null ones are left out. (`put` writes a plain list down as one string) */
internal fun json(vararg fields: Pair<String, Any?>) = JSONObject().apply { for ((k, v) in fields) if (v != null) put(k, if (v is Collection<*>) JSONArray(v) else v) }
