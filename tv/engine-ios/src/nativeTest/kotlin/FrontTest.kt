package front

import com.notdxbi.dxbi.tv.diagnostics.VeraWire
import com.notdxbi.dxbi.tv.diagnostics.WireAnswer
import com.notdxbi.dxbi.tv.diagnostics.WireAsk
import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.strings
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.IO
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Call
import org.json.JSONArray
import org.json.JSONObject
import org.junit.rules.TemporaryFolder

/** The front door as the iPhone app uses it: only names and JSON text, with made-up sites and a made-up page behind it */
class FrontTest {
    /** Sites by the start of their address. One that isn't here can't be reached */
    private val sites = ConcurrentHashMap<String, suspend (String) -> String?>()
    private val asked = CopyOnWriteArrayList<String>()
    private val wire = object : VeraWire {
        private val scope = CoroutineScope(Dispatchers.IO)
        override fun send(ask: WireAsk, done: (WireAnswer) -> Unit): Call {
            asked.add(ask.url)
            val site = sites.entries.toList().firstOrNull { ask.url.startsWith(it.key) }?.value
            val job = scope.launch {
                val body = site?.invoke(ask.url)
                done(if (body == null) WireAnswer(0, "", failed = "no connection") else WireAnswer(200, body, cacheControl = "no-store"))
            }
            return object : Call { override fun cancel() = job.cancel() }
        }
    }

    private val page = ConcurrentHashMap<String, suspend (JSONArray) -> Any?>()
    private val pageAsked = CopyOnWriteArrayList<String>()
    private val logs = CopyOnWriteArrayList<String>()
    private val host = object : FrontHost {
        private val scope = CoroutineScope(Dispatchers.IO)
        override fun page(method: String, args: String, viewer: String, done: (String?) -> Unit) {
            pageAsked.add("$viewer $method $args")
            scope.launch { done(page[method]?.invoke(JSONArray(args))?.let(::textOf)) }
        }
        override fun resend() {}
        override fun log(text: String) { logs.add(text) }
    }
    private val folder = TemporaryFolder().root

    private fun front(settings: String? = "{}") = Front.start(FrontStart("1.2.3", false, folder.path, 300f, settings), wire, host)

    private fun Front.rules(viewer: String, kidsAge: Int = 0, vararg hidden: String) = tell("page", json("type" to "rules", "data" to json(
        "viewerId" to viewer, "viewerName" to viewer, "kidsAge" to kidsAge, "hidden" to hidden.toList(), "allowed" to emptyList<String>(),
    )).toString())

    private fun Front.addons(viewer: String) = tell("page", json("type" to "addons", "data" to json(
        "viewer" to viewer, "settled" to true, "addons" to listOf(json("transportUrl" to "https://addon.example/manifest.json", "manifest" to json(
            "id" to "example", "name" to "Example", "types" to listOf("movie", "series"), "idPrefixes" to listOf("tt"), "resources" to listOf("catalog", "meta"),
            "catalogs" to listOf(json("id" to "top", "type" to "movie", "name" to "Films", "extra" to listOf(json("name" to "search", "isRequired" to true)))),
        ))),
    )).toString())

    private fun Front.ready() = tell("page", """{"type":"ready"}""")
    private fun Front.watching(viewer: String = "ann", kidsAge: Int = 0) { rules(viewer, kidsAge); addons(viewer); ready() }

    private fun film(id: String, name: String, vararg more: Pair<String, Any?>) = json("id" to id, "type" to "movie", "name" to name, *more)
    private fun metas(vararg titles: JSONObject) = json("metas" to titles.toList()).toString()

    private fun <T> soon(block: suspend () -> T): T = runBlocking { withTimeout(20_000) { block() } }
    private fun until(what: () -> Boolean) = soon { while (!what()) delay(10) }
    private fun test(block: suspend () -> Unit) = soon(block)

    private suspend fun Front.answer(name: String, args: JSONObject = JSONObject()): Any? {
        val got = CompletableDeferred<String?>()
        ask(name, args.toString()) { assertTrue(got.complete(it), "$name answered twice") }
        return got.await()?.let(::parse)
    }

    private suspend fun Front.all(name: String, args: JSONObject): List<Any?> {
        val got = CopyOnWriteArrayList<String>()
        val over = CompletableDeferred<Unit>()
        listen(name, args.toString(), { got.add(it) }) { assertTrue(over.complete(Unit), "$name ended twice") }
        over.await()
        return got.toList().map(::parse)
    }

    // MARK: The door itself

    @Test
    fun whatItCantDoIsNoAnswer() = test {
        val f = front()
        assertNull(f.answer("nothing"))
        assertEquals(emptyList(), f.all("nothing", JSONObject()))
        f.tell("nothing", "{}")
        f.tell("page", "not JSON")
        assertEquals(4, logs.size)
    }

    @Test
    fun aFailureIsNoAnswerAndSaysWhich() = test {
        val f = front()
        f.watching()
        // (no such order: an error inside the engine)
        assertNull(f.answer("sorted", json("streams" to emptyList<Any>(), "by" to "Nonsense")))
        assertEquals(listOf("sorted: NoSuchElementException"), logs.toList())
        assertEquals("tvmovie", f.answer("genreIcon", json("name" to "Nothing like it")))
    }

    @Test
    fun anotherViewerEndsWhatWasAsked() = test {
        val asking = CompletableDeferred<Unit>()
        page["phone.veraMore"] = { asking.complete(Unit); delay(60_000); null }
        val f = front("""{"veraOpenRouterKey":"k"}""")
        f.watching("ann")
        val first = CompletableDeferred<String?>()
        f.ask("more", """{"type":"movie","id":"tt0000001"}""") { first.complete(it) }
        asking.await()
        f.rules("ben")
        assertNull(first.await())
        // (and it goes on for the new one)
        page["phone.veraMore"] = { json("like" to listOf(film("tt0000002", "Two"))) }
        val more = f.answer("more", json("type" to "movie", "id" to "tt0000001")) as JSONObject
        assertEquals(listOf("tt0000002"), more.optJSONArray("like").objects().map { it.optString("id") })
        // (it asks for the ages it knows as well, before or after)
        assertTrue(pageAsked.last { "phone.veraMore" in it }.startsWith("ben "))
    }

    @Test
    fun signingOutEndsItTooAndTheNextWaitsForAViewer() = test {
        val f = front()
        f.watching()
        f.tell("page", """{"type":"rules","data":null}""")
        val got = CompletableDeferred<String?>()
        f.ask("moods", "{}") { got.complete(it) }
        delay(200)
        assertTrue(got.isActive)
        f.rules("ben")
        assertNotNull(got.await())
    }

    @Test
    fun callingItOffIsOneNull() = test {
        val f = front()
        val got = CopyOnWriteArrayList<String?>()
        val job = f.ask("moods", "{}") { got.add(it) }
        job.cancel()
        job.cancel()
        until { got.size == 1 }
        f.rules("ann")
        delay(100)
        assertEquals(listOf<String?>(null), got.toList())
    }

