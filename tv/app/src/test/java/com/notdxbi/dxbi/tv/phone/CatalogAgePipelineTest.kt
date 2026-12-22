package com.notdxbi.dxbi.tv.phone

import com.notdxbi.dxbi.tv.phone.net.AgeState
import com.notdxbi.dxbi.tv.phone.net.RulesSnapshot
import com.notdxbi.dxbi.tv.phone.net.VeraAddonClient
import com.notdxbi.dxbi.tv.phone.net.filterItems
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.ConcurrentHashMap

class CatalogAgePipelineTest {

    private fun kidsRules(viewerId: String = "kid-1", kidsAge: Int = 10) = RulesSnapshot(
        viewerId = viewerId,
        viewerName = "Kid",
        stremioId = "s-kid",
        kidsAge = kidsAge,
        unlocked = false,
        canAllow = true,
        hidden = emptySet(),
        allowed = emptySet(),
    )

    private fun rawRow(
        id: String,
        items: List<Pair<String, String>>,
        state: Load = Load.Ready,
        answered: Boolean = true,
    ) = VeraAddonClient.RawCatalogRow(
        index = 0,
        key = "addon/$id",
        id = id,
        name = "Catalog $id",
        type = "movie",
        addonId = "addon",
        addonName = "Addon",
        discover = "",
        state = state,
        rawItems = items.map { (type, itemId) -> JSONObject().put("type", type).put("id", itemId).put("name", itemId) },
        answered = answered,
    )

    private fun fakeApplyRowFilter(ages: Map<String, AgeState>): (
        VeraAddonClient.RawCatalogRow,
        RulesSnapshot?,
        String?,
        MutableList<PendingAgeItem>?,
    ) -> JSONObject = { row, rules, expectedViewer, pendingOut ->
        val filtered = filterItems(
            rules = rules,
            expectedViewer = expectedViewer,
            items = row.rawItems,
            ageLookup = { t, id -> ages["$t:$id"] ?: AgeState.Unknown },
            genreLookup = { null },
        )
        pendingOut?.addAll(filtered.pending)
        JSONObject()
            .put("index", row.index)
            .put("key", row.key)
            .put("id", row.id)
            .put("name", row.name)
            .put("type", row.type)
            .put("addon", row.addonName)
            .put("discover", row.discover)
            .put("state", row.state.name)
            .put("items", JSONArray(filtered.kept))
    }

    @Test
    fun awaitSideChannelsNudgesUntilReadyAndStops() = runBlocking {
        var resends = 0
        val result = awaitSideChannels(
            resend = { resends++ },
            initialDelayMs = 15L,
            intervalMs = 15L,
        ) {
            delay(50L)
            "ready"
        }
        assertEquals("ready", result)
        assertTrue("nudged at least once while waiting (resends=$resends)", resends >= 1)
        val after = resends
        delay(40L)
        assertEquals("nudge cancelled once wait finished", after, resends)
    }

