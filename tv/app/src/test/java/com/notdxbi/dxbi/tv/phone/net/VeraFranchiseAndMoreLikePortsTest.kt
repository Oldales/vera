package com.notdxbi.dxbi.tv.phone.net

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Socket-free pure-JVM unit tests exercising [VeraFranchiseResolver] and [VeraMoreLikeEngine]
 * through their internal provider ports, plus [VeraNet.create] DAG wiring.
 */
class VeraFranchiseAndMoreLikePortsTest {

    private val testAuth = VeraTmdbClient.AuthSnapshot(token = "fake-token", fp = "fp1", gen = 1L)

    private fun fakeTmdbFranchisePort(
        softGets: Map<String, JSONObject> = emptyMap(),
        searchHits: Map<String, JSONObject> = emptyMap(),
        finds: Map<String, Pair<JSONObject?, Int>> = emptyMap(),
        imdbByTmdb: Map<String, String> = emptyMap(),
    ): FranchiseTmdbPort = object : FranchiseTmdbPort {
        override val imageBase: String = "https://img.fake/t/p"
        override suspend fun softGet(path: String, params: Map<String, String>): JSONObject? = softGets[path]
        override suspend fun searchMedia(media: String, query: String): Pair<JSONObject?, Boolean> =
            searchHits["$media:$query"]?.let { it to true } ?: (null to true)
        override suspend fun findByImdb(imdbId: String): Pair<JSONObject?, Int> =
            finds[imdbId] ?: (null to 404)
        override suspend fun resolveImdbId(media: String, tmdbId: Int, imdbDeadlineMs: Long): Pair<String?, Boolean> =
            imdbByTmdb["$media:$tmdbId"] to true
    }

    @Test
    fun franchiseResolverPrefersCatalogAndPinsDirectTmdbCol() = runBlocking {
        val tvdbCalls = AtomicInteger(0)
        val catalogPort = object : FranchiseCatalogPort {
            override suspend fun fetchFranchise(collectionOrTitleId: String, timeoutMs: Long) =
                VeraCatalogClient.FranchiseResult(
                    collectionId = "tvdb:100",
                    name = "Dune Franchise",
                    items = listOf(
                        VeraCatalogClient.FranchiseItem("tt1160419", "movie", 438631, "Dune", "2021", "2021-10-22", "/d1.jpg", null, tmdbCol = "col:1"),
                        VeraCatalogClient.FranchiseItem("tt15239678", "movie", 693134, "Dune: Part Two", "2024", "2024-03-01", "/d2.jpg", null, tmdbCol = "col:1"),
                    ),
                    failed = false,
                )
        }
        val tvdbPort = object : FranchiseTvdbPort {
            override fun isConfigured(): Boolean = true
            override suspend fun fetchCollection(
                type: String,
                imdbId: String,
                currentName: String,
                currentDate: String?,
                currentPoster: String?,
                todayIso: String,
                timeoutMs: Long,
                officialOnly: Boolean,
            ): Pair<VeraCollectionRules.CollectionRaw?, Boolean> {
                tvdbCalls.incrementAndGet()
                return null to true
            }
        }
        val resolver = VeraFranchiseResolver(
            catalogPort = catalogPort,
            tvdbPort = tvdbPort,
            anilistPort = object : FranchiseAnilistPort {
                override suspend fun queryRelations(searchTitle: String, timeoutMs: Int) = null to true
            },
            imageBase = "https://img.fake/t/p",
        )
        val complete = AtomicBoolean(true)
        val res = resolver.resolveCollection(
            tmdbPort = fakeTmdbFranchisePort(),
            type = "movie",
            tmdbId = 693134,
            imdbId = "tt15239678",
            details = JSONObject().put("title", "Dune: Part Two").put("release_date", "2024-03-01"),
            collectionId = 726871,
            fallbackColName = "Dune Collection",
            isAnime = false,
            today = "2026-12-14",
            colDeadlineMs = System.currentTimeMillis() + 5_000L,
            completeFlag = complete,
        )

        assertTrue(complete.get())
        assertTrue(res.fromCatalog)
        assertEquals(0, tvdbCalls.get())
        assertEquals("Dune Franchise", res.collection?.name)
        assertEquals(listOf("tt1160419", "tt15239678"), res.collection?.items?.map { it.id })
        assertTrue("movie:tt1160419" in res.collection!!.extraPinnedKeys)
        assertEquals(setOf(438631, 693134), res.tmdbIds)
    }