    @Test
    fun anotherAccountStartsEmpty() = test {
        sites["https://addon.example/meta/movie/tt0000001.json"] = { json("meta" to film("tt0000001", "One")).toString() }
        val f = front()
        f.tell("account", """{"key":"one@example.com","share":""}""")
        f.watching()
        f.all("details", json("type" to "movie", "id" to "tt0000001"))
        assertNotNull(f.net.metaKeep?.get("ann", "movie", "tt0000001"))
        // (the app opened again: the same account keeps it)
        front().let { again ->
            again.tell("account", """{"key":"one@example.com","share":""}""")
            assertNotNull(again.net.metaKeep?.get("ann", "movie", "tt0000001"))
            again.tell("account", """{"key":"","share":""}""")
            assertNull(again.net.metaKeep?.get("ann", "movie", "tt0000001"))
        }
        assertTrue(folder.listFiles().orEmpty().none { it.isFile && it.readText().contains("example.com") })
    }

    @Test
    fun aBorrowedKeyGoesWithItsAccount() {
        val f = front(json("veraBorrowedKey" to json("account" to "me", "tmdbKey" to json("v" to "theirs", "from" to "Ann")).toString()).toString())
        assertEquals("", f.settings.tmdbKey)
        f.tell("account", """{"key":"a","share":"me"}""")
        assertEquals("theirs", f.settings.tmdbKey)
        f.tell("settings", json("text" to """{"tmdbKey":"mine"}""").toString())
        assertEquals("mine", f.settings.tmdbKey)
        f.tell("settings", """{"text":null}""")
        assertEquals("", f.settings.tmdbKey)
    }

    // MARK: Typed words

    private fun search(answer: String) {
        sites["https://addon.example/catalog/movie/top/search="] = { answer }
        page["phone.veraSearchMarks"] = { json("marks" to json("tt0000002" to json("watched" to true))) }
        page["phone.veraKnownAges"] = { JSONArray() }
    }

    @Test
    fun wordsFindTitles() = test {
        search(metas(film("tt0000003", "Lighthouse Keepers", "releaseInfo" to "2003"), film("tt0000001", "Lighthouse", "releaseInfo" to "2019"), film("tt0000002", "The Lighthouse Road", "releaseInfo" to "1994")))
        val f = front()
        f.watching()
        val answers = f.all("search", json("words" to " lighthouse ")).map { it as JSONObject }
        val last = answers.last()
        assertEquals("lighthouse", last.optString("words"))
        assertEquals("results", last.optString("state"))
        assertEquals(false, last.optBoolean("waiting"))
        assertEquals("none", last.optString("facts"))
        val titles = last.optJSONArray("titles").objects()
        assertEquals("tt0000001", titles[0].optString("id"))
        assertEquals(setOf("tt0000001", "tt0000002", "tt0000003"), titles.map { it.optString("id") }.toSet())
        assertEquals(listOf("tt0000002"), titles.filter { it.optBoolean("watched") }.map { it.optString("id") })

        // (what's shown of them)
        suspend fun page(vararg choices: Pair<String, Any?>) = f.answer("searchPage", json("found" to last, "choices" to json("type" to "all", "sort" to "best", *choices))) as JSONObject
        fun ids(o: JSONObject) = o.optJSONArray("titles").objects().map { it.optString("id") }
        val plain = page()
        assertEquals("tt0000001", plain.optJSONObject("top")?.optString("id"))
        assertEquals(2, ids(plain).size)
        assertEquals(1, page("hideWatched" to true).optInt("hiddenWatched"))
        assertEquals(listOf("tt0000002"), ids(page("decades" to listOf(1990))))
        assertEquals(listOf("tt0000003", "tt0000002"), ids(page("sort" to "newest")))
        assertEquals(emptyList(), ids(page("type" to "series")))
    }

    @Test
    fun aTitleMarkedNotWatchedComesBackInWhatWasFound() = test {
        search(metas(film("tt0000001", "Lighthouse"), film("tt0000002", "Lighthouse Two"), film("tt0000003", "Lighthouse Three")))
        val f = front()
        f.watching()
        val found = f.all("search", json("words" to "lighthouse")).last() as JSONObject
        suspend fun shown(): Pair<Set<String>, Int> {
            val o = f.answer("searchPage", json("found" to found, "choices" to json("type" to "all", "sort" to "best", "hideWatched" to true))) as JSONObject
            val all = listOfNotNull(o.optJSONObject("top")) + o.optJSONArray("titles").objects()
            assertTrue(all.none { it.optBoolean("watched") })
            return all.map { it.optString("id") }.toSet() to o.optInt("hiddenWatched")
        }
        assertEquals(setOf("tt0000001", "tt0000003") to 1, shown())
        f.tell("watched", """{"type":"movie","id":"tt0000002","on":false}""")
        assertEquals(setOf("tt0000001", "tt0000002", "tt0000003") to 0, shown())
        f.tell("watched", """{"type":"movie","id":"tt0000003","on":true}""")
        assertEquals(setOf("tt0000001", "tt0000002") to 1, shown())
        // (the account's list hasn't got it yet: a search right after has the new mark all the same)
        val after = f.all("search", json("words" to "lighthouse")).last() as JSONObject
        assertEquals(listOf("tt0000003"), after.optJSONArray("titles").objects().filter { it.optBoolean("watched") }.map { it.optString("id") })
        // (nothing of it for the next viewer)
        f.watching("ben")
        val ben = f.all("search", json("words" to "lighthouse")).last() as JSONObject
        assertEquals(listOf("tt0000002"), ben.optJSONArray("titles").objects().filter { it.optBoolean("watched") }.map { it.optString("id") })
    }

    private fun Front.adult(on: Boolean) = tell("page", json("type" to "rules", "data" to json(
        "viewerId" to "ann", "viewerName" to "ann", "kidsAge" to 0, "adultContent" to on, "hidden" to emptyList<String>(), "allowed" to emptyList<String>(),
    )).toString())

    @Test
    fun aTitleMarkedAdultGoesFromWhatWasFoundOnceItsOff() = test {
        search(metas(film("tt0000001", "Lighthouse"), film("tt0000002", "Lighthouse Two", "adult" to true)))
        val f = front()
        f.adult(true)
        f.addons("ann")
        f.ready()
        val found = f.all("search", json("words" to "lighthouse")).last() as JSONObject
        suspend fun shown(): Set<String> {
            val o = f.answer("searchPage", json("found" to found, "choices" to json("type" to "all", "sort" to "best"))) as JSONObject
            return (listOfNotNull(o.optJSONObject("top")) + o.optJSONArray("titles").objects()).map { it.optString("id") }.toSet()
        }
        assertEquals(setOf("tt0000001", "tt0000002"), shown())
        f.adult(false)
        assertEquals(setOf("tt0000001"), shown())
    }

    /** The page says "signed out" at every change of its `ctx`: what a guest has open stays */
    @Test
    fun aGuestKeepsWhatsOpen() = test {
        sites["https://addon.example/meta/movie/tt0000001.json"] = { json("meta" to film("tt0000001", "One")).toString() }
        search(metas(film("tt0000001", "Lighthouse")))
        browse()
        val f = front()
        f.tell("account", """{"key":"","share":""}""")
        f.watching()
        f.all("details", json("type" to "movie", "id" to "tt0000001"))
        val b = Browse(f)
        b.loaded(1)
        val had = b.ids()
        f.tell("account", """{"key":"","share":""}""")
        assertNotNull(f.net.metaKeep?.get("ann", "movie", "tt0000001"))
        assertFalse(b.over.isCompleted)
        b.act("more")
        b.until { it.optJSONArray("titles").objects().size > had.size && !it.optBoolean("loading") }
        assertNotNull(f.answer("searchPage", json("found" to f.all("search", json("words" to "lighthouse")).last(), "choices" to json("type" to "all", "sort" to "best"))))
        // (the file can be thrown away while the app is open: another account is still another one)
        folder.listFiles().orEmpty().filter { it.name == "vera-account" }.forEach { it.delete() }
        f.tell("account", """{"key":"one@example.com","share":""}""")
        assertNull(f.net.metaKeep?.get("ann", "movie", "tt0000001"))
        b.over.await()
    }

