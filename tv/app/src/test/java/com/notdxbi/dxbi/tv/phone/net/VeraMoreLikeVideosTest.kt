package com.notdxbi.dxbi.tv.phone.net

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger

/** Trailers on their own ([VeraMoreLikeEngine.videosRaw]) and how many TMDB id lookups run at once. */
class VeraMoreLikeVideosTest {

    /** Answers from maps, counts requests, and can hold the title's details (the slow part) or slow the id lookups. */
    private class FakeTmdb(
        val foundId: Int? = 603,
        val markedFind: Boolean = false,
        val markedDetail: Boolean = false,
        val recommended: Int = 0,
        val lookupMs: Long = 0,
        val details: CompletableDeferred<Unit>? = null,
        val bundleVideos: Boolean = false,
        val bundleVideosFailed: Boolean = false,
    ) : MoreLikeTmdbPort {
        val videos = ConcurrentHashMap<Int, List<String>>()
        @Volatile var auth: VeraTmdbClient.AuthSnapshot? = VeraTmdbClient.AuthSnapshot("t", "fp1", 1L)
        @Volatile var failVideos = false
        @Volatile var failFind = false
        val asked = ConcurrentHashMap<String, AtomicInteger>()
        val lookups = AtomicInteger()
        val lookupsNow = AtomicInteger()
        val lookupsPeak = AtomicInteger()

        fun count(path: String) = asked[path]?.get() ?: 0
        private fun note(path: String) = asked.computeIfAbsent(path) { AtomicInteger() }.incrementAndGet()
        private fun ok(o: JSONObject) = VeraTmdbClient.TmdbFetchResult(o, 200, null)

        override val imageBase = "https://img.fake/t/p"
        override fun authState() = auth

        override suspend fun findByImdbDetailed(imdbId: String): VeraTmdbClient.TmdbFetchResult {
            note("find")
            if (failFind) return VeraTmdbClient.TmdbFetchResult(null, 503, "down")
            val hits = JSONArray().apply { foundId?.let { put(JSONObject().put("id", it).put("adult", markedFind)) } }
            return ok(JSONObject().put("movie_results", hits).put("tv_results", hits))
        }

        override suspend fun fetchJson(
            auth: VeraTmdbClient.AuthSnapshot,
            path: String,
            params: Map<String, String>,
        ): VeraTmdbClient.TmdbFetchResult {
            note(path)
            if (path.endsWith("/videos")) {
                if (failVideos) return VeraTmdbClient.TmdbFetchResult(null, 503, "down")
                val keys = videos[path.split("/")[1].toInt()] ?: return VeraTmdbClient.TmdbFetchResult(null, 404, "gone")
                val list = JSONArray()
                keys.forEach { list.put(JSONObject().put("site", "YouTube").put("key", it).put("type", "Trailer").put("name", it)) }
                return ok(JSONObject().put("results", list))
            }
            if (Regex("^(movie|tv)/\\d+$").matches(path)) {
                details?.await()
                val recs = JSONArray()
                repeat(recommended) { i ->
                    recs.put(
                        JSONObject().put("id", 1000 + i).put("title", "Film $i").put("release_date", "2010-01-01")
                            .put("poster_path", "/p$i.jpg").put("genre_ids", JSONArray().put(28)).put("vote_average", 8.0)
                            .put("vote_count", 5000),
                    )
                }
                val idNum = path.split("/")[1].toIntOrNull() ?: 603
                val out = JSONObject().put("id", idNum).put("adult", markedDetail).put("title", "Seed").put("release_date", "1999-01-01")
                    .put("genres", JSONArray().put(JSONObject().put("id", 28)))
                    .put("keywords", JSONObject().put("keywords", JSONArray()))
                    .put("credits", JSONObject().put("crew", JSONArray()))
                    .put("recommendations", JSONObject().put("results", recs))
                    .put("similar", JSONObject().put("results", JSONArray()))
                if (bundleVideosFailed) {
                    out.put("videos", JSONObject().put("success", false))
                } else if (bundleVideos) {
                    val keys = videos[idNum].orEmpty()
                    val vList = JSONArray()
                    keys.forEach { vList.put(JSONObject().put("site", "YouTube").put("key", it).put("type", "Trailer").put("name", it)) }
                    out.put("videos", JSONObject().put("results", vList))
                }
                return ok(out)
            }
            return ok(JSONObject().put("total_results", 0).put("results", JSONArray()))
        }

        override suspend fun resolveImdbExternalId(
            auth: VeraTmdbClient.AuthSnapshot,
            media: String,
            tmdbId: Int,
            imdbDeadlineMs: Long,
        ): Pair<String?, Boolean> {
            lookups.incrementAndGet()
            val now = lookupsNow.incrementAndGet()
            lookupsPeak.accumulateAndGet(now, ::maxOf)
            try {
                delay(lookupMs)
            } finally {
                lookupsNow.decrementAndGet()
            }
            return "tt000$tmdbId" to true
        }
    }

