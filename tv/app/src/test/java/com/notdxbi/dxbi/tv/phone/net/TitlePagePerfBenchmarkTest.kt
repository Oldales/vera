package com.notdxbi.dxbi.tv.phone.net

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger

/**
 * Opt-in latency & parse benchmark (`VERA_PERF_BENCH=1`) for title-page poster & catalog pipelines.
 * Skipped during normal unit test runs so CI stays fast and deterministic.
 * Asserts `workerHits == 0` throughout so default-audience traffic stays 100% on free static shards.
 */
class TitlePagePerfBenchmarkTest {
    @Rule
    @JvmField
    val tmp = TemporaryFolder()

    private class TimedServer(
        private val handler: (path: String) -> Pair<Int, String>,
    ) : AutoCloseable {
        private val socket = ServerSocket(0, 128, InetAddress.getByName("127.0.0.1"))
        val port: Int get() = socket.localPort
        val workerHits = AtomicInteger(0)
        val staticHits = AtomicInteger(0)
        val findHits = AtomicInteger(0)
        val discoverHits = AtomicInteger(0)
        val extIdHits = AtomicInteger(0)
        private val thread = Thread({
            while (!socket.isClosed) {
                val client = try { socket.accept() } catch (_: Throwable) { break }
                Thread({
                    try {
                        client.soTimeout = 10_000
                        val inp = BufferedInputStream(client.getInputStream())
                        fun readLine(): String? {
                            val out = ByteArrayOutputStream()
                            var prev = -1
                            while (true) {
                                val b = inp.read()
                                if (b == -1) return if (out.size() == 0) null else out.toString("UTF-8")
                                if (b == '\n'.code) {
                                    val s = out.toString("UTF-8")
                                    return if (prev == '\r'.code) s.dropLast(1) else s
                                }
                                out.write(b)
                                prev = b
                            }
                        }
                        val reqLine = readLine() ?: return@Thread
                        val path = reqLine.split(" ").getOrNull(1) ?: "/"
                        while (true) {
                            val line = readLine() ?: break
                            if (line.isEmpty()) break
                        }
                        if (path.startsWith("/s/v1/")) staticHits.incrementAndGet()
                        if (path.startsWith("/v1/")) workerHits.incrementAndGet()
                        if (path.startsWith("/tmdb/find/")) findHits.incrementAndGet()
                        if (path.startsWith("/tmdb/discover/")) discoverHits.incrementAndGet()
                        if (path.contains("/external_ids")) extIdHits.incrementAndGet()
                        val (code, body) = handler(path)
                        val bytes = body.toByteArray(Charsets.UTF_8)
                        val out = client.getOutputStream()
                        val hdr = "HTTP/1.1 $code OK\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n"
                        out.write(hdr.toByteArray(Charsets.UTF_8))
                        out.write(bytes)
                        out.flush()
                    } catch (_: Throwable) {
                    } finally {
                        try { client.close() } catch (_: Throwable) {}
                    }
                }, "perf-conn").apply { isDaemon = true; start() }
            }
        }, "perf-accept").apply { isDaemon = true; start() }

        override fun close() {
            try { socket.close() } catch (_: Throwable) {}
            thread.interrupt()
        }
    }