    /** With an addon that has an AI list next to its own */
    private fun Front.withAiList(viewer: String) {
        rules(viewer)
        fun list(id: String, name: String) = json("id" to id, "type" to "movie", "name" to name, "extra" to listOf(json("name" to "search", "isRequired" to true)))
        tell("page", json("type" to "addons", "data" to json("viewer" to viewer, "settled" to true, "addons" to listOf(json("transportUrl" to "https://addon.example/manifest.json", "manifest" to json(
            "id" to "example", "name" to "Example", "types" to listOf("movie"), "idPrefixes" to listOf("tt"), "resources" to listOf("catalog", "meta"),
            "catalogs" to listOf(list("top", "Films"), list("gemini.search", "AI Search")),
        ))))).toString())
        ready()
    }

    @Test
    fun anAddonsAiListIsAskedOnlyWhenItsSwitchedOn() = test {
        search(metas(film("tt0000001", "Lighthouse")))
        val slow = CompletableDeferred<Unit>()
        sites["https://addon.example/catalog/movie/gemini.search/search="] = { slow.await(); metas(film("tt0000009", "The Keeper of the Light")) }
        val f = front()
        f.withAiList("ann")
        val off = f.all("search", json("words" to "lighthouse", "aiLists" to false)).map { it as JSONObject }
        assertTrue(asked.none { "gemini.search" in it })
        assertTrue(off.none { it.optBoolean("aiWaiting") })
        assertEquals(false, off.last().optBoolean("waiting"))

        val said = CopyOnWriteArrayList<JSONObject>()
        val over = CompletableDeferred<Unit>()
        f.listen("search", json("words" to "lighthouse", "aiLists" to true).toString(), { said.add(JSONObject(it)) }) { over.complete(Unit) }
        until { said.lastOrNull()?.optBoolean("aiWaiting") == true }
        assertEquals("results", said.last().optString("state"))
        assertEquals(true, said.last().optBoolean("waiting"))
        assertEquals(listOf("tt0000001"), said.last().optJSONArray("titles").objects().map { it.optString("id") })
        slow.complete(Unit)
        over.await()
        assertEquals(false, said.last().optBoolean("aiWaiting"))
        assertEquals(false, said.last().optBoolean("waiting"))
        assertEquals(setOf("tt0000001", "tt0000009"), said.last().optJSONArray("titles").objects().map { it.optString("id") }.toSet())
    }

    @Test
    fun aLateAiAnswerIsNotForTheNextViewer() = test {
        search(metas(film("tt0000001", "Lighthouse")))
        val slow = CompletableDeferred<Unit>()
        sites["https://addon.example/catalog/movie/gemini.search/search="] = { slow.await(); metas(film("tt0000009", "The Keeper of the Light")) }
        val f = front()
        f.withAiList("ann")
        val said = CopyOnWriteArrayList<JSONObject>()
        val over = CompletableDeferred<Unit>()
        f.listen("search", json("words" to "lighthouse", "aiLists" to true).toString(), { said.add(JSONObject(it)) }) { over.complete(Unit) }
        until { said.lastOrNull()?.optBoolean("aiWaiting") == true }
        f.withAiList("ben")
        over.await()
        val before = said.size
        slow.complete(Unit)
        val next = f.all("search", json("words" to "lighthouse", "aiLists" to false)).map { it as JSONObject }
        assertEquals(before, said.size)
        assertTrue((said + next).all { o -> o.optJSONArray("titles").objects().none { it.optString("id") == "tt0000009" } })
        assertTrue(next.isNotEmpty() && next.all { it.optString("viewer") == "ben" })
    }

    @Test
    fun whatWasFoundBeforeFollowsTheRulesOfNow() = test {
        search(metas(film("tt0000001", "Lighthouse"), film("tt0000002", "Lighthouse Two"), film("tt0000003", "Lighthouse Three")))
        page["phone.veraKnownAges"] = { JSONArray("""[["movie:tt0000001",6],["movie:tt0000002",17]]""") }
        val f = front()
        f.watching()
        until { f.net.ageLookup.known("movie", "tt0000002") != com.notdxbi.dxbi.tv.phone.net.AgeState.Unknown }
        val found = f.all("search", json("words" to "lighthouse")).last() as JSONObject
        suspend fun shown() = (f.answer("searchPage", json("found" to found, "choices" to json("type" to "all", "sort" to "best"))) as JSONObject?)
            ?.let { o -> (listOfNotNull(o.optJSONObject("top")) + o.optJSONArray("titles").objects()).map { it.optString("id") }.toSet() }
        assertEquals(setOf("tt0000001", "tt0000002", "tt0000003"), shown())
        // (hidden since: not there, nor while the next letter's answers are still coming)
        f.rules("ann", 0, "movie:tt0000003")
        assertEquals(setOf("tt0000001", "tt0000002"), shown())
        sites["https://addon.example/catalog/movie/top/search="] = { delay(1_000); metas() }
        val typing = f.all("search", json("words" to "lighthouse t")).map { it as JSONObject }
        assertTrue(typing.any { it.optJSONArray("titles").objects().isNotEmpty() })
        assertTrue(typing.all { o -> o.optJSONArray("titles").objects().none { it.optString("id") == "tt0000003" } })
        // (a Kids profile by now: too old, and one nobody knows the age of)
        f.rules("ann", 8)
        assertEquals(setOf("tt0000001"), shown())
        f.rules("ben")
        assertNull(shown())
    }

    private fun Front.kid(age: Int, vararg allowed: String) = tell("page", json("type" to "rules", "data" to json(
        "viewerId" to "kid", "viewerName" to "kid", "kidsAge" to age, "hidden" to emptyList<String>(), "allowed" to allowed.toList(),
    )).toString())

    @Test
    fun whatWasAllowedAndNoLongerIsGoes() = test {
        search(metas(film("tt0000001", "Lighthouse"), film("tt0000003", "Lighthouse Three")))
        val f = front()
        f.kid(8, "movie:tt0000003"); f.addons("kid"); f.ready()
        val found = f.all("search", json("words" to "lighthouse")).last() as JSONObject
        assertEquals(listOf("tt0000003"), found.optJSONArray("titles").objects().map { it.optString("id") })
        // (the same age limit, and nobody knows this one's age)
        f.kid(8)
        val page = f.answer("searchPage", json("found" to found)) as JSONObject
        assertNull(page.optJSONObject("top"))
        assertEquals(0, page.optJSONArray("titles").objects().size)
        assertTrue(f.all("search", json("words" to "lighthouse t")).all { (it as JSONObject).optJSONArray("titles").objects().isEmpty() })
    }