    private fun engine(
        tmdb: FakeTmdb,
        catalogId: Int? = null,
        staticId: Int? = null,
        neighborsGate: CompletableDeferred<Unit>? = null,
        clock: () -> Long = System::currentTimeMillis,
    ) = VeraMoreLikeEngine(
        settings = { PluginSettings(tmdbKey = "k") },
        tmdbPort = tmdb,
        franchises = VeraFranchiseResolver(
            catalogPort = null,
            tvdbPort = null,
            anilistPort = object : FranchiseAnilistPort {
                override suspend fun queryRelations(searchTitle: String, timeoutMs: Int) = null to true
            },
            imageBase = "https://img.fake/t/p",
        ),
        catalogPort = object : MoreLikeCatalogPort {
            override fun isStaticEnabled(): Boolean = staticId != null || neighborsGate != null
            override fun cachedTmdbId(id: String, media: String): Int? = catalogId
            override suspend fun resolveCachedOrDiskStaticTmdbId(media: String, imdbId: String): Int? = staticId
            override suspend fun fetchNeighbors(media: String, tmdbId: Int, limit: Int): VeraCatalogClient.NeighborResult {
                neighborsGate?.await()
                return VeraCatalogClient.NeighborResult(emptyList(), failed = false)
            }
        },
        clock = clock,
    )

    private fun List<VeraMoreLikeEngine.MoreVideoRaw>?.keys() = this?.map { it.key }

    @Test
    fun markedParentsCannotReplayTrailersAfterOptOut() = runBlocking {
        val byFind = FakeTmdb(markedFind = true).apply { videos[603] = listOf("trailer_1") }
        val first = engine(byFind)
        assertEquals(listOf("trailer_1"), first.videosRaw("movie", "tt9001", includeAdult = true).keys())
        assertTrue(first.videosRaw("movie", "tt9001").isNullOrEmpty())
        assertTrue(first.moreRaw("movie", "tt9001", kidsSafe = true, includeAdult = true).videos.isEmpty())

        val byDetail = FakeTmdb(markedDetail = true).apply { videos[603] = listOf("trailer_2") }
        val cold = engine(byDetail, catalogId = 603)
        assertTrue(cold.videosRaw("movie", "tt9002").isNullOrEmpty())
        assertEquals(0, byDetail.count("movie/603/videos"))
        val second = engine(byDetail, catalogId = 603)
        assertTrue(second.moreRaw("movie", "tt9002").videos.isEmpty())
        assertTrue(second.videosRaw("movie", "tt9002").isNullOrEmpty())
        assertEquals(listOf("trailer_2"), second.videosRaw("movie", "tt9002", includeAdult = true).keys())
    }

    @Test
    fun videosArriveWhileMoreLikeThisIsStillWorkingAndAreAskedForOnce() = runBlocking {
        val neighborsGate = CompletableDeferred<Unit>()
        val tmdb = FakeTmdb(bundleVideos = true).apply { videos[603] = listOf("trailer_1") }
        val engine = engine(tmdb, neighborsGate = neighborsGate)
        val all = async(Dispatchers.Default) { engine.moreRaw("movie", "tt0133093") }
        val quick = withContext(Dispatchers.Default) { withTimeout(5_000) { engine.videosRaw("movie", "tt0133093") } }
        assertEquals(listOf("trailer_1"), quick.keys())
        assertFalse("More Like This is still held on neighbors", all.isCompleted)
        neighborsGate.complete(Unit)
        val raw = all.await()
        assertTrue(raw.complete)
        assertEquals(listOf("trailer_1"), raw.videos.keys())
        assertEquals("bundled videos need 0 separate /videos calls", 0, tmdb.count("movie/603/videos"))
    }