    @Test
    fun benchmarkTitlePagePipelines() = runBlocking {
        assumeTrue("Set VERA_PERF_BENCH=1 to run", System.getenv("VERA_PERF_BENCH") == "1")
        val shardDir = System.getenv("VERA_PERF_SHARD_DIR") ?: ""
        val tShardFile = File(shardDir, "t_208.json")
        val nbShardFile = File(shardDir, "nb_b26.json")
        val realTShard = if (tShardFile.isFile) tShardFile.readText(Charsets.UTF_8) else """{"tt0133093":{"id":"tt0133093","catalogId":"movie:603","media":"movie","tmdbId":603,"imdbId":"tt0133093","title":"The Matrix"}}"""
        val realNbShard = if (nbShardFile.isFile) nbShardFile.readText(Charsets.UTF_8) else """{"movie:603":{"id":"tt0133093","catalogId":"movie:603","neighbors":[]}}"""

        // 1. Real static shard parse CPU benchmark (100 cold shard parses each)
        TimedServer { path ->
            when {
                path == "/s/v1/t/${VeraCatalogClient.shardOf("tt0133093", 12)}.json" -> 200 to realTShard
                path == "/s/v1/nb/${VeraCatalogClient.shardOf("movie:603", 12)}.json" -> 200 to realNbShard
                else -> 404 to "{}"
            }
        }.use { srv ->
            val http = OkHttpClient()
            val cat = VeraCatalogClient(
                diskCache = null,
                baseUrl = "http://127.0.0.1:${srv.port}",
                staticBaseUrl = "http://127.0.0.1:${srv.port}",
                clientOverride = http,
            )
            // Warmup JIT
            repeat(15) {
                cat.clearMemory()
                assertNotNull(cat.fetchTitleIntel("tt0133093"))
                cat.clearMemory()
                assertTrue(cat.fetchNeighbors("movie", 603).items.isNotEmpty() || !nbShardFile.isFile)
            }
            val tStart = System.nanoTime()
            repeat(100) {
                cat.clearMemory()
                assertNotNull(cat.fetchTitleIntel("tt0133093"))
            }
            val tMs = (System.nanoTime() - tStart) / 1_000_000.0
            val nbStart = System.nanoTime()
            repeat(100) {
                cat.clearMemory()
                cat.fetchNeighbors("movie", 603)
            }
            val nbMs = (System.nanoTime() - nbStart) / 1_000_000.0
            assertEquals("static shard benchmark must never hit dynamic Worker", 0, srv.workerHits.get())
            println(String.format(Locale.US, "PERF shard_t_100x=%.1fms (%.2fms/call) shard_nb_100x=%.1fms (%.2fms/call) workerHits=%d", tMs, tMs / 100.0, nbMs, nbMs / 100.0, srv.workerHits.get()))
        }

        // 1b. Realistic 54,000-title /s/v1/ids.json parse & binary-search benchmark (~750 KB JSON, 36k movies + 18k TV)
        val bigIdsJson = buildString(800_000) {
            append("""{"v":1,"m":[603,133093""")
            for (i in 1 until 36_000) {
                val tid = 1000 + i * 3
                val inum = 100_000 + ((i * 7919) % 35_000_000)
                append(',').append(tid).append(',').append(inum)
            }
            append("""],"t":[1396,903747""")
            for (i in 1 until 18_000) {
                val tid = 2000 + i * 3
                val inum = 200_000 + ((i * 6271) % 35_000_000)
                append(',').append(tid).append(',').append(inum)
            }
            append("]}")
        }
        TimedServer { path ->
            if (path == "/s/v1/ids.json") 200 to bigIdsJson else 404 to "{}"
        }.use { srv ->
            val cat = VeraCatalogClient(
                diskCache = null,
                baseUrl = "http://127.0.0.1:${srv.port}",
                staticBaseUrl = "http://127.0.0.1:${srv.port}",
                clientOverride = OkHttpClient(),
            )
            repeat(3) {
                cat.clearMemory()
                assertTrue(cat.ensureStaticIdMap())
            }
            val p0 = System.nanoTime()
            repeat(10) {
                cat.clearMemory()
                assertTrue(cat.ensureStaticIdMap())
            }
            val parseMs = (System.nanoTime() - p0) / 1_000_000.0 / 10.0
            val l0 = System.nanoTime()
            var hits = 0
            repeat(10_000) { idx ->
                val tid = 1000 + ((idx % 35_000) + 1) * 3
                if (cat.lookupStaticImdbId("movie", tid) != null) hits++
            }
            val lookupMs = (System.nanoTime() - l0) / 1_000_000.0
            assertEquals(10_000, hits)
            assertEquals("tt0133093", cat.lookupStaticImdbId("movie", 603))
            assertEquals(603, cat.lookupStaticTmdbId("movie", "tt0133093"))
            assertEquals("tt0903747", cat.lookupStaticImdbId("tv", 1396))
            assertEquals(1396, cat.lookupStaticTmdbId("tv", "tt0903747"))
            assertEquals("54k ids.json benchmark must never hit dynamic Worker", 0, srv.workerHits.get())
            println(String.format(Locale.US, "PERF ids_54k_bytes=%d parse_avg=%.2fms lookup_10k=%.2fms workerHits=%d", bigIdsJson.length, parseMs, lookupMs, srv.workerHits.get()))
        }

        // 2. End-to-end About & MoreLike latency with realistic network RTTs
        val tShardPath = "/s/v1/t/${VeraCatalogClient.shardOf("tt0133093", 12)}.json"
        val nbShardPath = "/s/v1/nb/${VeraCatalogClient.shardOf("movie:603", 12)}.json"
        val frtShardPath = "/s/v1/frt/${VeraCatalogClient.shardOf("tt0133093", 10)}.json"
        val frShardPath = "/s/v1/fr/${VeraCatalogClient.shardOf("tvdb:3", 10)}.json"
        val kwCount = AtomicInteger(16)
        val staticTDelay = AtomicInteger(650)
        val staticNbDelay = AtomicInteger(283)
        val staticFrDelay = AtomicInteger(197)
        val staticIdsDelay = AtomicInteger(180)
        val idsPairs = buildString {
            append("603,133093")
            for (i in 0 until 12) append(",${3000 + i},${9003000 + i}")
        }
        val idsJson = """{"v":1,"m":[$idsPairs],"t":[]}"""

        TimedServer { path ->
            when {
                path == "/s/v1/ids.json" -> { Thread.sleep(staticIdsDelay.get().toLong()); 200 to idsJson }
                path == tShardPath -> { Thread.sleep(staticTDelay.get().toLong()); 200 to realTShard }
                path == nbShardPath -> { Thread.sleep(staticNbDelay.get().toLong()); 200 to realNbShard }
                path == frtShardPath -> { Thread.sleep(175); 200 to """{"tt0133093":"tvdb:3"}""" }
                path == frShardPath -> {
                    Thread.sleep(staticFrDelay.get().toLong())
                    200 to """{"tvdb:3":{"schemaVersion":1,"collectionId":"tvdb:3","name":"The Matrix Collection","items":[{"id":"tt0133093","imdbId":"tt0133093","media":"movie","tmdbId":603,"title":"The Matrix","releaseDate":"1999-03-31","posterPath":"/m1.jpg"},{"id":"tt0234215","imdbId":"tt0234215","media":"movie","tmdbId":604,"title":"The Matrix Reloaded","releaseDate":"2003-05-15","posterPath":"/m2.jpg"}]}}"""
                }
                path.startsWith("/meta/movie/tt0133093.json") -> {
                    Thread.sleep(180)
                    200 to """{"meta":{"id":"tt0133093","type":"movie","name":"The Matrix","released":"1999-03-31","country":"USA","genres":["Action","Sci-Fi"],"cast":["Keanu Reeves"],"writer":["Lana Wachowski"]}}"""
                }
                path.startsWith("/tmdb/find/tt0133093") -> {
                    Thread.sleep(220)
                    200 to """{"movie_results":[{"id":603,"title":"The Matrix"}]}"""
                }
                path.startsWith("/tmdb/movie/603/videos") -> {
                    Thread.sleep(180)
                    200 to """{"results":[{"site":"YouTube","key":"vKQi3bBA1y8","name":"Trailer","type":"Trailer","official":true}]}"""
                }
                path.startsWith("/tmdb/movie/603") && path.contains("images") -> {
                    Thread.sleep(220)
                    200 to """{"id":603,"title":"The Matrix","status":"Released","release_date":"1999-03-31","original_language":"en","origin_country":["US"],"vote_average":8.2,"vote_count":25000,"genres":[{"id":28},{"id":878}],"production_companies":[{"id":79,"name":"Village Roadshow","logo_path":"/vr.png"}],"release_dates":{"results":[{"iso_3166_1":"US","release_dates":[{"type":3,"certification":"R","release_date":"1999-03-31T00:00:00.000Z"}]}]},"credits":{"cast":[{"id":6384,"name":"Keanu Reeves","character":"Neo","profile_path":"/kr.jpg"}],"crew":[{"id":9001,"name":"Lana Wachowski","job":"Director","profile_path":"/lw.jpg"}]},"images":{"posters":[{"file_path":"/p1.jpg","iso_639_1":null,"width":1000,"aspect_ratio":0.667,"vote_average":5.5,"vote_count":10},{"file_path":"/p2.jpg","iso_639_1":null,"width":1200,"aspect_ratio":0.667,"vote_average":5.4,"vote_count":8}],"logos":[{"file_path":"/logo.png","iso_639_1":"en","vote_average":5.6}]}}"""
                }
                path.startsWith("/tmdb/movie/603") -> {
                    Thread.sleep(220)
                    val kws = (0 until kwCount.get()).joinToString(",") { """{"id":${500 + it},"name":"kw$it"}""" }
                    val recs = (0 until 12).joinToString(",") { """{"id":${3000 + it},"title":"Rec $it","release_date":"2004-01-01","poster_path":"/rec$it.jpg","genre_ids":[28,878],"vote_average":7.7,"vote_count":3000}""" }
                    200 to """{"id":603,"title":"The Matrix","original_language":"en","genres":[{"id":28},{"id":878}],"keywords":{"keywords":[$kws]},"credits":{"crew":[{"id":9001,"job":"Director"}]},"production_companies":[{"id":79}],"belongs_to_collection":{"id":2344,"name":"The Matrix Collection"},"recommendations":{"results":[$recs]},"similar":{"results":[]}}"""
                }
                path.startsWith("/tmdb/person/") -> {
                    Thread.sleep(190)
                    200 to """{"crew":[{"id":3100,"job":"Director","title":"Bound","release_date":"1996-10-04","poster_path":"/b.jpg","genre_ids":[28,53],"vote_average":7.3,"vote_count":900}]}"""
                }
                path.startsWith("/tmdb/discover/") -> {
                    Thread.sleep(200)
                    val recs = (0 until 5).joinToString(",") { """{"id":${3000 + it},"title":"Rec $it","release_date":"2004-01-01","poster_path":"/rec$it.jpg","genre_ids":[28,878],"vote_average":7.7,"vote_count":3000}""" }
                    200 to """{"total_results":120,"results":[$recs]}"""
                }
                path.contains("/external_ids") -> {
                    Thread.sleep(180)
                    val id = path.substringAfter("/tmdb/movie/").substringBefore("/").toIntOrNull() ?: 1
                    200 to """{"imdb_id":"tt${9000000 + id}"}"""
                }
                else -> 404 to "{}"
            }
        }.use { srv ->
            val disk = VeraDiskCache(tmp.newFolder("perf-disk"))
            val http = OkHttpClient.Builder()
                .dispatcher(okhttp3.Dispatcher().apply { maxRequests = 64; maxRequestsPerHost = 12 })
                .build()
            val settings = { PluginSettings(tmdbKey = "bench-key") }
            val catalog = VeraCatalogClient(
                diskCache = disk,
                baseUrl = "http://127.0.0.1:${srv.port}",
                staticBaseUrl = "http://127.0.0.1:${srv.port}",
                clientOverride = http,
            )
            val tmdb = VeraTmdbClient(settings = settings, diskCache = disk, baseUrl = "http://127.0.0.1:${srv.port}/tmdb", clientOverride = http)
            val tvdb = VeraTvdbClient(settings = settings, diskCache = disk, clientOverride = http)
            val about = VeraAboutClient(settings = settings, tmdb = tmdb, tvdb = tvdb, diskCache = disk, cinemetaBase = "http://127.0.0.1:${srv.port}", clientOverride = http, catalog = catalog)
            val franchises = VeraFranchiseResolver(catalog = catalog, tvdb = tvdb, clientOverride = http)
            val moreLike = VeraMoreLikeEngine(settings = settings, tmdb = tmdb, franchises = franchises, catalog = catalog)

            // Cold About (with slow static t shard = 650ms while TMDB takes 440ms)
            val a0 = System.nanoTime()
            val ab1 = about.about("movie", "tt0133093", defaultAudience = true)
            val abColdMs = (System.nanoTime() - a0) / 1_000_000
            assertNotNull(ab1)

            // Cold MoreLike 16-kw (simulate fresh RAM, no disk title intel yet; measured live static t avg = 268ms)
            staticTDelay.set(268)
            disk.clear(); catalog.clearMemory(); tmdb.clearMemory(); moreLike.clearMemory()
            srv.findHits.set(0); srv.workerHits.set(0)
            kwCount.set(16)
            val m0 = System.nanoTime()
            val ml16 = moreLike.moreRaw("movie", "tt0133093")
            val ml16ColdMs = (System.nanoTime() - m0) / 1_000_000
            assertTrue(ml16.candidates.isNotEmpty())
            val ml16Finds = srv.findHits.get()

            // Cold MoreLike 2-kw
            disk.clear(); catalog.clearMemory(); tmdb.clearMemory(); moreLike.clearMemory()
            kwCount.set(2)
            val m1 = System.nanoTime()
            val ml2 = moreLike.moreRaw("movie", "tt0133093")
            val ml2ColdMs = (System.nanoTime() - m1) / 1_000_000
            assertTrue(ml2.candidates.isNotEmpty())

            // Revisit after app restart: disk cache has title intel + external_ids, RAM cleared!
            staticTDelay.set(50)
            assertNotNull(catalog.fetchTitleIntel("tt0133093"))
            catalog.clearMemory(); tmdb.clearMemory(); moreLike.clearMemory(); about.clearMemory()
            // Remove veraAbout disk cache so About runs fresh with disk-cached title/tmdbId
            disk.remove("veraAbout:v10:movie:tt0133093:t${VeraPluginSettings.fingerprint("bench-key")}")
            srv.findHits.set(0)
            val a1 = System.nanoTime()
            assertNotNull(about.about("movie", "tt0133093", defaultAudience = true))
            val abRestartMs = (System.nanoTime() - a1) / 1_000_000
            val abRestartFinds = srv.findHits.get()

            catalog.clearMemory(); tmdb.clearMemory(); moreLike.clearMemory()
            srv.findHits.set(0)
            kwCount.set(2)
            val m2 = System.nanoTime()
            assertTrue(moreLike.moreRaw("movie", "tt0133093").candidates.isNotEmpty())
            val mlRestartMs = (System.nanoTime() - m2) / 1_000_000
            val mlRestartFinds = srv.findHits.get()

            // Edge HIT warm title (real live edge-HIT RTTs: nb=63ms, fr=60ms)
            catalog.clearMemory(); tmdb.clearMemory(); moreLike.clearMemory()
            staticNbDelay.set(63); staticFrDelay.set(60)
            val m3 = System.nanoTime()
            assertTrue(moreLike.moreRaw("movie", "tt0133093").candidates.isNotEmpty())
            val mlEdgeHitMs = (System.nanoTime() - m3) / 1_000_000

            // Prefetched / warm RAM shards + cached videos (re-open or press-down prefetch)
            moreLike.clearMemory()
            // Keep catalog shards warm (as VeraTitlePrefetch does on finger-down)
            val m4 = System.nanoTime()
            assertTrue(moreLike.moreRaw("movie", "tt0133093").candidates.isNotEmpty())
            val mlPrefetchedMs = (System.nanoTime() - m4) / 1_000_000

            assertEquals("default-audience title-page pipeline must make 0 dynamic Worker calls", 0, srv.workerHits.get())
            assertEquals("C2 fast path must make 0 TMDB discover fan-out calls", 0, srv.discoverHits.get())
            assertEquals("C2 with ids.json must make 0 TMDB external_ids calls", 0, srv.extIdHits.get())
            println("PERF about_cold=${abColdMs}ms about_restart=${abRestartMs}ms(finds=$abRestartFinds) moreLike16_cold=${ml16ColdMs}ms(finds=$ml16Finds) moreLike2_cold=${ml2ColdMs}ms moreLike2_restart=${mlRestartMs}ms(finds=$mlRestartFinds) moreLike_edgeHit=${mlEdgeHitMs}ms moreLike_prefetched=${mlPrefetchedMs}ms workerHits=${srv.workerHits.get()} discoverHits=${srv.discoverHits.get()} extIdHits=${srv.extIdHits.get()}")
        }
    }
}