    @Test
    fun aHiddenShowDoesntComeBackInItsSeasonsPlace() = test {
        sites["https://addon.example/catalog/movie/top/search="] = { metas(json("id" to "tt0000007", "type" to "series", "name" to "Lighthouse Seven")) }
        val f = front()
        f.watching()
        f.net.diskCache?.put("seriesMerge:v1:split:tt0000007", json("split" to "tt0000007", "parent" to "tt0000001", "season" to 7, "video" to "tt0000001:7:1"), 60_000)
        suspend fun ids(words: String) = f.all("search", json("words" to words)).map { o -> (o as JSONObject).optJSONArray("titles").objects().map { it.optString("id") } }
        assertEquals(listOf("tt0000001"), ids("lighthouse").last())
        f.rules("ann", 0, "series:tt0000001")
        val after = ids("lighthouse s")
        assertTrue(after.none { "tt0000001" in it })
        // (the season is still theirs to see)
        assertEquals(listOf("tt0000007"), after.last())
    }

    @Test
    fun aShowNoLongerAllowedDoesntComeBackInItsSeasonsPlace() = test {
        sites["https://addon.example/catalog/movie/top/search="] = { delay(600); metas(json("id" to "tt0000007", "type" to "series", "name" to "Lighthouse Seven")) }
        page["phone.veraKnownAges"] = { JSONArray("""[["series:tt0000007",6]]""") }
        val f = front()
        f.kid(8, "series:tt0000001"); f.addons("kid"); f.ready()
        until { f.net.ageLookup.known("series", "tt0000007") != com.notdxbi.dxbi.tv.phone.net.AgeState.Unknown }
        f.net.diskCache?.put("seriesMerge:v1:split:tt0000007", json("split" to "tt0000007", "parent" to "tt0000001", "season" to 7, "video" to "tt0000001:7:1"), 60_000)
        fun ids(o: Any?) = (o as JSONObject).optJSONArray("titles").objects().map { it.optString("id") }
        val found = f.all("search", json("words" to "lighthouse")).last() as JSONObject
        assertEquals(listOf("tt0000001"), ids(found))
        // (nobody knows the longer show's age: it was there because it was allowed)
        f.kid(8)
        assertEquals(emptyList(), ids(f.answer("searchPage", json("found" to found))))
        val next = f.all("search", json("words" to "lighthouse s")).map(::ids)
        assertTrue(next.none { "tt0000001" in it })
        assertEquals(listOf("tt0000007"), next.last())
        // (and while a search is on)
        f.kid(8, "series:tt0000001")
        val on = CopyOnWriteArrayList<List<String>>()
        val over = CompletableDeferred<Unit>()
        f.listen("search", json("words" to "lighthouse se").toString(), { on.add(ids(JSONObject(it))) }) { over.complete(Unit) }
        until { on.any { "tt0000001" in it } }
        f.kid(8)
        over.await()
        assertEquals(listOf("tt0000007"), on.last())
    }

    @Test
    fun aSearchWaitsForTheAgesAChangeAsksFor() = test {
        search(metas(film("tt0000001", "Lighthouse")))
        val f = front("""{"tmdbKey":"k"}""")
        f.kid(8, "movie:tt0000001"); f.addons("kid"); f.ready()
        var asked = false
        // (ages are asked of Wikidata first, and it's slow; the rest is there at once)
        sites["https://query.wikidata.org/"] = { asked = true; delay(2_500); null }
        sites["https://api.themoviedb.org/"] = { "{}" }
        page["phone.veraSearchMarks"] = { json("marks" to JSONObject()) }
        val on = CopyOnWriteArrayList<JSONObject>()
        val over = CompletableDeferred<Unit>()
        f.listen("search", json("words" to "lighthouse").toString(), { on.add(JSONObject(it)) }) { over.complete(Unit) }
        until { on.any { it.optJSONArray("titles").objects().isNotEmpty() } }
        f.kid(8)
        over.await()
        assertTrue(asked)
        assertEquals(0, on.last().optJSONArray("titles").objects().size)
        assertEquals(false, on.last().optBoolean("waiting"))
    }

    @Test
    fun aChangeAtTheVeryEndIsFollowedToo() = test {
        search(metas(film("tt0000001", "Lighthouse")))
        val f = front()
        page["phone.veraSearchMarks"] = { json("marks" to JSONObject()) }
        f.kid(8, "movie:tt0000001"); f.addons("kid"); f.ready()
        val on = CopyOnWriteArrayList<JSONObject>()
        val over = CompletableDeferred<Unit>()
        var changed = false
        f.listen("search", json("words" to "lighthouse").toString(), {
            val o = JSONObject(it)
            on.add(o)
            // (nothing is waited for any more: this is the last answer, but for the change)
            if (!changed && !o.optBoolean("waiting") && o.optString("facts") != "loading" && o.optJSONArray("titles").objects().isNotEmpty()) { changed = true; f.kid(8) }
        }) { over.complete(Unit) }
        over.await()
        assertTrue(changed)
        assertEquals(0, on.last().optJSONArray("titles").objects().size)
    }

    @Test
    fun aSecondChangeDoesntLoseTheAgesOfTheFirst() = test {
        search(metas(film("tt0000001", "Lighthouse")))
        val f = front("""{"tmdbKey":"k"}""")
        f.kid(8, "movie:tt0000001"); f.addons("kid"); f.ready()
        var asked = 0
        sites["https://query.wikidata.org/"] = {
            asked++
            delay(1_500)
            """{"results":{"bindings":[{"imdb":{"type":"literal","value":"tt0000001"},"mpa":{"type":"literal","value":"G"}}]}}"""
        }
        sites["https://api.themoviedb.org/"] = { "{}" }
        page["phone.veraSearchMarks"] = { json("marks" to JSONObject()) }
        val on = CopyOnWriteArrayList<JSONObject>()
        val over = CompletableDeferred<Unit>()
        f.listen("search", json("words" to "lighthouse").toString(), { on.add(JSONObject(it)) }) { over.complete(Unit) }
        fun shown() = on.last().optJSONArray("titles").objects().isNotEmpty()
        until { on.isNotEmpty() && shown() }
        f.kid(8)
        until { asked > 0 && !shown() }
        f.kid(9)
        over.await()
        assertTrue(shown())
        assertEquals(1, asked)
    }

    @Test
    fun moreLikeThisFollowsALimitSetMeanwhile() = test {
        page["phone.veraKnownAges"] = { JSONArray("""[["movie:tt0000002",12],["movie:tt0000003",6]]""") }
        val f = front("""{"veraOpenRouterKey":"k"}""")
        page["phone.veraMore"] = {
            f.kid(8)
            json(
                "like" to listOf(film("tt0000003", "Three")),
                "collection" to json("name" to "Set", "items" to listOf(film("tt0000001", "One", "current" to true), film("tt0000002", "Two"))),
            )
        }
        f.kid(13); f.addons("kid"); f.ready()
        until { f.net.ageLookup.known("movie", "tt0000002") != com.notdxbi.dxbi.tv.phone.net.AgeState.Unknown }
        val more = f.answer("more", json("type" to "movie", "id" to "tt0000001")) as JSONObject
        assertEquals(listOf("tt0000003"), more.optJSONArray("like").objects().map { it.optString("id") })
        assertNull(more.optJSONObject("collection"))
    }