    @Test
    fun franchiseResolverFallsBackToAnilistForAnimeWhenNoTmdbOrTvdbCollection() = runBlocking {
        val anilistJson = JSONObject(
            """
            {
              "data": {
                "Media": {
                  "id": 1,
                  "title": {"english": "Frieren: Beyond Journey's End"},
                  "startDate": {"year": 2023, "month": 9, "day": 29},
                  "format": "TV",
                  "coverImage": {"large": "https://cdn.anilist.co/f1.jpg"},
                  "relations": {
                    "edges": [
                      {
                        "relationType": "SEQUEL",
                        "node": {
                          "id": 2,
                          "title": {"english": "Frieren: Season 2", "romaji": "Sousou no Frieren 2"},
                          "startDate": {"year": 2026, "month": 1, "day": 16},
                          "format": "TV",
                          "coverImage": {"large": "https://cdn.anilist.co/f2.jpg"},
                          "isAdult": false
                        }
                      }
                    ]
                  }
                }
              }
            }
            """.trimIndent(),
        )
        val tmdbPort = fakeTmdbFranchisePort(
            searchHits = mapOf(
                "tv:Frieren: Season 2" to JSONObject(
                    """{"results":[{"id":209868,"name":"Frieren: Season 2","first_air_date":"2026-01-16","poster_path":"/f2.jpg"}]}""",
                ),
            ),
            imdbByTmdb = mapOf("tv:209868" to "tt9900002"),
        )
        val resolver = VeraFranchiseResolver(
            catalogPort = null,
            tvdbPort = null,
            anilistPort = object : FranchiseAnilistPort {
                override suspend fun queryRelations(searchTitle: String, timeoutMs: Int) = anilistJson to true
            },
            imageBase = "https://img.fake/t/p",
        )
        val complete = AtomicBoolean(true)
        val res = resolver.resolveCollection(
            tmdbPort = tmdbPort,
            type = "series",
            tmdbId = 209867,
            imdbId = "tt22248376",
            details = JSONObject().put("name", "Frieren: Beyond Journey's End").put("first_air_date", "2023-09-29").put("poster_path", "/f1.jpg"),
            collectionId = null,
            fallbackColName = null,
            isAnime = true,
            today = "2026-12-14",
            colDeadlineMs = System.currentTimeMillis() + 5_000L,
            completeFlag = complete,
        )

        assertTrue(complete.get())
        assertEquals("Frieren Collection", res.collection?.name)
        assertEquals(listOf("tt22248376", "tt9900002"), res.collection?.items?.map { it.id })
        assertEquals("https://img.fake/t/p/w342/f2.jpg", res.collection?.items?.get(1)?.poster)
    }

