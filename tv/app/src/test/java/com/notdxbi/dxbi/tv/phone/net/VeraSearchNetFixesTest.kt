package com.notdxbi.dxbi.tv.phone.net

import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

/** REV 106's native TMDB and addon lookups as typed Search uses them (fix/search-logic) */
class VeraSearchNetFixesTest {
    @Rule
    @JvmField
    val tmp = TemporaryFolder()

    /** A local HTTP/1.1 server, one thread a connection, that closes each connection after its answer */
    private class Server(private val answer: (path: String) -> Pair<Int, String>) : AutoCloseable {
        val asked = CopyOnWriteArrayList<String>()
        private val socket = ServerSocket(0, 64, InetAddress.getByName("127.0.0.1"))
        init {
            Thread({
                while (!socket.isClosed) {
                    val client = try { socket.accept() } catch (_: Throwable) { break }
                    Thread({
                        try {
                            client.soTimeout = 10_000
                            val reader = client.getInputStream().bufferedReader()
                            val path = reader.readLine()?.split(" ")?.getOrNull(1) ?: return@Thread
                            while (true) {
                                val line = reader.readLine() ?: break
                                if (line.isEmpty()) break
                            }
                            asked.add(path)
                            val (code, body) = try { answer(path) } catch (_: Throwable) { 500 to "{}" }
                            val bytes = body.toByteArray()
                            val out = client.getOutputStream()
                            out.write(("HTTP/1.1 $code X\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n").toByteArray())
                            out.write(bytes)
                            out.flush()
                        } catch (_: Throwable) {
                        } finally {
                            runCatching { client.close() }
                        }
                    }, "vera-search-net-conn").apply { isDaemon = true }.start()
                }
            }, "vera-search-net-srv").apply { isDaemon = true }.start()
        }
        val base get() = "http://127.0.0.1:${socket.localPort}"
        override fun close() { runCatching { socket.close() } }
    }

    private fun tmdbOf(srv: Server, key: String = "k") = VeraTmdbClient(
        settings = { PluginSettings(tmdbKey = key) },
        diskCache = null,
        baseUrl = "${srv.base}/3",
        clientOverride = OkHttpClient(),
    )

    private val genres = """{"genres":[{"id":18,"name":"Drama"}]}"""

    @Test
    fun aWaiterGetsItsOwnAnswerWhenTheFirstCallerIsCancelled() = runBlocking {
        val finds = AtomicInteger(0)
        Server { path ->
            when {
                path.startsWith("/3/find/tt1") -> {
                    val n = finds.incrementAndGet()
                    Thread.sleep(400)
                    200 to """{"movie_results":[{"id":1,"call":$n}],"tv_results":[]}"""
                }
                path.startsWith("/3/genre/") -> {
                    Thread.sleep(400)
                    200 to genres
                }
                else -> 404 to "{}"
            }
        }.use { srv ->
            val tmdb = tmdbOf(srv)
            val first = launch { tmdb.findByImdb("tt1") }
            val firstGenres = launch { tmdb.genres("movie") }
            delay(100)
            val waiter = async { tmdb.findByImdb("tt1") }
            val genreWaiter = async { tmdb.genres("movie") }
            delay(50)
            first.cancel()
            firstGenres.cancel()
            // (not "Cancelled": the first caller's let-go is not the waiter's failure)
            assertEquals(1, waiter.await()?.optJSONArray("movie_results")?.optJSONObject(0)?.optInt("id"))
            assertEquals(mapOf(18 to "Drama"), genreWaiter.await())
            assertEquals(2, finds.get())
        }
    }

    @Test
    fun aFailedGenreListCountsEveryTitleAsFailedAndSendsNoDetails() = runBlocking {
        Server { path ->
            when {
                path.startsWith("/3/genre/movie/list") -> 200 to genres
                path.startsWith("/3/genre/tv/list") -> 503 to "{}"
                path.startsWith("/3/find/") -> 200 to """{"movie_results":[{"id":1,"genre_ids":[18]}],"tv_results":[]}"""
                else -> 404 to "{}"
            }
        }.use { srv ->
            val sent = LinkedHashMap<String, JSONObject?>()
            val summary = tmdbOf(srv).enrichSearch(listOf("movie" to "tt1", "series" to "tt2")) { sent.putAll(it) }
            assertEquals(VeraTmdbClient.EnrichSummary(tmdb = true, failed = 2, total = 2), summary)
            assertTrue(sent.isEmpty())
            assertFalse(srv.asked.any { it.startsWith("/3/find/") })
        }
    }

    @Test
    fun aKeyOkHttpCannotSendIsARefusedKeyNotACrash() = runBlocking {
        Server { 200 to genres }.use { srv ->
            // (a v4 token, sent as a Bearer header, with a character outside ASCII)
            val tmdb = tmdbOf(srv, key = "eyJ.töken.x")
            assertNull(tmdb.findByImdb("tt1"))
            assertEquals(emptyMap<Int, String>(), tmdb.genres("movie"))
            val summary = tmdb.enrichSearch(listOf("movie" to "tt1")) {}
            assertEquals(1, summary.failed)
            assertTrue(srv.asked.isEmpty())
        }
    }

    private fun metaAddon(base: String, name: String, types: List<String>) =
        AddonDescriptor("$base/$name/manifest.json", name, name, types, listOf("tt"), listOf(AddonResource("meta", null, null)), emptyList())

    @Test
    fun addonPostersAskOnlyForImdbIdsUnderStremiosTypes() = runBlocking {
        Server { path ->
            if (path == "/a1/meta/series/tt5.json") 200 to """{"meta":{"poster":"https://cdn.example/p.jpg"}}""" else 404 to "{}"
        }.use { srv ->
            val client = VeraAddonClient(VeraAgeLookup(VeraDiskCache(tmp.newFolder("disk")), { _, _ -> null }), OkHttpClient())
            val addons = listOf(metaAddon(srv.base, "a1", listOf("series")))
            assertNull(client.findPosterFromAddons(addons, "series", "kitsu:12", emptySet()))
            assertTrue(srv.asked.isEmpty())
            // (anything not a film is asked for as a series, as search.js does)
            assertEquals("https://cdn.example/p.jpg", client.findPosterFromAddons(addons, "anime", "tt5", emptySet()))
            assertEquals(listOf("/a1/meta/series/tt5.json"), srv.asked.toList())
        }
    }

    @Test
    fun addonPostersStopAtTheBudget() = runBlocking {
        Server { path ->
            if (path.startsWith("/slow/")) Thread.sleep(7_000)
            200 to """{"meta":{"poster":"https://cdn.example/late.jpg"}}"""
        }.use { srv ->
            val client = VeraAddonClient(VeraAgeLookup(VeraDiskCache(tmp.newFolder("disk2")), { _, _ -> null }), OkHttpClient())
            val addons = listOf(metaAddon(srv.base, "slow", listOf("movie")), metaAddon(srv.base, "next", listOf("movie")))
            val started = System.nanoTime()
            assertNull(client.findPosterFromAddons(addons, "movie", "tt7", emptySet()))
            val ms = (System.nanoTime() - started) / 1_000_000
            assertTrue("took $ms ms", ms < 6_900)
            assertFalse(srv.asked.any { it.startsWith("/next/") })
        }
    }
}