    @Test
    fun homePolicyRetainsShownRowsDedupsAgesResolvesAndGatesPersistenceWhileSwitching() = runBlocking {
        val ages = ConcurrentHashMap<String, AgeState>()
        var currentRules: RulesSnapshot? = kidsRules("kid-1", kidsAge = 10)
        var currentViewer: String? = "kid-1"
        var switching = false
        val resolvedBatches = mutableListOf<List<String>>()
        val resolveDone = CompletableDeferred<Unit>()

        val pipeline = CatalogAgePipeline(
            applyRowFilter = fakeApplyRowFilter(ages),
            resolveBatch = { items ->
                resolvedBatches += items.map { "${it.first}:${it.second}" }
                ages["movie:tt1"] = AgeState.Rated(7)
                ages["movie:tt2"] = AgeState.Rated(17)
                resolveDone.complete(Unit)
            },
            currentRules = { currentRules },
            currentViewerId = { currentViewer },
            knownAge = { t, id -> ages["$t:$id"] ?: AgeState.Unknown },
        )
        val home = pipeline.HomeBoardPolicy()

        // shownBoardRows falls back to saved Ready rows for matching cacheViewer only
        val cachedBoard = JSONObject().put(
            "catalogs",
            JSONArray()
                .put(JSONObject().put("index", 0).put("key", "k1").put("id", "c1").put("name", "Saved").put("type", "movie").put("state", "Ready").put("items", JSONArray().put(JSONObject().put("id", "tt9").put("type", "movie").put("name", "SavedFilm"))))
                .put(JSONObject().put("index", 1).put("key", "k2").put("id", "c2").put("name", "Loading").put("type", "movie").put("state", "Loading").put("items", JSONArray())),
        )
        assertEquals(1, home.shownBoardRows("kid-1", "kid-1", cachedBoard).size)
        assertTrue(home.shownBoardRows("other", "kid-1", cachedBoard).isEmpty())

        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val gen = home.gen.incrementAndGet()
            val rows = listOf(rawRow("pop", listOf("movie" to "tt1", "movie" to "tt2")))
            home.rawRows = rows
            home.rowsOwner = "kid-1"
            assertEquals(rows, home.shownBoardRows("kid-1", "other", cachedBoard))

            val emissions = mutableListOf<JSONObject>()
            val persisted = mutableListOf<Triple<String, JSONObject, Long>>()
            val refreshedEmit = CompletableDeferred<Unit>()
            val requestedAges = ConcurrentHashMap.newKeySet<String>()

            // While switching=true, persistence must be gated off
            switching = true
            home.emitBoard(
                rows = rows,
                rules = currentRules,
                gen = gen,
                requestedAges = requestedAges,
                parentScope = scope,
                fallbackScope = scope,
                isSwitching = { switching },
                onEmit = { out ->
                    emissions += out
                    if (emissions.size >= 2) refreshedEmit.complete(Unit)
                },
                onPersist = { who, json, g -> persisted += Triple(who, json, g) },
            )
            resolveDone.await()
            refreshedEmit.await()

            assertEquals("deduped single batch", listOf(listOf("movie:tt1", "movie:tt2")), resolvedBatches)
            assertTrue("never persisted while switching", persisted.isEmpty())
            assertEquals(0, emissions[0].getJSONArray("catalogs").getJSONObject(0).getJSONArray("items").length())
            val finalItems = emissions.last().getJSONArray("catalogs").getJSONObject(0).getJSONArray("items")
            assertEquals(1, finalItems.length())
            assertEquals("tt1", finalItems.getJSONObject(0).getString("id"))

            // Second emit with same requestedAges set must not re-request already-asked keys
            val batchCountBefore = resolvedBatches.size
            switching = false
            home.emitBoard(
                rows = rows,
                rules = currentRules,
                gen = gen,
                requestedAges = requestedAges,
                parentScope = scope,
                fallbackScope = scope,
                isSwitching = { switching },
                onEmit = { emissions += it },
                onPersist = { who, json, g -> persisted += Triple(who, json, g) },
            )
            assertEquals(batchCountBefore, resolvedBatches.size)
            assertEquals("persists once not switching", 1, persisted.size)

            // rulesSnapshot update (e.g. kidsAge raised to 18) re-emits with both tt1 and tt2
            currentRules = kidsRules("kid-1", kidsAge = 18)
            home.onRulesChanged(
                rules = currentRules!!,
                isSwitching = { switching },
                fallbackScope = scope,
                onEmit = { emissions += it },
                onPersist = { who, json, g -> persisted += Triple(who, json, g) },
            )
            val afterRules = emissions.last().getJSONArray("catalogs").getJSONObject(0).getJSONArray("items")
            assertEquals(2, afterRules.length())
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun searchPolicyHoldsReadyRowsInLoadingWhileCheckingAndRefCountsCleanly() = runBlocking {
        // Ref-counting invariant on SearchChecking
        val checking = SearchChecking()
        checking.add(listOf("movie:tt1"))
        checking.add(listOf("movie:tt1"))
        assertTrue("movie:tt1" in checking)
        checking.remove(listOf("movie:tt1"))
        assertTrue("still checking after one of two lookups ends", "movie:tt1" in checking)
        checking.remove(listOf("movie:tt1"))
        assertFalse("cleared once all lookups finish", "movie:tt1" in checking)

        val ages = ConcurrentHashMap<String, AgeState>()
        var currentRules: RulesSnapshot? = kidsRules("kid-1", kidsAge = 10)
        val currentViewer = "kid-1"
        val releaseResolve = CompletableDeferred<Unit>()
        val resolveEntered = CompletableDeferred<Unit>()
        var resolveCount = 0

        val pipeline = CatalogAgePipeline(
            applyRowFilter = fakeApplyRowFilter(ages),
            resolveBatch = {
                resolveCount++
                resolveEntered.complete(Unit)
                releaseResolve.await()
                ages["movie:tt1"] = AgeState.Rated(7)
            },
            currentRules = { currentRules },
            currentViewerId = { currentViewer },
            knownAge = { t, id -> ages["$t:$id"] ?: AgeState.Unknown },
        )
        val search = pipeline.SearchPolicy(lateThresholdMs = 5_000L)
        val req = SearchRequest(id = "req-1", key = "kid-1|toy", query = "toy", viewerId = "kid-1")
        val rows = listOf(rawRow("search-movies", listOf("movie" to "tt1"), state = Load.Ready))
        synchronized(search.emitLock) {
            search.requestFlow.value = req
            search.rawRequest = req
            search.rawRows = rows
        }

        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        try {
            val requestedAges = ConcurrentHashMap.newKeySet<String>()
            search.emitSearch(req, "kid-1", rows, requestedAges, scope)
            resolveEntered.await()

            // While resolveBatch is in-flight, the Ready row with a pending kids verdict MUST be emitted as Loading
            val midState = search.stateFlow.value
            assertNotNull(midState)
            val midRow = midState!!.getJSONArray("catalogs").getJSONObject(0)
            assertEquals("Load.Loading prevents flashing 'Nothing called X'", Load.Loading.name, midRow.getString("state"))
            assertTrue("movie:tt1" in req.checking)

            // Marking late while still loading adds late=true
            search.markLate(req, "kid-1")
            assertTrue(search.stateFlow.value!!.getJSONArray("catalogs").getJSONObject(0).optBoolean("late"))

            // Finish resolveBatch: checking clears and row becomes Ready with tt1 kept
            releaseResolve.complete(Unit)
            // Poll briefly for coroutine post-resolve re-emit
            var settled: JSONObject? = null
            repeat(100) {
                val r = search.stateFlow.value?.getJSONArray("catalogs")?.getJSONObject(0)
                if (r?.optString("state") == Load.Ready.name) {
                    settled = r
                    return@repeat
                }
                delay(10)
            }
            assertNotNull("row transitioned to Ready after age resolution", settled)
            assertEquals(1, settled!!.getJSONArray("items").length())
            assertEquals("tt1", settled!!.getJSONArray("items").getJSONObject(0).getString("id"))
            assertFalse("checking cleared in finally", "movie:tt1" in req.checking)
            assertEquals(1, resolveCount)

            // Rules change re-emits active search cleanly
            currentRules = kidsRules("kid-1", kidsAge = 5)
            search.onRulesChanged(currentRules!!, isSwitching = { false }, resolveScope = scope)
            assertEquals(0, search.stateFlow.value!!.getJSONArray("catalogs").getJSONObject(0).getJSONArray("items").length())
        } finally {
            scope.cancel()
        }
    }

    @Test
    fun filterCandidatesResolvesPendingAndRespectsRulesSwitch() = runBlocking {
        val ages = ConcurrentHashMap<String, AgeState>()
        var latestRules: RulesSnapshot? = kidsRules("kid-1", kidsAge = 10)
        val pipeline = CatalogAgePipeline(
            applyRowFilter = fakeApplyRowFilter(ages),
            resolveBatch = { pending ->
                for ((t, id, _) in pending) {
                    ages["$t:$id"] = if (id == "tt_kid") AgeState.Rated(7) else AgeState.Rated(18)
                }
            },
            currentRules = { latestRules },
            currentViewerId = { "kid-1" },
            knownAge = { t, id -> ages["$t:$id"] ?: AgeState.Unknown },
        )

        val candidates = listOf("movie" to "tt_kid", "movie" to "tt_adult")
        val kept = pipeline.filterCandidates(
            candidates = candidates,
            rules = latestRules,
            viewerId = "kid-1",
            typeOf = { it.first },
            idOf = { it.second },
        )
        assertEquals(listOf("movie" to "tt_kid"), kept)

        // Mismatched viewer rules fail closed to empty
        assertTrue(
            pipeline.filterCandidates(
                candidates = candidates,
                rules = kidsRules("other-kid", kidsAge = 10),
                viewerId = "kid-1",
                typeOf = { it.first },
                idOf = { it.second },
            ).isEmpty(),
        )

        // Switching rules viewer mid-resolution fails closed to empty
        ages.clear()
        val switchingPipeline = CatalogAgePipeline(
            applyRowFilter = fakeApplyRowFilter(ages),
            resolveBatch = { latestRules = kidsRules("other-kid", kidsAge = 10) },
            currentRules = { latestRules },
            currentViewerId = { "kid-1" },
            knownAge = { t, id -> ages["$t:$id"] ?: AgeState.Unknown },
        )
        latestRules = kidsRules("kid-1", kidsAge = 10)
        assertTrue(
            switchingPipeline.filterCandidates(
                candidates = candidates,
                rules = latestRules,
                viewerId = "kid-1",
                typeOf = { it.first },
                idOf = { it.second },
            ).isEmpty(),
        )
    }
}