    @Test
    fun moreLikeEngineScoresCandidatesExcludesCollectionAndRanksTrailersViaFakePorts() = runBlocking {
        val detailsJson = JSONObject(
            """
            {
              "id": 603,
              "title": "The Matrix",
              "release_date": "1999-03-31",
              "poster_path": "/matrix.jpg",
              "genres": [{"id": 28}, {"id": 878}],
              "belongs_to_collection": {"id": 2344, "name": "The Matrix Collection"},
              "keywords": {"keywords": [{"id": 100}]},
              "credits": {"crew": [{"id": 9340, "job": "Director"}]},
              "recommendations": {
                "results": [
                  {"id": 604, "title": "The Matrix Reloaded", "release_date": "2003-05-15", "poster_path": "/m2.jpg", "genre_ids": [28, 878], "vote_average": 7.1, "vote_count": 10000},
                  {"id": 27205, "title": "Inception", "release_date": "2010-07-16", "poster_path": "/inc.jpg", "genre_ids": [28, 878], "vote_average": 8.4, "vote_count": 35000}
                ]
              },
              "similar": {"results": []}
            }
            """.trimIndent(),
        )
        val collectionJson = JSONObject(
            """
            {
              "id": 2344,
              "name": "The Matrix Collection",
              "parts": [
                {"id": 603, "title": "The Matrix", "release_date": "1999-03-31", "poster_path": "/matrix.jpg"},
                {"id": 604, "title": "The Matrix Reloaded", "release_date": "2003-05-15", "poster_path": "/m2.jpg"}
              ]
            }
            """.trimIndent(),
        )
        val videosJson = JSONObject(
            """
            {
              "results": [
                {"site": "YouTube", "key": "clip_01", "type": "Clip", "official": true, "published_at": "2020-01-01"},
                {"site": "YouTube", "key": "trl_01", "type": "Trailer", "official": true, "published_at": "1999-01-01"},
                {"site": "Vimeo", "key": "vimeo_ignored", "type": "Trailer", "official": true, "published_at": "2021-01-01"}
              ]
            }
            """.trimIndent(),
        )

        val fakeTmdbPort = object : MoreLikeTmdbPort {
            override val imageBase: String = "https://img.fake/t/p"
            override fun authState() = testAuth
            override suspend fun findByImdbDetailed(imdbId: String) = VeraTmdbClient.TmdbFetchResult(
                JSONObject("""{"movie_results":[{"id":603}],"tv_results":[]}"""),
                200,
                null,
            )
            override suspend fun fetchJson(
                auth: VeraTmdbClient.AuthSnapshot,
                path: String,
                params: Map<String, String>,
            ): VeraTmdbClient.TmdbFetchResult = when (path) {
                "movie/603" -> VeraTmdbClient.TmdbFetchResult(detailsJson, 200, null)
                "movie/603/videos" -> VeraTmdbClient.TmdbFetchResult(videosJson, 200, null)
                "collection/2344" -> VeraTmdbClient.TmdbFetchResult(collectionJson, 200, null)
                "person/9340/movie_credits" -> VeraTmdbClient.TmdbFetchResult(JSONObject("""{"crew":[]}"""), 200, null)
                "discover/movie" -> VeraTmdbClient.TmdbFetchResult(JSONObject("""{"total_results":50,"results":[]}"""), 200, null)
                else -> VeraTmdbClient.TmdbFetchResult(null, 404, "TMDB 404")
            }
            override suspend fun resolveImdbExternalId(
                auth: VeraTmdbClient.AuthSnapshot,
                media: String,
                tmdbId: Int,
                imdbDeadlineMs: Long,
            ): Pair<String?, Boolean> = when (tmdbId) {
                604 -> "tt0234215" to true
                27205 -> "tt1375666" to true
                else -> null to true
            }
        }
        val fakeCatalogPort = object : MoreLikeCatalogPort {
            override fun cachedTmdbId(id: String, media: String): Int? = 603
            override suspend fun fetchNeighbors(media: String, tmdbId: Int, limit: Int) = VeraCatalogClient.NeighborResult(
                items = listOf(
                    VeraCatalogClient.CatalogNeighbor(
                        tmdbId = 999,
                        media = "movie",
                        imdbId = "tt0118929",
                        title = "Dark City",
                        releaseDate = "1998-02-27",
                        posterPath = "/dc.jpg",
                        genreIds = listOf(878),
                        voteAverage = 7.6,
                        voteCount = 3000,
                        sim = 850,
                    ),
                ),
                failed = false,
            )
        }
        val resolver = VeraFranchiseResolver(
            catalogPort = null,
            tvdbPort = null,
            anilistPort = object : FranchiseAnilistPort {
                override suspend fun queryRelations(searchTitle: String, timeoutMs: Int) = null to true
            },
            imageBase = "https://img.fake/t/p",
        )
        val engine = VeraMoreLikeEngine(
            settings = { PluginSettings(tmdbKey = "k") },
            tmdbPort = fakeTmdbPort,
            franchises = resolver,
            catalogPort = fakeCatalogPort,
        )

        val raw = engine.moreRaw("movie", "tt0133093")
        assertTrue(raw.tmdb)
        assertTrue(raw.complete)
        assertNotNull(raw.collection)
        assertEquals("The Matrix Collection", raw.collection?.name)
        assertEquals(listOf("tt0133093", "tt0234215"), raw.collection?.items?.map { it.id })
        // Reloaded is in the Collection shelf, so it must be excluded from More Like This candidates
        assertFalse("collection member excluded from candidates", raw.candidates.any { it.id == "tt0234215" })
        assertEquals(setOf("tt1375666", "tt0118929"), raw.candidates.map { it.id }.toSet())
        // Trailer ranked ahead of Clip; Vimeo excluded
        assertEquals(listOf("trl_01", "clip_01"), raw.videos.map { it.key })
    }