    @Test
    fun nothingFoundAndNobodyAnswering() = test {
        search(metas())
        val f = front()
        f.watching()
        assertEquals("empty", (f.all("search", json("words" to "zzzz")).last() as JSONObject).optString("state"))
        sites.remove("https://addon.example/catalog/movie/top/search=")
        assertEquals("failed", (f.all("search", json("words" to "yyyy")).last() as JSONObject).optString("state"))
        assertEquals(emptyList(), f.all("search", json("words" to "y")))
    }

    @Test
    fun aKidsProfileSeesOnlyWhatIsForIt() = test {
        search(metas(film("tt0000001", "Lighthouse"), film("tt0000002", "Lighthouse Two"), film("tt0000003", "Lighthouse Three")))
        page["phone.veraKnownAges"] = { JSONArray("""[["movie:tt0000001",6],["movie:tt0000002",17]]""") }
        val f = front()
        f.watching("kid", kidsAge = 8)
        until { f.net.ageLookup.known("movie", "tt0000001") != com.notdxbi.dxbi.tv.phone.net.AgeState.Unknown }
        val found = f.all("search", json("words" to "lighthouse")).map { it as JSONObject }
        // (the third's age can't be looked up: left out, and in no answer before either)
        for (o in found) assertTrue(o.optJSONArray("titles").objects().all { it.optString("id") == "tt0000001" })
        assertEquals(1, found.last().optJSONArray("titles").objects().size)
        val kept = f.answer("allowed", json("titles" to listOf(film("tt0000001", "One"), film("tt0000002", "Two")))) as JSONArray
        assertEquals(listOf("tt0000001"), kept.objects().map { it.optString("id") })
    }

    @Test
    fun quickTypingAsksNobodyForTheWordsLeft() = test {
        search(metas(film("tt0000001", "Lighthouse")))
        val f = front()
        f.watching()
        for (n in 2..9) { f.listen("search", json("words" to "lighthouse".take(n)).toString(), {}, {}).cancel() }
        f.all("search", json("words" to "lighthouse"))
        assertEquals(1, asked.count { it.startsWith("https://addon.example/catalog") })
    }

    // MARK: The title page

    @Test
    fun detailsFirstAsLastSeen() = test {
        var name = "One"
        sites["https://addon.example/meta/movie/tt0000001.json"] = { json("meta" to film("tt0000001", name, "cast" to listOf("Ann"))).toString() }
        val f = front()
        f.watching()
        val ask = json("type" to "movie", "id" to "tt0000001")
        fun names(of: List<Any?>) = of.map { (it as JSONObject).optJSONObject("meta")?.optString("name") }
        assertEquals(listOf<String?>("One"), names(f.all("details", ask)))
        f.net.addons.clearMemory()
        assertEquals(listOf<String?>("One"), names(f.all("details", ask)))
        name = "One, renamed"
        f.net.addons.clearMemory()
        val both = f.all("details", ask)
        assertEquals(listOf<String?>("One", "One, renamed"), names(both))
        assertEquals("no", (both.last() as JSONObject).optJSONObject("vera")?.optString("block"))
        // (not from another viewer's visit)
        f.rules("ben"); f.addons("ben")
        assertEquals(listOf<String?>("One, renamed"), names(f.all("details", ask)))
    }

    @Test
    fun moreLikeThisIsInTheCollectionOrTheList() = test {
        page["phone.veraMore"] = {
            json(
                "like" to listOf(film("tt0000002", "Two"), film("tt0000003", "Three")), "videos" to listOf(json("key" to "abcdefghijk", "name" to "Trailer", "type" to "Trailer")),
                "collection" to json("name" to "The Set", "items" to listOf(film("tt0000001", "One", "current" to true, "year" to "2001"), film("tt0000002", "Two", "year" to "2004"))),
            )
        }
        val f = front("""{"veraOpenRouterKey":"k"}""")
        f.watching()
        val more = f.answer("more", json("type" to "movie", "id" to "tt0000001")) as JSONObject
        assertEquals(listOf("tt0000003"), more.optJSONArray("like").objects().map { it.optString("id") })
        assertEquals(listOf("2001", "2004"), more.optJSONObject("collection")?.optJSONArray("items").objects().map { it.optString("line") })
        assertEquals("abcdefghijk", more.optJSONArray("videos").objects().single().optString("key"))
    }

    @Test
    fun streamsInOrder() = test {
        val f = front()
        val streams = listOf(json("index" to 4, "res" to 1080, "size" to 5e9, "seeds" to 9), json("index" to 7, "res" to 2160, "size" to 9e9, "seeds" to 1, "instant" to true), json("index" to 9, "res" to 1080, "size" to 0, "seeds" to 30))
        suspend fun sorted(by: String, vararg more: Pair<String, Any?>) = (f.answer("sorted", json("streams" to streams, "by" to by, *more)) as JSONArray).toString()
        assertEquals("[7,9,4]", sorted("Best"))
        assertEquals("[9,4,7]", sorted("Seeds"))
        assertEquals("[4,7,9]", sorted("Smallest"))
        assertEquals("[9,4]", sorted("Best", "quality" to "1080p"))
        assertEquals("[7]", sorted("Addon", "ready" to true))
    }

    @Test
    fun aSeasonPackAsSeasonsAndEpisodes() = test {
        val f = front()
        fun file(name: String, vararg more: Pair<String, Any?>) = json("id" to "pack:$name", "title" to name, *more)
        val files = listOf(file("Specials/NCOP.mkv"), file("Season 2/Show S02E01.mkv"), file("Season 1/Show S01E10.mkv"), file("Season 1/Show S01E02.mkv"), file("Clip 11.mkv", "episode" to 0), file("A sample.mkv"))
        val packed = (f.answer("pack", json("videos" to files)) as JSONArray).objects()
        assertEquals(
            listOf("Season 1/Show S01E02.mkv", "Season 1/Show S01E10.mkv", "Clip 11.mkv", "A sample.mkv", "Season 2/Show S02E01.mkv", "Specials/NCOP.mkv").map { "pack:$it" },
            packed.map { it.optString("id") },
        )
        assertEquals(listOf(1, 1, 1, 1, 2, 0), packed.map { it.getInt("season") })
        // (none, not 0)
        assertEquals(listOf(false, false, false, true, false, true), packed.map { it.isNull("episode") })
        assertEquals("[]", f.answer("pack", json("videos" to emptyList<Any>())).toString())
    }

    // MARK: Browse

    private inner class Browse(val front: Front, start: JSONObject? = null, id: String = "b", said: () -> Unit = {}) {
        val states = CopyOnWriteArrayList<JSONObject>()
        val over = CompletableDeferred<Unit>()
        val id = id
        init { said() }
        val job = front.listen("browse", json("session" to id, "grid" to start).toString(), { states.add(JSONObject(it)) }) { over.complete(Unit) }
        val now: JSONObject get() = states.last()
        fun act(what: String, vararg more: Pair<String, Any?>) = front.tell("browse", json("session" to id, "do" to what, *more).toString())
        fun ids() = now.optJSONArray("titles").objects().map { it.optString("id") }
        fun until(what: (JSONObject) -> Boolean) = this@FrontTest.until { states.lastOrNull()?.let(what) == true }
        fun loaded(titles: Int) = until { !it.optBoolean("loading") && it.optJSONArray("titles").objects().size == titles }
    }