    @Test
    fun bundledVideosFallBackOnMissingOrFailedBlockAndRespectDefaultAudienceStaticId() = runBlocking {
        // success:false in appended videos block must fall back to /videos, never return empty list
        val failedBundle = FakeTmdb(bundleVideosFailed = true).apply { videos[603] = listOf("trailer_fallback") }
        assertEquals(listOf("trailer_fallback"), engine(failedBundle, catalogId = 603).videosRaw("movie", "tt0133093").keys())
        assertEquals(1, failedBundle.count("movie/603/videos"))

        // defaultAudience = true reads static ID table with 0 /find calls; restricted skips it
        val staticTmdb = FakeTmdb(bundleVideos = true).apply { videos[603] = listOf("trailer_static") }
        assertEquals(
            listOf("trailer_static"),
            engine(staticTmdb, staticId = 603).videosRaw("movie", "tt0133093", defaultAudience = true).keys(),
        )
        assertEquals(0, staticTmdb.count("find"))
        assertEquals(0, staticTmdb.count("movie/603/videos"))

        val restrictedTmdb = FakeTmdb(bundleVideos = true).apply { videos[603] = listOf("trailer_find") }
        assertEquals(
            listOf("trailer_find"),
            engine(restrictedTmdb, staticId = 603).videosRaw("movie", "tt0133093", defaultAudience = false).keys(),
        )
        assertEquals(1, restrictedTmdb.count("find"))

        // Second videosRaw on a known-safe title hits videoCache directly with 0 extra bundle/videos network calls
        val cachedTmdb = FakeTmdb(bundleVideos = true).apply { videos[603] = listOf("trailer_cached") }
        val cachedEngine = engine(cachedTmdb, catalogId = 603)
        assertEquals(listOf("trailer_cached"), cachedEngine.videosRaw("movie", "tt0133093").keys())
        assertEquals(1, cachedTmdb.count("movie/603"))
        assertEquals(listOf("trailer_cached"), cachedEngine.videosRaw("movie", "tt0133093").keys())
        assertEquals("second call must hit videoCache without re-fetching bundle", 1, cachedTmdb.count("movie/603"))
    }

    @Test
    fun knownCatalogIdSkipsFindAndAStaleOneFallsBackToIt() = runBlocking {
        val known = FakeTmdb().apply { videos[603] = listOf("trailer_1") }
        assertEquals(listOf("trailer_1"), engine(known, catalogId = 603).videosRaw("movie", "tt0133093").keys())
        assertEquals(0, known.count("find"))

        val stale = FakeTmdb().apply { videos[603] = listOf("trailer_1") }
        assertEquals(listOf("trailer_1"), engine(stale, catalogId = 999).videosRaw("movie", "tt0133093").keys())
        assertEquals(1, stale.count("find"))

        val series = FakeTmdb(foundId = 1396).apply { videos[1396] = listOf("trailer_2") }
        assertEquals(listOf("trailer_2"), engine(series).videosRaw("series", "tt0903747").keys())
        assertEquals(1, series.count("tv/1396/videos"))
    }

    @Test
    fun noKeyABadIdOrNoAnswerIsNullAndOnlyAnswersAreKept() = runBlocking {
        var now = 1_000L
        val tmdb = FakeTmdb().apply { videos[603] = listOf("trailer_1") }
        val engine = engine(tmdb, clock = { now })
        assertNull(engine.videosRaw("movie", "kitsu:1"))
        assertNull(engine.videosRaw("channel", "tt0133093"))
        tmdb.auth = null
        assertNull(engine.videosRaw("movie", "tt0133093"))
        assertEquals(0, tmdb.count("find"))

        tmdb.auth = VeraTmdbClient.AuthSnapshot("t", "fp1", 1L)
        tmdb.failFind = true
        assertNull(engine.videosRaw("movie", "tt0133093"))
        tmdb.failFind = false
        tmdb.failVideos = true
        assertNull(engine.videosRaw("movie", "tt0133093"))
        tmdb.failVideos = false
        assertEquals("a failure isn't kept", listOf("trailer_1"), engine.videosRaw("movie", "tt0133093").keys())
        assertEquals(2, tmdb.count("movie/603/videos"))

        engine.videosRaw("movie", "tt0133093")
        assertEquals("an answer is", 2, tmdb.count("movie/603/videos"))
        now += 31 * 60_000L
        engine.videosRaw("movie", "tt0133093")
        assertEquals("for half an hour", 3, tmdb.count("movie/603/videos"))
        engine.clearMemory()
        engine.videosRaw("movie", "tt0133093")
        assertEquals("and not past clearMemory", 4, tmdb.count("movie/603/videos"))
        tmdb.auth = VeraTmdbClient.AuthSnapshot("t2", "fp2", 2L)
        engine.videosRaw("movie", "tt0133093")
        assertEquals("or another key", 5, tmdb.count("movie/603/videos"))
    }

    @Test
    fun aTitleTmdbDoesNotHaveHasNoVideos() = runBlocking {
        val tmdb = FakeTmdb(foundId = null)
        assertEquals(emptyList<String>(), engine(tmdb).videosRaw("movie", "tt0133093").keys())
    }

    @Test
    fun eightIdLookupsRunAtOnce() = runBlocking {
        val tmdb = FakeTmdb(recommended = 20, lookupMs = 60).apply { videos[603] = listOf("trailer_1") }
        val raw = engine(tmdb).moreRaw("movie", "tt0133093")
        assertTrue(raw.complete)
        assertEquals(20, raw.candidates.size)
        assertEquals(20, tmdb.lookups.get())
        assertEquals(TMDB_ID_LOOKUPS, tmdb.lookupsPeak.get())
    }
}