    @Test
    fun veraNetCreateBuildsAcyclicDagAndClearsCachesWithoutAndroidContext() {
        val evicted = AtomicInteger(0)
        val net = VeraNet.create(
            settings = { PluginSettings() },
            diskCache = null,
            catalogBaseUrl = "",
            evictHttpCache = { evicted.incrementAndGet() },
        )
        assertNotNull(net.catalog)
        assertNotNull(net.tmdb)
        assertNotNull(net.tvdb)
        assertNotNull(net.franchises)
        assertNotNull(net.moreLike)
        assertNotNull(net.about)
        assertNotNull(net.reviews)
        assertNotNull(net.addons)
        assertNotNull(net.skip)
        assertNotNull(net.avatars)
        assertNotNull(net.ageLookup)

        net.onKeysChanged()
        assertEquals("onKeysChanged does not evict HTTP cache directly", 0, evicted.get())

        net.clearAccountCaches()
        assertEquals("clearAccountCaches evicts HTTP cache once", 1, evicted.get())
    }

    @Test
    fun moreLikeAndFranchiseForwardAudienceAndIsolateAdultCache() = runBlocking {
        val seenFranchise = ArrayList<Triple<Boolean, Int?, Boolean>>()
        val seenNeighbors = ArrayList<Triple<Boolean, Int?, Boolean>>()
        val franchisePort = object : FranchiseCatalogPort {
            override suspend fun fetchFranchise(collectionOrTitleId: String, timeoutMs: Long) =
                VeraCatalogClient.FranchiseResult(null, null, emptyList(), failed = false)
            override suspend fun fetchFranchise(
                collectionOrTitleId: String,
                timeoutMs: Long,
                kidsSafe: Boolean,
                maxAge: Int?,
                includeAdult: Boolean,
            ): VeraCatalogClient.FranchiseResult {
                seenFranchise.add(Triple(kidsSafe, maxAge, includeAdult))
                return VeraCatalogClient.FranchiseResult(null, null, emptyList(), failed = false)
            }
        }
        val resolver = VeraFranchiseResolver(
            catalogPort = franchisePort,
            tvdbPort = null,
            anilistPort = object : FranchiseAnilistPort {
                override suspend fun queryRelations(searchTitle: String, timeoutMs: Int) = null to true
            },
        )
        val details = JSONObject(
            """
            {
              "id": 100,
              "title": "Seed Film",
              "release_date": "2020-01-01",
              "genres": [{"id": 16, "name": "Animation"}],
              "keywords": {"keywords": []},
              "credits": {"crew": []},
              "recommendations": {
                "success": true,
                "results": [
                  {"id": 201, "title": "Safe Film", "poster_path": "/s.jpg", "release_date": "2020-02-01", "genre_ids": [16], "vote_average": 8.0, "vote_count": 500, "adult": false},
                  {"id": 202, "title": "Adult Film", "poster_path": "/a.jpg", "release_date": "2020-03-01", "genre_ids": [16], "vote_average": 8.3, "vote_count": 500, "adult": true}
                ]
              },
              "similar": {"success": true, "results": []}
            }
            """.trimIndent(),
        )
        val tmdbPort = object : MoreLikeTmdbPort {
            override val imageBase: String = "https://img.fake/t/p"
            override fun authState(): VeraTmdbClient.AuthSnapshot = testAuth
            override suspend fun findByImdbDetailed(imdbId: String) =
                VeraTmdbClient.TmdbFetchResult(JSONObject().put("movie_results", JSONArray().put(JSONObject().put("id", 100))), 200, null)
            override suspend fun fetchJson(auth: VeraTmdbClient.AuthSnapshot, path: String, params: Map<String, String>): VeraTmdbClient.TmdbFetchResult =
                when (path) {
                    "movie/100" -> VeraTmdbClient.TmdbFetchResult(details, 200, null)
                    "movie/100/videos" -> VeraTmdbClient.TmdbFetchResult(JSONObject().put("results", JSONArray()), 200, null)
                    else -> VeraTmdbClient.TmdbFetchResult(JSONObject().put("results", JSONArray()), 200, null)
                }
            override suspend fun resolveImdbExternalId(auth: VeraTmdbClient.AuthSnapshot, media: String, tmdbId: Int, imdbDeadlineMs: Long) =
                (if (tmdbId == 201) "tt0000201" else "tt0000202") to true
        }
        val catPort = object : MoreLikeCatalogPort {
            override fun cachedTmdbId(id: String, media: String): Int? = 100
            override suspend fun fetchNeighbors(media: String, tmdbId: Int, limit: Int) =
                VeraCatalogClient.NeighborResult(emptyList(), failed = false)
            override suspend fun fetchNeighbors(
                media: String,
                tmdbId: Int,
                limit: Int,
                kidsSafe: Boolean,
                maxAge: Int?,
                includeAdult: Boolean,
            ): VeraCatalogClient.NeighborResult {
                seenNeighbors.add(Triple(kidsSafe, maxAge, includeAdult))
                return VeraCatalogClient.NeighborResult(emptyList(), failed = false)
            }
        }
        val engine = VeraMoreLikeEngine(
            settings = { PluginSettings() },
            tmdbPort = tmdbPort,
            franchises = resolver,
            catalogPort = catPort,
        )

        val defaultRaw = engine.moreRaw("movie", "tt0000100")
        assertEquals(listOf("tt0000201"), defaultRaw.candidates.map { it.id })
        assertEquals(Triple(false, null, false), seenFranchise.last())
        assertEquals(Triple(false, null, false), seenNeighbors.last())

        val adultRaw = engine.moreRaw("movie", "tt0000100", includeAdult = true)
        assertEquals(setOf("tt0000201", "tt0000202"), adultRaw.candidates.map { it.id }.toSet())
        assertEquals(Triple(false, null, true), seenFranchise.last())
        assertEquals(Triple(false, null, true), seenNeighbors.last())

        val kidsOverride = engine.moreRaw("movie", "tt0000100", kidsSafe = true, maxAge = 12, includeAdult = true)
        assertEquals(listOf("tt0000201"), kidsOverride.candidates.map { it.id })
        assertEquals(Triple(true, 12, false), seenFranchise.last())
        assertEquals(Triple(true, 12, false), seenNeighbors.last())

        val snapAdult = RulesSnapshot.fromJson(JSONObject().put("viewerId", "v1").put("kidsAge", 0).put("adultContent", true))
        val snapKids = RulesSnapshot.fromJson(JSONObject().put("viewerId", "v2").put("kidsAge", 12).put("adultContent", true))
        assertTrue(snapAdult?.adultContent == true)
        assertFalse(snapKids?.adultContent == true)
    }

