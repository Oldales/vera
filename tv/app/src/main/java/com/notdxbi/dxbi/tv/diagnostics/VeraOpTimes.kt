package com.notdxbi.dxbi.tv.diagnostics

import org.json.JSONArray
import org.json.JSONObject

/**
 * REV 120: how long the app's own work takes (Home, Search, a title's details, its requests), added up by a fixed name
 * until the page takes it for the problem log ([next]; the names are vera/sync/log-redact.js, VERA_LOG_OPERATIONS).
 * Never an address, an id or anything typed.
 */
object VeraOpTimes {
    private class Sum(var samples: Int = 0, var totalMs: Long = 0, var longestMs: Long = 0, var failures: Int = 0) {
        val why = HashMap<Pair<String, String>, Int>()
    }

    private val sums = LinkedHashMap<String, Sum>()
    private val notes = LinkedHashMap<String, JSONObject>()
    private var handing: Batch? = null

    // (the clock: a test's own)
    internal var clock: () -> Long = { System.nanoTime() / 1_000_000 }

    /** The account the times are for, as the page tells it: null until it does, "" signed out or the log off (none kept) */
    @Volatile
    var owner: String? = null
        private set
    private var since = 0L

    /** Another account, or none: what was added up goes, and what began before it isn't added. The first one claims it */
    @Synchronized
    fun belongsTo(account: String) {
        if (account == owner) return
        if (owner != null || account.isEmpty()) {
            sums.clear()
            notes.clear()
            handing = null
            since = clock()
        }
        owner = account
    }

    // (begun under the account now, with the log on)
    // ([ago]: how long ago it ended, when that's told later)
    private fun counts(ms: Long, ago: Long = 0) = ms in 0..86_400_000L && owner != "" && (since == 0L || clock() - ms - ago >= since)

    @Synchronized
    fun add(operation: String, ms: Long, failed: Boolean = false, site: String? = null, cause: String? = null, ago: Long = 0) {
        if (!counts(ms, ago)) return
        val s = sums.getOrPut(operation) { Sum() }
        s.samples++
        s.totalMs += ms
        s.longestMs = maxOf(s.longestMs, ms)
        if (failed) s.failures++
        if (failed && site != null && cause != null) s.why.merge(site to cause, 1, Int::plus)
    }

    /** An entry of its own for an operation that failed ("failed") or is still waiting after 10 s ("waiting") */
    @Synchronized
    fun note(code: String, operation: String, ms: Long, ago: Long = 0) {
        if (counts(ms, ago) && notes.size < 20) notes["$code|$operation"] = JSONObject().put("code", code).put("operation", operation).put("ms", ms)
    }

    class Batch(val id: String, val owner: String?, val list: JSONArray, val notes: JSONArray)

    /**
     * What was added up since the last one the page took, for its log; null: nothing. The same one until [taken]: a page
     * that hung can take it late, its answer lost, and knows it by its id the next time.
     */
    @Synchronized
    fun next(): Batch? {
        handing?.let { return it }
        if (sums.isEmpty() && notes.isEmpty()) return null
        val out = JSONArray()
        sums.forEach { (name, s) ->
            out.put(JSONObject().put("operation", name).put("samples", s.samples).put("totalMs", s.totalMs)
                .put("longestMs", s.longestMs).put("failures", s.failures).apply {
                    if (s.why.isNotEmpty()) put("why", JSONArray().also { list ->
                        s.why.forEach { (w, n) -> list.put(JSONObject().put("site", w.first).put("cause", w.second).put("count", n)) }
                    })
                })
        }
        return Batch(java.util.UUID.randomUUID().toString(), owner, out, JSONArray(notes.values.toList())).also {
            sums.clear()
            notes.clear()
            handing = it
        }
    }

    @Synchronized
    fun taken(batch: Batch) {
        if (handing === batch) handing = null
    }

    /** A test starts afresh */
    @Synchronized
    internal fun reset() {
        sums.clear()
        notes.clear()
        handing = null
        owner = null
        since = 0L
    }