    private fun browse(pages: Int = 2) {
        page["phone.veraSearchConfig"] = { a ->
            json("keyed" to true, "tmdb" to true, "catalogs" to emptyList<Any>(), "genres" to listOf(json("id" to if (a.optString(0) == "series") "10759" else "28", "name" to if (a.optString(0) == "series") "Action & Adventure" else "Action")),
                "prefs" to json("type" to "movie", "sort" to "popular", "genres" to JSONObject()))
        }
        page["phone.veraSearchPrefs"] = { a -> a.optJSONObject(0) }
        page["phone.veraSearchBrowse"] = { a ->
            val type = a.optJSONObject(0)?.optString("type").orEmpty()
            val at = a.optInt(1)
            json("items" to listOf(json("id" to "$type-$at", "type" to type, "name" to "Title $at")), "more" to (at < pages), "total" to pages)
        }
    }

    @Test
    fun browsingPageByPage() = test {
        browse()
        val f = front()
        f.watching()
        val b = Browse(f)
        b.loaded(1)
        assertTrue(b.now.optBoolean("atHome"))
        assertEquals(listOf("28"), b.now.optJSONArray("genres").objects().map { it.optString("id") })
        // (a choice made: a grid of its own)
        b.act("show", "grid" to JSONObject(b.now.optJSONObject("grid").toString()).put("genres", json("28" to 1)))
        b.until { !it.optBoolean("atHome") && !it.optBoolean("loading") }
        assertEquals("Action", b.now.optJSONObject("heading")?.optString("title"))
        assertEquals(1, b.now.optInt("choices"))
        b.act("more")
        b.loaded(2)
        assertEquals(listOf("movie-1", "movie-2"), b.ids())
        assertEquals(false, b.now.optBoolean("more"))
        assertEquals("2 titles", b.now.optString("count"))
        b.act("more")
        // (the genre goes along by its name)
        b.act("type", "type" to "series")
        b.until { it.optJSONObject("grid")?.optString("type") == "series" && it.optJSONArray("titles").objects().firstOrNull()?.optString("type") == "series" }
        assertEquals(1, b.now.optJSONObject("grid")?.optJSONObject("genres")?.optInt("10759"))
        b.act("home")
        b.until { it.optBoolean("atHome") }
        b.job.cancel()
        b.over.await()
        assertEquals(2, pageAsked.count { it.contains("veraSearchBrowse") && it.contains("\"28\"") && it.contains("movie") })
    }

    @Test
    fun aBrowseComesBackAsItWasLeft() = test {
        browse(pages = 1)
        val f = front()
        f.watching()
        val mood = (f.answer("moods") as JSONArray).objects().first { it.optString("id") == "cozy" }
        val b = Browse(f)
        b.loaded(1)
        b.act("show", "grid" to mood.optJSONObject("grid"))
        b.until { it.optJSONObject("heading")?.optString("title") == "Cozy" && !it.optBoolean("loading") && it.optJSONArray("titles").objects().firstOrNull()?.optString("id") == "all-1" }
        b.job.cancel()
        b.over.await()
        pageAsked.clear()
        val again = Browse(f, id = "c")
        again.loaded(1)
        assertEquals("Cozy", again.states.first().optJSONObject("heading")?.optString("title"))
        assertEquals(listOf("all-1"), again.states.first().optJSONArray("titles").objects().map { it.optString("id") })
        assertEquals(0, pageAsked.count { it.contains("veraSearchBrowse") })
        // (leaving the mood goes back to the type there was before it)
        again.act("home")
        again.until { it.optBoolean("atHome") }
        assertEquals("movie", again.now.optJSONObject("grid")?.optString("type"))
        // (one opened from a title page has nothing to do with it)
        val person = f.answer("personGrid", json("id" to 7, "name" to "Ann")) as JSONObject
        val other = Browse(f, person, "d")
        other.loaded(1)
        assertEquals("Ann", other.now.optJSONObject("heading")?.optString("title"))
        assertTrue(again.now.optBoolean("atHome"))
    }

    @Test
    fun aTitleMarkedNotWatchedComesBackWhereItWasInAGrid() = test {
        browse()
        val slow = CompletableDeferred<Unit>()
        page["phone.veraSearchBrowse"] = { a ->
            val at = a.optInt(1)
            if (at == 3) slow.await()
            fun one(n: Int, watched: Boolean) = film("tt00000$at$n", "Title $at$n", "watched" to watched)
            json("items" to listOf(one(1, at == 1), one(2, false), one(3, at == 2), one(4, false)), "more" to (at < 3), "total" to 12)
        }
        val f = front()
        f.watching()
        val b = Browse(f)
        b.loaded(3)
        b.act("more")
        b.loaded(6)
        assertEquals(listOf("tt0000012", "tt0000013", "tt0000014", "tt0000021", "tt0000022", "tt0000024"), b.ids())
        assertEquals(2, b.now.optInt("hidden"))
        assertTrue(pageAsked.filter { "veraSearchBrowse" in it }.all { "\"hideWatched\":false" in it })
        val asks = pageAsked.count { "veraSearchBrowse" in it }

        fun watched(id: String, on: Boolean) = f.tell("watched", json("type" to "movie", "id" to id, "on" to on).toString())
        watched("tt0000023", false)
        b.loaded(7)
        watched("tt0000011", false)
        b.loaded(8)
        assertEquals(listOf("tt0000011", "tt0000012", "tt0000013", "tt0000014", "tt0000021", "tt0000022", "tt0000023", "tt0000024"), b.ids())
        assertEquals(0, b.now.optInt("hidden"))
        assertTrue(b.now.optJSONArray("titles").objects().none { it.optBoolean("watched") })
        // (saving it failed after all, or it's marked watched again)
        watched("tt0000011", true)
        b.loaded(7)
        assertEquals(1, b.now.optInt("hidden"))
        assertEquals(asks, pageAsked.count { "veraSearchBrowse" in it })

        // (while the next page is on its way, too)
        b.act("more")
        b.until { it.optBoolean("loading") }
        watched("tt0000011", false)
        slow.complete(Unit)
        b.loaded(12)
        assertEquals("tt0000011", b.ids().first())
        assertEquals(0, b.now.optInt("hidden"))
        // (one hidden in between stays away)
        watched("tt0000023", true)
        b.loaded(11)
        f.rules("ann", 0, "movie:tt0000023")
        watched("tt0000023", false)
        watched("tt0000011", true)
        b.loaded(10)
        assertTrue("tt0000023" !in b.ids())
    }

    @Test
    fun aTitleThatWasInAGridComesBackAfterWatchedAndNotWatched() = test {
        browse()
        page["phone.veraSearchBrowse"] = { json("items" to listOf(film("tt0000001", "Title 1"), film("tt0000002", "Title 2"), film("tt0000003", "Title 3")), "more" to false, "total" to 3) }
        val f = front()
        f.watching()
        val b = Browse(f)
        b.loaded(3)
        fun watched(on: Boolean) = f.tell("watched", json("type" to "movie", "id" to "tt0000002", "on" to on).toString())
        watched(true)
        b.job.cancel()
        b.over.await()
        // (opened again without it, then marked not watched after all)
        val again = Browse(f, id = "again")
        again.loaded(2)
        assertEquals(listOf("tt0000001", "tt0000003"), again.ids())
        watched(false)
        again.loaded(3)
        assertEquals(listOf("tt0000001", "tt0000002", "tt0000003"), again.ids())
        assertEquals(0, again.now.optInt("hidden"))
    }