    /**
     * Asks TVDB and AniList for one anime's collection. Each fake answers only once the other has been asked: asked one after
     * the other they would never finish, and the timeout fails the test.
     */
    private suspend fun askTogether(
        tvdb: () -> Pair<VeraCollectionRules.CollectionRaw?, Boolean>,
        anilist: suspend () -> Pair<JSONObject?, Boolean>,
    ): Pair<VeraFranchiseResolver.CollectionResolveResult, Boolean> {
        val tvdbAsked = CompletableDeferred<Unit>()
        val anilistAsked = CompletableDeferred<Unit>()
        val resolver = VeraFranchiseResolver(
            catalogPort = null,
            tvdbPort = object : FranchiseTvdbPort {
                override fun isConfigured(): Boolean = true
                override suspend fun fetchCollection(
                    type: String,
                    imdbId: String,
                    currentName: String,
                    currentDate: String?,
                    currentPoster: String?,
                    todayIso: String,
                    timeoutMs: Long,
                    officialOnly: Boolean,
                ): Pair<VeraCollectionRules.CollectionRaw?, Boolean> {
                    tvdbAsked.complete(Unit)
                    anilistAsked.await()
                    return tvdb()
                }
            },
            anilistPort = object : FranchiseAnilistPort {
                override suspend fun queryRelations(searchTitle: String, timeoutMs: Int): Pair<JSONObject?, Boolean> {
                    anilistAsked.complete(Unit)
                    tvdbAsked.await()
                    return anilist()
                }
            },
            imageBase = "https://img.fake/t/p",
        )
        val complete = AtomicBoolean(true)
        val res = withTimeout(4_000L) {
            resolver.resolveCollection(
                tmdbPort = fakeTmdbFranchisePort(
                    searchHits = mapOf(
                        "tv:Frieren: Season 2" to JSONObject(
                            """{"results":[{"id":209868,"name":"Frieren: Season 2","first_air_date":"2026-01-16","poster_path":"/f2.jpg"}]}""",
                        ),
                    ),
                    imdbByTmdb = mapOf("tv:209868" to "tt9900002"),
                ),
                type = "series",
                tmdbId = 209867,
                imdbId = "tt22248376",
                details = JSONObject().put("name", "Frieren: Beyond Journey's End").put("first_air_date", "2023-09-29"),
                collectionId = null,
                fallbackColName = null,
                isAnime = true,
                today = "2026-12-14",
                colDeadlineMs = System.currentTimeMillis() + 60_000L,
                completeFlag = complete,
            )
        }
        return res to complete.get()
    }