    // (REV 121: whose request failed, as the problem log names it: VERA_LOG_SITES in vera/sync/log-redact.js)
    private val SITES = linkedMapOf(
        "api.themoviedb.org" to "TMDB", "image.tmdb.org" to "TMDB pictures", "metahub.space" to "metahub", "strem.io" to "Stremio",
        "stremio.com" to "Stremio", "vera-web-cxg.pages.dev" to "Stremio", "openrouter.ai" to "OpenRouter", "thetvdb.com" to "TheTVDB",
        "tvmaze.com" to "TVmaze", "kitsu.app" to "Kitsu", "kitsu.io" to "Kitsu", "anilist.co" to "AniList", "jikan.moe" to "Jikan",
        "imdb.com" to "IMDb", "media-imdb.com" to "IMDb", "media-amazon.com" to "IMDb", "wikidata.org" to "Wikidata",
        "wikipedia.org" to "Wikipedia", "mdblist.com" to "MDBList", "theintrodb.org" to "TheIntroDB", "aniskip.com" to "AniSkip",
        "haglund.dev" to "ARM", "github.com" to "GitHub", "githubusercontent.com" to "GitHub", "youtube.com" to "YouTube",
        "ytimg.com" to "YouTube", "vera-catalog.vera-sync.workers.dev" to "Vera Catalog",
        "vera-catalog-beta.vera-sync.workers.dev" to "Vera Catalog Beta",
        "vera-catalog-static.vera-sync.workers.dev" to "Vera Catalog Static",
        "vera-sync-public.workers.dev" to "Vera Sync",
    )

    fun siteOf(host: String, operation: String): String {
        val name = host.lowercase()
        SITES.forEach { (known, site) -> if (name == known || name.endsWith(".$known")) return site }
        if (name.startsWith("vera-sync-public.") && name.endsWith(".workers.dev")) return "Vera Sync"
        return if (operation in ADDONS) "an addon" else "another site"
    }

    /** Why a request failed, by its exception: one of the problem log's fixed words */
    fun causeOf(e: java.io.IOException): String = when {
        e is java.io.InterruptedIOException -> "timed out"
        e is java.net.UnknownHostException -> "no address"
        e is javax.net.ssl.SSLException -> "not secure"
        e is java.net.ConnectException || e is java.net.NoRouteToHostException -> "no connection"
        e.message == "Response exceeded byte limit" -> "too large"
        else -> "no answer"
    }

    /** An HTTP status as the problem log takes it, or "no answer" */
    fun causeOf(status: Int): String = if (status in 400..599) status.toString() else "no answer"

    /**
     * The catalog answering that it doesn't have a title, its neighbours or its franchise: an answer the app expects
     * (VeraCatalogClient), not a failed request. Any other 404 still counts as one. The page's own: log-client.js.
     */
    fun catalogMiss(host: String, path: List<String>, status: Int): Boolean =
        status == 404 && path.size >= 3 && path[0] == "v1" && path[1] in CATALOG_LOOKUPS && siteOf(host, "").startsWith("Vera Catalog")

    private val CATALOG_LOOKUPS = setOf("title", "neighbors", "franchise")

    private val RESOURCES = mapOf("catalog" to "native catalog request", "meta" to "native metadata request",
        "stream" to "native stream request", "subtitles" to "native subtitle request")

    private val ADDONS = RESOURCES.values.toSet() + "native manifest request"

    /** The kind of a request, by its address: an addon's resource/type/id.json, or resource/type/id/extra.json */
    fun kindOf(host: String, path: List<String>): String {
        val last = path.lastOrNull().orEmpty()
        if (host == "api.themoviedb.org") return "native TMDB request"
        if (last == "manifest.json") return "native manifest request"
        if (!last.endsWith(".json")) return "native web request"
        return listOf(path.size - 3, path.size - 4).firstNotNullOfOrNull { RESOURCES[path.getOrNull(it)] } ?: "native web request"
    }
}