    @Test
    fun aMoodAndAGridWithTheWatchedOnesInItAreAskedForAsTheyAre() = test {
        browse()
        page["phone.veraSearchBrowse"] = { json("items" to listOf(film("tt0000001", "Title 1", "watched" to true), film("tt0000002", "Title 2")), "more" to false, "total" to 2) }
        val f = front()
        f.watching()
        val b = Browse(f, json("type" to "movie", "sort" to "popular", "genres" to JSONObject(), "hideWatched" to false))
        b.loaded(2)
        pageAsked.clear()
        // (a mood's titles are picked by the page, by what they've seen)
        val mood = (f.answer("moods") as JSONArray).objects().first { it.optString("id") == "cozy" }
        val m = Browse(f, mood.optJSONObject("grid"), "m")
        m.loaded(2)
        val asks = pageAsked.filter { "veraSearchBrowse" in it }
        assertTrue(asks.isNotEmpty() && asks.none { "\"hideWatched\":false" in it })
    }

    @Test
    fun whatIsSaidBeforeABrowseIsOnIsKept() = test {
        browse()
        val f = front()
        f.watching()
        val popular = (f.answer("spotlights") as JSONArray).objects().single()
        val b = Browse(f, id = "early", said = { f.tell("browse", json("session" to "early", "do" to "show", "grid" to popular.optJSONObject("grid")).toString()) })
        b.until { it.optJSONObject("heading")?.optString("title") == "Popular now" && !it.optBoolean("atHome") && !it.optBoolean("loading") }
        assertNull(b.now.optJSONObject("grid")?.opt("veraSpot"))
        repeat(30) { f.tell("browse", """{"session":"never$it","do":"more"}""") }
        b.act("more")
        b.loaded(2)
    }

    @Test
    fun aListKnowsWhereItLeadsBackTo() = test {
        browse(pages = 1)
        val f = front()
        f.watching()
        val popular = (f.answer("spotlights") as JSONArray).objects().single { it.optString("id") == "popular" }.optJSONObject("grid")!!
        val b = Browse(f, popular)
        b.loaded(1)
        assertEquals("Popular now", b.now.optJSONObject("heading")?.optString("title"))
        assertEquals("popular", b.now.optJSONObject("opened")?.optString("sort"))
        assertTrue(b.now.isNull("leaveTo"))
        val cozy = (f.answer("moods") as JSONArray).objects().first { it.optString("id") == "cozy" }.optJSONObject("grid")!!
        val m = Browse(f, cozy, "m")
        m.loaded(1)
        assertEquals("Browse", m.now.optString("leaveTo"))
        assertEquals("all", m.now.optJSONObject("opened")?.optString("type"))
        m.act("show", "grid" to JSONObject(m.now.optJSONObject("grid").toString()).put("sort", "newest").put("rating", 7))
        m.until { it.optJSONObject("order")?.optString("sort") == "newest" && !it.optBoolean("loading") }
        assertEquals(1, m.now.optInt("choices"))
        assertEquals("popular", m.now.optJSONObject("opened")?.optString("sort"))
        m.act("reset")
        m.until { it.optInt("choices") == 0 && it.optJSONObject("order")?.optString("sort") == "popular" }
        assertEquals("Cozy", m.now.optJSONObject("heading")?.optString("title"))
        m.act("leaveList")
        m.until { it.isNull("leaveTo") && it.optJSONObject("heading")?.optString("title") == "Browse" }
    }

    @Test
    fun anAddonsListHasItsOwnGenres() = test {
        browse(pages = 1)
        page["phone.veraSearchConfig"] = { _ ->
            json("keyed" to true, "tmdb" to true, "genres" to listOf(json("id" to "28", "name" to "Action")),
                "catalogs" to listOf(json("key" to "https://a.invalid|movie|top", "name" to "Top", "acceptsGenre" to true, "genres" to listOf("Noir", "Western"))),
                "prefs" to json("type" to "movie", "sort" to "popular", "genres" to JSONObject()))
        }
        val f = front()
        f.watching()
        val row = json("type" to "movie", "sort" to "popular", "genres" to JSONObject(), "preset" to "Top", "catalog" to "https://a.invalid|movie|top",
            "base" to json("catalog" to "https://a.invalid|movie|top"))
        val b = Browse(f, row)
        b.loaded(1)
        b.until { it.optJSONArray("genres").objects().isNotEmpty() }
        assertEquals(listOf("Noir", "Western"), b.now.optJSONArray("genres").objects().map { it.optString("name") })
        assertTrue(b.now.optBoolean("oneGenre"))
    }

    @Test
    fun anotherViewersBrowseEnds() = test {
        browse()
        val f = front()
        f.watching()
        val b = Browse(f)
        b.loaded(1)
        val before = b.states.size
        f.rules("ben")
        b.over.await()
        b.act("more")
        delay(200)
        assertEquals(before, b.states.size)
        f.addons("ben")
        assertNotEquals(0, Browse(f, id = "ben").also { it.loaded(1) }.states.size)
    }

    @Test
    fun rowsGenresAndPictures() = test {
        val f = front()
        f.rules("ann")
        val row = f.answer("rowGrid", json("link" to "#/discover/https%3A%2F%2Faddon.example%2Fmanifest.json/movie/top", "name" to "Popular", "addon" to "Example")) as JSONObject
        assertEquals("https://addon.example/manifest.json|movie|top", row.optString("catalog"))
        assertEquals("Popular", row.optString("preset"))
        assertNull(f.answer("rowGrid", json("link" to "elsewhere", "name" to "", "addon" to "")))
        val icon = f.answer("icon", json("name" to "cozy")) as JSONObject
        assertTrue(icon.optJSONArray("line").strings().isNotEmpty())
        assertEquals(10, (f.answer("brands", json("type" to "all")) as JSONArray).length())
        assertNotNull(f.answer("categoryProblem", json("name" to "Comfort", "others" to listOf("comfort"))))
        assertNull(f.answer("categoryProblem", json("name" to "Comfort", "others" to emptyList<String>())))
        assertEquals(emptyList(), logs.toList())
    }

    @Test
    fun anotherAccountWithSameViewerClearsSearchAndBrowse() = test {
        search(metas(film("tt0000001", "Lighthouse"), film("tt0000002", "The Lighthouse Road")))
        browse(pages = 1)
        val f = front()
        f.tell("account", """{"key":"one@example.com","share":""}""")
        f.watching("main")

        // Populate typed search cache/marks and Browse left/genres/SearchGridKept under Account A ("main")
        val foundA = f.all("search", json("words" to "lighthouse")).last() as JSONObject
        assertTrue(foundA.optJSONArray("titles").objects().any { it.optString("id") == "tt0000002" && it.optBoolean("watched") })
        val bA = Browse(f, id = "acctA")
        bA.loaded(1)
        val cozy = (f.answer("moods") as JSONArray).objects().first { it.optString("id") == "cozy" }.optJSONObject("grid")!!
        bA.act("show", "grid" to cozy)
        bA.until { it.optJSONObject("heading")?.optString("title") == "Cozy" && !it.optBoolean("loading") }
        bA.job.cancel()
        bA.over.await()

        // Switch to Account B whose viewer id is also "main", with empty catalog & no watched marks
        sites["https://addon.example/catalog/movie/top/search="] = { metas(film("tt0000002", "The Lighthouse Road")) }
        page["phone.veraSearchMarks"] = { json("marks" to JSONObject()) }
        pageAsked.clear()
        f.tell("account", """{"key":"two@example.com","share":""}""")
        f.watching("main")

        // Browse must not restore Account A's "Cozy" grid or cached SearchGridKept rows
        val bB = Browse(f, id = "acctB")
        bB.loaded(1)
        assertNotEquals("Cozy", bB.now.optJSONObject("heading")?.optString("title"))
        assertTrue(pageAsked.any { it.contains("veraSearchBrowse") })
        bB.job.cancel()
        bB.over.await()

        // Typed search for a prefix must not leak Account A's cached results or watched marks
        val foundB = f.all("search", json("words" to "lighthouse r")).last() as JSONObject
        val titlesB = foundB.optJSONArray("titles").objects()
        assertEquals(listOf("tt0000002"), titlesB.map { it.optString("id") })
        assertTrue(titlesB.none { it.optBoolean("watched") })
    }