    private val frierenTvdb = VeraCollectionRules.CollectionRaw(
        name = "Frieren TVDB List",
        items = listOf(
            VeraCollectionRules.CollectionItemRaw("tt22248376", "series", "Frieren: Beyond Journey's End", "2023", "2023-09-29", null, current = true, upcoming = false),
            VeraCollectionRules.CollectionItemRaw("tt9900002", "series", "Frieren: Season 2", "2026", "2026-01-16", null, current = false, upcoming = false),
        ),
    )

    private val frierenAnilist = JSONObject(
        """{"data":{"Media":{"id":1,"title":{"english":"Frieren: Beyond Journey's End"},"startDate":{"year":2023,"month":9,"day":29},"format":"TV","relations":{"edges":[{"relationType":"SEQUEL","node":{"id":2,"title":{"english":"Frieren: Season 2"},"startDate":{"year":2026,"month":1,"day":16},"format":"TV","isAdult":false}}]}}}}""",
    )

    @Test
    fun animeAsksTvdbAndAnilistTogetherAndTvdbWins() = runBlocking {
        val (both, bothComplete) = askTogether({ frierenTvdb to true }, { frierenAnilist to true })
        assertEquals("Frieren TVDB List", both.collection?.name)
        assertTrue(bothComplete)

        val (anilistFails, failsComplete) = askTogether({ frierenTvdb to true }, { null to false })
        assertEquals("Frieren TVDB List", anilistFails.collection?.name)
        assertTrue("an AniList failure says nothing when TVDB has the list", failsComplete)

        val (tvdbPartial, partialComplete) = askTogether({ frierenTvdb to false }, { frierenAnilist to true })
        assertEquals("Frieren TVDB List", tvdbPartial.collection?.name)
        assertFalse("a partial TVDB collection must NOT count as complete", partialComplete)

        val (anilistThrows, throwsComplete) = askTogether({ frierenTvdb to true }, { throw IllegalStateException("AniList down") })
        assertEquals("Frieren TVDB List", anilistThrows.collection?.name)
        assertTrue(throwsComplete)

        // TVDB's list doesn't wait for an AniList that never answers.
        val (anilistHangs, hangsComplete) = askTogether({ frierenTvdb to true }, { awaitCancellation() })
        assertEquals("Frieren TVDB List", anilistHangs.collection?.name)
        assertTrue(hangsComplete)
    }

