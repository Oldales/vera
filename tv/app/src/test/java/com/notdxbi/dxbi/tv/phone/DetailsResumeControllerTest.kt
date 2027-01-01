package com.notdxbi.dxbi.tv.phone

import com.notdxbi.dxbi.tv.phone.net.AgeState
import com.notdxbi.dxbi.tv.phone.net.RulesSnapshot
import com.notdxbi.dxbi.tv.phone.net.VeraAddonClient
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DetailsResumeControllerTest {

    private fun kidsRules(
        viewerId: String = "kid-1",
        kidsAge: Int = 10,
        hidden: Set<String> = emptySet(),
        allowed: Set<String> = emptySet(),
    ) = RulesSnapshot(
        viewerId = viewerId,
        viewerName = "Kid",
        stremioId = "s-kid",
        kidsAge = kidsAge,
        unlocked = false,
        canAllow = true,
        hidden = hidden,
        allowed = allowed,
    )

    private fun adultRules(viewerId: String = "adult-1") = RulesSnapshot(
        viewerId = viewerId,
        viewerName = "Alex",
        stremioId = "s-adult",
        kidsAge = 0,
        unlocked = false,
        canAllow = false,
        hidden = emptySet(),
        allowed = emptySet(),
    )

    @Test
    fun stricterBlockFollowsFailClosedPrecedenceMatrix() {
        val levels = listOf(null, "no", "pending", "yes", "hidden")
        val rank = mapOf<String?, Int>(null to 0, "no" to 0, "pending" to 1, "yes" to 2, "hidden" to 3)
        val byRank = mapOf(0 to "no", 1 to "pending", 2 to "yes", 3 to "hidden")
        for (a in levels) {
            for (b in levels) {
                val expected = byRank.getValue(maxOf(rank.getValue(a), rank.getValue(b)))
                assertEquals("stricterBlock($a, $b)", expected, stricterBlock(a, b))
            }
        }
    }

    @Test
    fun extractMetaGenresReadsGenresArrayOrCategoryLinks() {
        assertNull(extractMetaGenres(null))
        assertNull(extractMetaGenres(JSONObject()))

        val fromGenres = JSONObject().put("genres", JSONArray(listOf("Family", "Animation")))
        assertEquals(listOf("Family", "Animation"), extractMetaGenres(fromGenres))

        val fromLinks = JSONObject().put(
            "links",
            JSONArray()
                .put(JSONObject().put("category", "Cast").put("name", "Actor"))
                .put(JSONObject().put("category", "Genres").put("name", "Adventure"))
                .put(JSONObject().put("category", "Genres").put("name", "Comedy")),
        )
        assertEquals(listOf("Adventure", "Comedy"), extractMetaGenres(fromLinks))

        val nonGenreLinks = JSONObject().put(
            "links",
            JSONArray().put(JSONObject().put("category", "Directors").put("name", "Director")),
        )
        assertNull(extractMetaGenres(nonGenreLinks))
    }

    @Test
    fun markedDetailsDisappearOnOptOutIncludingAnAlreadyLoadedPage() {
        val meta = JSONObject().put("id", "x1").put("type", "movie").put("name", "Fixture").put("adult", true)
        val native = NativeMetaState("movie", "x1", VeraAddonClient.NativeMetaResult(Load.Ready, meta, "fixture"))
        val core = JSONObject().put("state", "Ready").put("meta", meta).put("selected",
            JSONObject().put("metaPath", JSONObject().put("type", "movie").put("id", "x1")))
        fun read(r: RulesSnapshot?, fromCore: Boolean) = mergeDetails(
            coreJson = if (fromCore) core else null, nativeMeta = if (fromCore) null else native,
            rules = r, target = OpenTarget("movie", "x1", null), activeViewerId = "adult-1",
            continueList = emptyList(), libraryIds = null, knownAge = { _, _ -> AgeState.Unknown }, knownGenres = { _, _ -> null },
        )
        val on = adultRules().copy(adultContent = true)
        for (fromCore in listOf(true, false)) {
            assertEquals("x1", read(on, fromCore)?.title?.id)
            for (r in listOf(null, adultRules(), on.copy(kidsAge = 12), on.copy(viewerId = "other"))) {
                val hidden = requireNotNull(read(r, fromCore))
                assertEquals(Load.Err, hidden.state)
                assertNull(hidden.title)
                assertTrue(hidden.streams.isEmpty())
            }
        }
    }

    @Test
    fun mergeDetailsNativeFastPathUsesLibraryCacheContinueAndFailClosedBlock() {
        val nativeMetaJson = JSONObject()
            .put("id", "tt100")
            .put("type", "series")
            .put("name", "Fast Show")
            .put("genres", JSONArray(listOf("Family")))
        val nativeState = NativeMetaState(
            type = "series",
            id = "tt100",
            result = VeraAddonClient.NativeMetaResult(
                state = Load.Ready,
                metaJson = nativeMetaJson,
                sourceAddonId = "cinemeta",
            ),
        )
        val cont = Continue(
            title = Title(id = "tt100", type = "series", name = "Fast Show"),
            progress = 0.4f,
            videoId = "tt100:1:2",
            newEpisodes = 0,
        )

        // Core still null, rules match adult, library cache knows title is in library
        val fast = mergeDetails(
            coreJson = null,
            nativeMeta = nativeState,
            rules = adultRules("adult-1"),
            target = OpenTarget("series", "tt100", "tt100:1:2"),
            activeViewerId = "adult-1",
            continueList = listOf(cont),
            libraryIds = "adult-1" to setOf("series" to "tt100"),
            knownAge = { _, _ -> AgeState.Unknown },
            knownGenres = { _, _ -> null },
        )
        assertNotNull(fast)
        assertFalse(fast!!.coreReady)
        assertTrue(fast.inLibraryKnown)
        assertEquals(true, fast.title?.inLibrary)
        assertEquals("tt100:1:2", fast.videoId)
        assertEquals("tt100:1:2", fast.resumeVideoId)
        assertEquals("no", fast.vera?.block)

        // Missing rules on kids/unknown viewer fails closed to "pending"
        val pendingFast = mergeDetails(
            coreJson = null,
            nativeMeta = nativeState,
            rules = null,
            target = OpenTarget("series", "tt100", null),
            activeViewerId = "kid-1",
            continueList = emptyList(),
            libraryIds = null,
            knownAge = { _, _ -> AgeState.Unknown },
            knownGenres = { _, _ -> null },
        )
        assertNotNull(pendingFast)
        assertFalse(pendingFast!!.inLibraryKnown)
        assertEquals("pending", pendingFast.vera?.block)
    }

    @Test
    fun mergeDetailsPageOnlyPreservesStreamsAndProgressAndFailsClosedWithoutRules() {
        val coreJson = JSONObject()
            .put("state", "Ready")
            .put(
                "selected",
                JSONObject()
                    .put("metaPath", JSONObject().put("type", "movie").put("id", "tt200"))
                    .put("streamPath", JSONObject().put("type", "movie").put("id", "tt200")),
            )
            .put("meta", JSONObject().put("id", "tt200").put("type", "movie").put("name", "Core Film"))
            .put("resume", JSONObject().put("videoId", "tt200").put("timeOffset", 120_000L).put("duration", 600_000L))
            .put(
                "streams",
                JSONArray().put(
                    JSONObject()
                        .put("addon", "Torrentio")
                        .put("state", "Ready")
                        .put("items", JSONArray().put(JSONObject().put("name", "1080p").put("url", "https://example.com/a.mp4"))),
                ),
            )
            .put("vera", JSONObject().put("block", "no").put("viewer", "Alex"))

        val withRules = mergeDetails(
            coreJson = coreJson,
            nativeMeta = null,
            rules = adultRules("adult-1"),
            target = OpenTarget("movie", "tt200", "tt200"),
            activeViewerId = "adult-1",
            continueList = emptyList(),
            libraryIds = null,
            knownAge = { _, _ -> AgeState.Unknown },
            knownGenres = { _, _ -> null },
        )
        assertNotNull(withRules)
        assertTrue(withRules!!.coreReady)
        assertEquals(120_000L, withRules.resumeMs)
        assertEquals(600_000L, withRules.durationMs)
        assertEquals(1, withRules.streams.size)
        assertEquals("no", withRules.vera?.block)

        // Mismatched rules viewer fails closed to "pending"
        val mismatched = mergeDetails(
            coreJson = coreJson,
            nativeMeta = null,
            rules = adultRules("other-viewer"),
            target = OpenTarget("movie", "tt200", "tt200"),
            activeViewerId = "adult-1",
            continueList = emptyList(),
            libraryIds = null,
            knownAge = { _, _ -> AgeState.Unknown },
            knownGenres = { _, _ -> null },
        )
        assertEquals("pending", mismatched?.vera?.block)
    }

    @Test
    fun mergeDetailsRepairsMetahubThumbnailsAndTakesStricterKidsBlock() {
        val coreJson = JSONObject()
            .put("state", "Ready")
            .put("selected", JSONObject().put("metaPath", JSONObject().put("type", "series").put("id", "tt300")))
            .put(
                "meta",
                JSONObject()
                    .put("id", "tt300")
                    .put("type", "series")
                    .put("name", "Merged Series")
                    .put(
                        "videos",
                        JSONArray()
                            .put(JSONObject().put("id", "tt300:1:1").put("season", 1).put("episode", 1).put("title", "E1").put("thumbnail", "https://episodes.metahub.space/tt300/1/1/w780.jpg"))
                            .put(JSONObject().put("id", "core-alt-id").put("season", 1).put("episode", 2).put("title", "E2").put("thumbnail", JSONObject.NULL))
                            .put(JSONObject().put("id", "tt300:1:3").put("season", 1).put("episode", 3).put("title", "E3").put("thumbnail", "https://good.cdn/e3.jpg")),
                    ),
            )
            .put("vera", JSONObject().put("block", "yes").put("viewer", "Kid"))

        val nativeMetaJson = JSONObject()
            .put("id", "tt300")
            .put("type", "series")
            .put("name", "Merged Series")
            .put(
                "videos",
                JSONArray()
                    .put(JSONObject().put("id", "tt300:1:1").put("season", 1).put("episode", 1).put("thumbnail", "https://tmdb.org/e1.jpg"))
                    .put(JSONObject().put("id", "native-other-id").put("season", 1).put("episode", 2).put("thumbnail", "https://tmdb.org/e2.jpg"))
                    .put(JSONObject().put("id", "tt300:1:3").put("season", 1).put("episode", 3).put("thumbnail", "https://episodes.metahub.space/bad.jpg")),
            )

        val merged = mergeDetails(
            coreJson = coreJson,
            nativeMeta = NativeMetaState("series", "tt300", VeraAddonClient.NativeMetaResult(Load.Ready, nativeMetaJson, "tmdb")),
            rules = kidsRules(viewerId = "kid-1", kidsAge = 10, hidden = setOf("series:tt300")),
            target = OpenTarget("series", "tt300", null),
            activeViewerId = "kid-1",
            continueList = emptyList(),
            libraryIds = null,
            knownAge = { _, _ -> AgeState.Rated(7) },
            knownGenres = { _, _ -> null },
        )
        assertNotNull(merged)
        assertEquals("https://tmdb.org/e1.jpg", merged!!.videos[0].thumbnail)
        assertEquals("https://tmdb.org/e2.jpg", merged.videos[1].thumbnail)
        assertEquals("https://good.cdn/e3.jpg", merged.videos[2].thumbnail)
        assertEquals("hidden beats yes", "hidden", merged.vera?.block)

        // Stale core JSON for another title is ignored when target differs
        val staleIgnored = mergeDetails(
            coreJson = coreJson,
            nativeMeta = null,
            rules = adultRules("adult-1"),
            target = OpenTarget("movie", "tt999", null),
            activeViewerId = "adult-1",
            continueList = emptyList(),
            libraryIds = null,
            knownAge = { _, _ -> AgeState.Unknown },
            knownGenres = { _, _ -> null },
        )
        assertNull(staleIgnored)
    }

    @Test
    fun ageRetryPolicyBacksOffCapsAndResetsAfterWindow() {
        var fakeNow = 1_000_000L
        val policy = AgeRetryPolicy(nowMs = { fakeNow })

        // Pause schedule: 0 (immediate first try), 2s, 4s, 8s, 16s; cap at 30s for higher values
        assertEquals(2_000L, AgeRetryPolicy.pauseMs(1))
        assertEquals(4_000L, AgeRetryPolicy.pauseMs(2))
        assertEquals(8_000L, AgeRetryPolicy.pauseMs(3))
        assertEquals(16_000L, AgeRetryPolicy.pauseMs(4))
        assertEquals(30_000L, AgeRetryPolicy.pauseMs(5))
        assertEquals(30_000L, AgeRetryPolicy.pauseMs(99))

        val expectedPauses = listOf(0L, 2_000L, 4_000L, 8_000L, 16_000L)
        for ((idx, expectedPause) in expectedPauses.withIndex()) {
            val attempt = policy.nextAttempt("movie:tt1")
            assertNotNull("attempt $idx should be allowed", attempt)
            assertEquals(idx, attempt!!.triesSoFar)
            assertEquals(expectedPause, attempt.pauseMs)
            policy.recordAttempt("movie:tt1", attempt)
            fakeNow += 1_000L
        }

        // 6th attempt inside 10-minute window is refused
        assertNull(policy.nextAttempt("movie:tt1"))

        // Advancing past META_AGE_WINDOW_MS resets the window
        fakeNow = 1_000_000L + AgeRetryPolicy.META_AGE_WINDOW_MS + 1L
        val reset = policy.nextAttempt("movie:tt1")
        assertNotNull(reset)
        assertEquals(0, reset!!.triesSoFar)
        assertEquals(0L, reset.pauseMs)
    }

    @Test
    fun detailsAgeRetryControllerDeduplicatesActiveLookupAndRespectsTarget() = runBlocking {
        var fakeNow = 50_000L
        val pauses = mutableListOf<Long>()
        val controller = DetailsAgeRetryController(
            policy = AgeRetryPolicy(nowMs = { fakeNow }),
            wait = { pauses += it },
        )
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val gate = CompletableDeferred<Unit>()
            val resolvedFirst = CompletableDeferred<Unit>()
            var resolveCalls = 0
            var callbacks = 0
            var onTarget = true

            assertTrue(
                controller.ensureMetaAge(
                    scope = scope,
                    type = "movie",
                    id = "tt50",
                    genres = listOf("Family"),
                    isStillTarget = { onTarget },
                    resolveBatch = {
                        resolveCalls++
                        gate.await()
                    },
                    onResolved = {
                        callbacks++
                        resolvedFirst.complete(Unit)
                    },
                ),
            )
            // Duplicate call for same active key is ignored
            assertFalse(
                controller.ensureMetaAge(
                    scope = scope,
                    type = "movie",
                    id = "tt50",
                    genres = null,
                    isStillTarget = { onTarget },
                    resolveBatch = { resolveCalls++ },
                    onResolved = { callbacks++ },
                ),
            )

            gate.complete(Unit)
            resolvedFirst.await()
            // (the callback runs inside the lookup's job: until that has ended too, a second one is still a duplicate)
            scope.coroutineContext.job.children.forEach { it.join() }
            assertEquals(1, resolveCalls)
            assertEquals(1, callbacks)
            assertTrue("first attempt had no pause", pauses.isEmpty())

            // Second attempt for same key uses 2_000 ms backoff and suppresses callback if target changed
            val doneSecond = CompletableDeferred<Unit>()
            onTarget = false
            assertTrue(
                controller.ensureMetaAge(
                    scope = scope,
                    type = "movie",
                    id = "tt50",
                    genres = null,
                    isStillTarget = { onTarget },
                    resolveBatch = {
                        resolveCalls++
                        doneSecond.complete(Unit)
                    },
                    onResolved = { callbacks++ },
                ),
            )
            doneSecond.await()
            assertEquals(listOf(2_000L), pauses)
            assertEquals(1, callbacks)

            // clearAll resets retry counts so next attempt has no pause again
            controller.clearAll()
            assertEquals(0L, controller.policy.nextAttempt("movie:tt50")?.pauseMs)
        } finally {
            scope.cancel()
        }
    }

    /** Main quest #24: the page sees both sources' answers, so it can tell "didn't load" from "still loading" */
    @Test
    fun mergeDetailsCarriesTheOwnLookupsAnswerForTheFailureState() {
        fun merge(core: JSONObject?, native: Load?) = mergeDetails(
            coreJson = core,
            nativeMeta = native?.let { NativeMetaState("movie", "tt300", VeraAddonClient.NativeMetaResult(it, null, null)) },
            rules = adultRules("adult-1"),
            target = OpenTarget("movie", "tt300", null),
            activeViewerId = "adult-1",
            continueList = emptyList(),
            libraryIds = null,
            knownAge = { _, _ -> AgeState.Unknown },
            knownGenres = { _, _ -> null },
        )
        val coreErr = JSONObject().put("state", "Err")
            .put("selected", JSONObject().put("metaPath", JSONObject().put("type", "movie").put("id", "tt300")))

        // both failed: the core's Err with the own lookup's Err beside it
        val both = merge(coreErr, Load.Err)!!
        assertEquals(Load.Err, both.state)
        assertEquals(Load.Err, both.nativeLoad)
        assertEquals("tt300", both.metaId)

        // the core not in yet, the own lookup failed: a details-less page that is still loading on the core's side
        val ownOnly = merge(null, Load.Err)!!
        assertEquals(Load.Loading, ownOnly.state)
        assertEquals(Load.Err, ownOnly.nativeLoad)
        assertEquals("tt300", ownOnly.metaId)
        assertNull(ownOnly.title)
        assertFalse(ownOnly.coreReady)

        // nothing in from either: nothing to show yet
        assertNull(merge(null, null))
        assertNull(merge(null, Load.Loading))

        // the core failed, the own lookup still asking
        val coreOnly = merge(coreErr, null)!!
        assertEquals(Load.Err, coreOnly.state)
        assertNull(coreOnly.nativeLoad)
    }

    @Test
    fun mergeDetailsPreservesNativeDirectorsAndCastWhenCoreOmitsLinks() {
        // Live Cinemeta movies like tt39110207 return legacy "director"/"cast" arrays without "links",
        // which stremio-core drops when deserializing MetaItemPreviewLegacy.
        val nativeMetaJson = JSONObject()
            .put("id", "tt39110207")
            .put("type", "movie")
            .put("name", "The Apothecary Diaries: The Late Lady's Treasure")
            .put("director", JSONArray(listOf("Norihiro Naganuma")))
            .put("cast", JSONArray(listOf("Aoi Yuki", "Takeo Otsuka")))
        val nativeState = NativeMetaState(
            type = "movie",
            id = "tt39110207",
            result = VeraAddonClient.NativeMetaResult(Load.Ready, nativeMetaJson, "cinemeta"),
        )
        val coreJsonEmptyCredits = JSONObject()
            .put("state", "Ready")
            .put("selected", JSONObject().put("metaPath", JSONObject().put("type", "movie").put("id", "tt39110207")))
            .put(
                "meta",
                JSONObject()
                    .put("id", "tt39110207")
                    .put("type", "movie")
                    .put("name", "The Apothecary Diaries: The Late Lady's Treasure")
                    .put("directors", JSONArray())
                    .put("cast", JSONArray()),
            )
            .put("vera", JSONObject().put("block", "no").put("viewer", "Alex"))

        val merged = mergeDetails(
            coreJson = coreJsonEmptyCredits,
            nativeMeta = nativeState,
            rules = adultRules("adult-1"),
            target = OpenTarget("movie", "tt39110207", "tt39110207"),
            activeViewerId = "adult-1",
            continueList = emptyList(),
            libraryIds = null,
            knownAge = { _, _ -> AgeState.Unknown },
            knownGenres = { _, _ -> null },
        )
        assertNotNull(merged)
        assertEquals(listOf("Norihiro Naganuma"), merged!!.directors)
        assertEquals(listOf("Aoi Yuki", "Takeo Otsuka"), merged.cast)

        // When core already supplies directors/cast, core values stay authoritative.
        val coreJsonWithCredits = JSONObject(coreJsonEmptyCredits.toString()).apply {
            getJSONObject("meta")
                .put("directors", JSONArray(listOf("Core Director")))
                .put("cast", JSONArray(listOf("Core Actor")))
        }
        val mergedCoreWins = mergeDetails(
            coreJson = coreJsonWithCredits,
            nativeMeta = nativeState,
            rules = adultRules("adult-1"),
            target = OpenTarget("movie", "tt39110207", "tt39110207"),
            activeViewerId = "adult-1",
            continueList = emptyList(),
            libraryIds = null,
            knownAge = { _, _ -> AgeState.Unknown },
            knownGenres = { _, _ -> null },
        )
        assertNotNull(mergedCoreWins)
        assertEquals(listOf("Core Director"), mergedCoreWins!!.directors)
        assertEquals(listOf("Core Actor"), mergedCoreWins.cast)

        // Mixed case: core supplies directors while cast is empty (falls back per-field).
        val coreJsonDirectorsOnly = JSONObject(coreJsonEmptyCredits.toString()).apply {
            getJSONObject("meta").put("directors", JSONArray(listOf("Core Director")))
        }
        val mergedMixed = mergeDetails(
            coreJson = coreJsonDirectorsOnly,
            nativeMeta = nativeState,
            rules = adultRules("adult-1"),
            target = OpenTarget("movie", "tt39110207", "tt39110207"),
            activeViewerId = "adult-1",
            continueList = emptyList(),
            libraryIds = null,
            knownAge = { _, _ -> AgeState.Unknown },
            knownGenres = { _, _ -> null },
        )
        assertNotNull(mergedMixed)
        assertEquals(listOf("Core Director"), mergedMixed!!.directors)
        assertEquals(listOf("Aoi Yuki", "Takeo Otsuka"), mergedMixed.cast)

        // Non-Ready native answer must not contribute fallback credits.
        val nativeNotReady = NativeMetaState(
            type = "movie",
            id = "tt39110207",
            result = VeraAddonClient.NativeMetaResult(Load.Err, nativeMetaJson, "cinemeta"),
        )
        val mergedNativeErr = mergeDetails(
            coreJson = coreJsonEmptyCredits,
            nativeMeta = nativeNotReady,
            rules = adultRules("adult-1"),
            target = OpenTarget("movie", "tt39110207", "tt39110207"),
            activeViewerId = "adult-1",
            continueList = emptyList(),
            libraryIds = null,
            knownAge = { _, _ -> AgeState.Unknown },
            knownGenres = { _, _ -> null },
        )
        assertNotNull(mergedNativeErr)
        assertTrue(mergedNativeErr!!.directors.isEmpty())
        assertTrue(mergedNativeErr.cast.isEmpty())
    }

    /** mal:57557 as recorded on 2027-01-01: the core showed Beyblade first */
    @Test
    fun theCoresAnswerForAnotherTitleIsNeverThePage() {
        fun meta(id: String, name: String, video: String, vararg more: Pair<String, Any>) = JSONObject().put("id", id).put("type", "series").put("name", name)
            .put("videos", JSONArray().put(JSONObject().put("id", video).put("title", "1").put("season", 1).put("episode", 1)))
            .apply { for ((k, v) in more) put(k, v) }
        fun core(meta: JSONObject) = JSONObject().put("state", "Ready").put("meta", meta)
            .put("selected", JSONObject().put("metaPath", JSONObject().put("type", "series").put("id", "mal:57557")))
            .put("resume", JSONObject().put("videoId", "kitsu:13510:4").put("timeOffset", 5))
            .put("streams", JSONArray().put(JSONObject().put("addon", "A").put("state", "Ready").put("items", JSONArray())))
        val beyblade = core(meta("kitsu:13510", "Beyblade Burst God", "kitsu:13510:1", "logo" to "https://x/b.png"))
        val own = meta("mal:57557", "The One Piece", "kitsu:48322:1", "_kitsuId" to 48322)
        fun read(core: JSONObject?, native: VeraAddonClient.NativeMetaResult?) = mergeDetails(
            coreJson = core, nativeMeta = native?.let { NativeMetaState("series", "mal:57557", it) },
            rules = adultRules(), target = OpenTarget("series", "mal:57557", null), activeViewerId = "adult-1",
            continueList = emptyList(), libraryIds = null, knownAge = { _, _ -> AgeState.Unknown }, knownGenres = { _, _ -> null },
        )
        val waiting = requireNotNull(read(beyblade, null))
        assertEquals(Load.Loading, waiting.state)
        assertNull(waiting.title)
        assertTrue(waiting.videos.isEmpty())
        assertNull(waiting.resumeVideoId)

        val page = requireNotNull(read(beyblade, VeraAddonClient.NativeMetaResult(Load.Ready, own, "a")))
        assertEquals("The One Piece", page.title?.name)
        assertNull(page.title?.logo)
        assertEquals(listOf("kitsu:48322:1"), page.videos.map { it.id })
        assertNull("where they left off in Beyblade", page.resumeVideoId)
        assertEquals(0L, page.resumeMs)
        assertFalse("its list button would add Beyblade", page.coreReady)
        // (the same title under another database's id, which has the most episodes: still the page that was asked for)
        val elsewhere = meta("kitsu:48322", "The One Piece", "kitsu:48322:1")
        assertEquals("mal:57557", read(beyblade, VeraAddonClient.NativeMetaResult(Load.Ready, elsewhere, "a"))?.metaId)
        assertEquals(1, page.streams.size)

        // (the core is right and only the other show came back here: nothing of it gets onto the page)
        val wrong = meta("kitsu:13510", "Beyblade Burst God", "kitsu:13510:1")
        wrong.put("mal_id", 57557).put(VeraAddonClient.MERGED_NAME_KEY, true)
        com.notdxbi.dxbi.tv.ranking.VeraTitleIdentity.note(wrong, "mal:57557")
        wrong.getJSONArray("videos").getJSONObject(0).put("thumbnail", "https://x/bey.png").put("overview", "Valt spins")
        val right = requireNotNull(read(core(meta("mal:57557", "The One Piece", "kitsu:48322:1")), VeraAddonClient.NativeMetaResult(Load.Ready, wrong, "a")))
        assertEquals("The One Piece", right.title?.name)
        assertNull(right.videos.single().thumbnail)
        assertNull(right.videos.single().overview)

        // (the core's right answer, or the same title under another id, is the page as before)
        assertTrue(requireNotNull(read(core(own), null)).coreReady)
        val kitsu = core(meta("kitsu:48322", "The One Piece", "kitsu:48322:1"))
        assertTrue(requireNotNull(read(kitsu, VeraAddonClient.NativeMetaResult(Load.Ready, own, "a"))).coreReady)
        // (nothing else answered: what there is)
        assertEquals("Beyblade Burst God", read(beyblade, VeraAddonClient.NativeMetaResult(Load.Err, null, null))?.title?.name)
    }
}