    @Test
    fun adultAndKidsAgeChangesClearKeptAndReloadOpenBrowse() = test {
        var adultOn = true
        var ageCap = 12
        browse(pages = 1)
        page["phone.veraSearchBrowse"] = { _ ->
            val id = when {
                ageCap in 1..7 -> "age7-1"
                ageCap > 0 -> "age12-1"
                adultOn -> "adult-1"
                else -> "clean-1"
            }
            json("items" to listOf(film(id, id)), "more" to false, "total" to 1, "hidden" to 0, "pending" to false)
        }

        val f = front()
        // 1. Adult viewer toggles 18+ OFF while Browse is open -> open grid drops 18+ title and reloads
        ageCap = 0
        f.addons("main")
        f.ready()
        f.tell("page", json("type" to "rules", "data" to json(
            "viewerId" to "main", "viewerName" to "main", "kidsAge" to 0, "adultContent" to true,
            "hidden" to emptyList<String>(), "allowed" to emptyList<String>(),
        )).toString())
        val adultBrowse = Browse(f, id = "adult-open")
        adultBrowse.until { it.optJSONArray("titles").objects().map { t -> t.optString("id") } == listOf("adult-1") && !it.optBoolean("loading") }

        adultOn = false
        f.tell("page", json("type" to "rules", "data" to json(
            "viewerId" to "main", "viewerName" to "main", "kidsAge" to 0, "adultContent" to false,
            "hidden" to emptyList<String>(), "allowed" to emptyList<String>(),
        )).toString())
        adultBrowse.until { it.optJSONArray("titles").objects().map { t -> t.optString("id") } == listOf("clean-1") && !it.optBoolean("loading") }
        adultBrowse.job.cancel()
        adultBrowse.over.await()

        // 2. Kids viewer lowers kidsAge 12 -> 7 while Browse is open -> open grid drops 12+ title and reloads,
        // and a closed kept grid also drops its stale 12+ titles when reopened.
        ageCap = 12
        f.addons("kid")
        f.kid(12)
        val kidBrowse = Browse(f, id = "kid-open")
        kidBrowse.until { it.optJSONArray("titles").objects().map { t -> t.optString("id") } == listOf("age12-1") && !it.optBoolean("loading") }

        ageCap = 7
        f.kid(7)
        kidBrowse.until { it.optJSONArray("titles").objects().map { t -> t.optString("id") } == listOf("age7-1") && !it.optBoolean("loading") }
        kidBrowse.job.cancel()
        kidBrowse.over.await()

        // Reopen Browse after lowering age cap to 5 while closed: must not show stale kept age7-1
        ageCap = 5
        page["phone.veraSearchBrowse"] = { _ ->
            json("items" to listOf(film("age5-1", "age5-1")), "more" to false, "total" to 1, "hidden" to 0, "pending" to false)
        }
        f.kid(5)
        val reopened = Browse(f, id = "kid-reopened")
        reopened.until { it.optJSONArray("titles").objects().map { t -> t.optString("id") } == listOf("age5-1") && !it.optBoolean("loading") }
        assertTrue(reopened.states.none { it.optJSONArray("titles").objects().any { t -> t.optString("id") == "age7-1" } })
        reopened.job.cancel()
        reopened.over.await()
    }

    /** The page is asked for the Browse card's posters with these, as Android asks: never with the list still folded up in "base" */
    @Test
    fun eachSpotlightSaysWhatThePageIsAskedWith() = test {
        val f = front("""{"tmdbKey":"k"}""")
        val asked = (f.answer("spotlights") as JSONArray).objects().associate { it.optString("id") to it.optJSONObject("filter")!! }
        assertEquals(setOf("new", "gems", "popular", "rated"), asked.keys)
        assertEquals(60, asked.getValue("new").optInt("recentDays"))
        assertTrue(asked.getValue("new").optBoolean("fresh"))
        assertTrue(asked.getValue("gems").optBoolean("gems"))
        assertEquals("rated", asked.getValue("rated").optString("sort"))
        assertEquals(8, asked.getValue("rated").optInt("rating"))
        assertEquals("popular", asked.getValue("popular").optString("sort"))
        for ((id, filter) in asked) for (key in listOf("base", "veraSpot", "type")) assertTrue(filter.isNull(key), "$id: $key")
    }

    @Test
    fun moodsCarrySupportedTypesAndSearchReportsNoAddonsAndNoneMatch() = test {
        val f = front()
        f.rules("ann")
        val saved = json(
            "custom" to listOf(
                json("id" to "film-only", "name" to "Films Only", "line" to "Studio", "type" to "movie", "supportsMovies" to true, "supportsSeries" to false),
                json("id" to "series-only", "name" to "Series Only", "line" to "Network", "type" to "series", "supportsMovies" to false, "supportsSeries" to true),
            ),
        )
        val moods = (f.answer("moods", json("saved" to saved)) as JSONArray).objects()
        val filmOnly = moods.first { it.optString("id") == "film-only" }
        val seriesOnly = moods.first { it.optString("id") == "series-only" }
        assertEquals(true, filmOnly.optBoolean("supportsMovies"))
        assertEquals(false, filmOnly.optBoolean("supportsSeries"))
        assertEquals(false, seriesOnly.optBoolean("supportsMovies"))
        assertEquals(true, seriesOnly.optBoolean("supportsSeries"))

        // Viewer with no search-capable addons emits noAddons = true
        f.tell("page", json("type" to "addons", "data" to json("viewer" to "ann", "settled" to true, "addons" to emptyList<Any>())).toString())
        f.ready()
        val noAddons = f.all("search", json("words" to "orbit")).last() as JSONObject
        assertEquals("empty", noAddons.optString("state"))
        assertEquals(true, noAddons.optBoolean("noAddons"))
        assertEquals(false, noAddons.optBoolean("noneMatch"))

        // Addon returns unrelated titles -> noneMatch = true
        f.addons("ann")
        search(metas(film("tt0000099", "Unrelated Lantern")))
        val unrelated = f.all("search", json("words" to "zebra")).last() as JSONObject
        assertEquals("results", unrelated.optString("state"))
        assertEquals(false, unrelated.optBoolean("noAddons"))
        assertEquals(true, unrelated.optBoolean("noneMatch"))
    }
}