    @Test
    fun animeFallsBackToTheAnilistAnswerAskedNextToTvdb() = runBlocking {
        val (anilistOnly, onlyComplete) = askTogether({ null to true }, { frierenAnilist to true })
        assertEquals("Frieren Collection", anilistOnly.collection?.name)
        assertEquals(listOf("tt22248376", "tt9900002"), anilistOnly.collection?.items?.map { it.id })
        assertTrue(onlyComplete)

        val (tvdbFails, tvdbFailsComplete) = askTogether({ null to false }, { frierenAnilist to true })
        assertEquals("Frieren Collection", tvdbFails.collection?.name)
        assertFalse("TVDB may have had a better list", tvdbFailsComplete)

        val (neither, neitherComplete) = askTogether({ null to true }, { throw IllegalStateException("AniList down") })
        assertNull(neither.collection)
        assertFalse(neitherComplete)
    }

    @Test
    fun animeShortBudgetSkippingAnilistMarksIncomplete() = runBlocking {
        // S1: anime with no TVDB key and < 500 ms remaining skips AniList (`canAskAni == false`),
        // so it MUST mark completeFlag = false rather than caching the miss for 7 days.
        val aniAsked = AtomicInteger(0)
        val resolver = VeraFranchiseResolver(
            catalogPort = null,
            tvdbPort = null,
            anilistPort = object : FranchiseAnilistPort {
                override suspend fun queryRelations(searchTitle: String, timeoutMs: Int): Pair<JSONObject?, Boolean> {
                    aniAsked.incrementAndGet()
                    return frierenAnilist to true
                }
            },
            imageBase = "https://img.fake/t/p",
        )
        val complete = AtomicBoolean(true)
        val res = resolver.resolveCollection(
            tmdbPort = fakeTmdbFranchisePort(),
            type = "series",
            tmdbId = 209867,
            imdbId = "tt22248376",
            details = JSONObject().put("name", "Frieren: Beyond Journey's End").put("first_air_date", "2023-09-29"),
            collectionId = null,
            fallbackColName = null,
            isAnime = true,
            today = "2026-12-14",
            colDeadlineMs = System.currentTimeMillis() + 350L,
            completeFlag = complete,
        )
        assertNull(res.collection)
        assertEquals("budget < 500 ms skips AniList", 0, aniAsked.get())
        assertFalse("skipping AniList due to short budget must mark incomplete", complete.get())

        // With skipLiveAnilist = true (Step 5 checked miss), short budget stays complete.
        val completeChecked = AtomicBoolean(true)
        val resChecked = resolver.resolveCollection(
            tmdbPort = fakeTmdbFranchisePort(),
            type = "series",
            tmdbId = 209867,
            imdbId = "tt22248376",
            details = JSONObject().put("name", "Frieren: Beyond Journey's End").put("first_air_date", "2023-09-29"),
            collectionId = null,
            fallbackColName = null,
            isAnime = true,
            today = "2026-12-14",
            colDeadlineMs = System.currentTimeMillis() + 350L,
            completeFlag = completeChecked,
            skipLiveAnilist = true,
        )
        assertNull(resChecked.collection)
        assertTrue("explicit Step 5 skipLiveAnilist stays complete", completeChecked.get())
    }
}
