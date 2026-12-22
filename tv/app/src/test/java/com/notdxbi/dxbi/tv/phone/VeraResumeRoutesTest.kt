package com.notdxbi.dxbi.tv.phone

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicInteger

class VeraResumeRoutesTest {
    private val routes = VeraResumeRoutes()
    private val saved = "#/player/saved"
    private val core = "#/player/core"

    @Test
    fun continueWatchingPrefersTheViewersSavedRoute() {
        assertEquals(saved, routes.choose("viewer-a", saved, core))
        assertEquals(core, routes.choose("viewer-a", null, core))

        routes.remember("viewer-a", "tt1:2:3", saved)
        routes.fail("viewer-a", "tt1:2:3")
        assertNull(routes.choose("viewer-a", saved, core))
        assertEquals(saved, routes.choose("viewer-b", saved, core))
    }

    @Test
    fun nativeFallbackSuppressesTheAttemptedEpisodeRoute() {
        routes.remember("viewer-a", "tt1:2:3", core)
        routes.remember("viewer-a", "tt1:2:4", saved)
        routes.fail("viewer-a", "tt1:2:3")

        assertNull(routes.choose("viewer-a", null, core))
        assertEquals(saved, routes.choose("viewer-a", null, saved))
        routes.clear()
        assertEquals(core, routes.choose("viewer-a", null, core))
    }

    @Test
    fun failedRoutesAreBoundedAndLocalRejectionsUseTheOriginalLink() {
        routes.fail("viewer-a", "tt1:2:3", core)
        assertNull(routes.choose("viewer-a", null, core))
        repeat(64) { i -> routes.fail("viewer-a", "tt1:2:$i", "#/player/failed-$i") }
        assertEquals(core, routes.choose("viewer-a", null, core))
        assertNull(routes.choose("viewer-a", null, "#/player/failed-63"))
    }

    // A title page's direct resume (veraDetailResume, REV 140 review L6)
    private class Run(var who: String? = "viewer-a") {
        val requests = AtomicInteger()
        var begun = 0
        val launched = mutableListOf<String>()
        var onScreen = true
        var currentScreen = true
    }

    private suspend fun Run.resume(
        routes: VeraResumeRoutes,
        lookup: suspend (String) -> String? = { saved },
        launch: suspend (String, String) -> Any? = { _, _ -> true },
        canResume: Boolean = true,
        lookupMs: Long = VERA_DETAIL_LOOKUP_MS,
    ): VeraDetailResume = veraDetailResume(
        requests = requests, routes = routes, videoId = "tt1:2:3", viewer = { who }, canResume = { canResume },
        lookup = lookup, begin = { begun++ },
        launch = { v, link -> launched += link; launch(v, link) },
        onScreen = { onScreen }, lookupMs = lookupMs,
        isCurrentScreen = { currentScreen },
    )

    @Test
    fun backDuringTheLookupIsSupersededAndNeitherCoversNorLaunches() = runBlocking {
        // (M5) Back pops the title page while the saved route is looked up; the page stays composed while it slides out
        val popped = Run()
        val outcome = popped.resume(routes, lookup = { popped.currentScreen = false; saved })
        assertEquals(VeraDetailResume.SUPERSEDED, outcome)
        assertEquals("no cover put up", 0, popped.begun)
        assertTrue("nothing launched", popped.launched.isEmpty())
        assertEquals("the route stays usable", saved, routes.choose("viewer-a", saved, null))
        // Back's own cancel (Stremio.cancelDetailResume: a newer request number) does the same with the screen still up
        val cancelled = Run()
        assertEquals(VeraDetailResume.SUPERSEDED, cancelled.resume(routes, lookup = { cancelled.requests.incrementAndGet(); saved }))
        assertEquals(0, cancelled.begun)
        assertTrue(cancelled.launched.isEmpty())
        // The page still on top: the saved route plays as before
        val stayed = Run()
        assertEquals(VeraDetailResume.LAUNCHED, stayed.resume(routes))
        assertEquals(1, stayed.begun)
    }

    @Test
    fun detailResumeLaunchesTheSavedRoute() = runBlocking {
        val run = Run()
        assertEquals(VeraDetailResume.LAUNCHED, run.resume(routes))
        assertEquals(listOf(saved), run.launched)
        assertEquals(1, run.begun)
        assertEquals(1, run.requests.get())
    }

    @Test
    fun aNewerRequestDuringTheLookupIsSupersededNotAFallback() = runBlocking {
        val run = Run()
        val outcome = run.resume(routes, lookup = { run.requests.incrementAndGet(); saved })
        assertEquals(VeraDetailResume.SUPERSEDED, outcome)
        assertTrue("nothing launched over the newer request", run.launched.isEmpty())
        assertEquals("no cover put up", 0, run.begun)
        // Another viewer by the time the lookup answers: also left alone.
        val switched = Run()
        assertEquals(VeraDetailResume.SUPERSEDED, switched.resume(routes, lookup = { switched.who = "viewer-b"; saved }))
        assertTrue(switched.launched.isEmpty())
    }

    @Test
    fun aNewerRequestOrBackDuringTheLaunchIsSupersededAndTheRouteStaysUsable() = runBlocking {
        val run = Run()
        assertEquals(VeraDetailResume.SUPERSEDED, run.resume(routes, launch = { _, _ -> run.requests.incrementAndGet(); false }))
        val back = Run()
        assertEquals(VeraDetailResume.SUPERSEDED, back.resume(routes, launch = { _, _ -> back.onScreen = false; false }))
        assertEquals("not marked failed", saved, routes.choose("viewer-a", saved, null))
    }

    @Test
    fun aFailedLaunchStillOnScreenFallsBackAndFailsTheRoute() = runBlocking {
        val run = Run()
        assertEquals(VeraDetailResume.FALLBACK, run.resume(routes, launch = { _, _ -> false }))
        assertNull(routes.choose("viewer-a", saved, null))
        assertEquals("a failed route isn't tried again", VeraDetailResume.FALLBACK, Run().resume(routes))
    }

    // ask("veraResume") answers true, false, or null (no answer: a timeout or a bridge error), REV 140 review L5
    @Test
    fun detailResumeWithNoAnswerNeitherFallsBackNorFailsTheRoute() = runBlocking {
        val run = Run()
        assertEquals(VeraDetailResume.UNANSWERED, run.resume(routes, launch = { _, _ -> null }))
        assertEquals("launched once, no second play", listOf(saved), run.launched)
        assertEquals("not marked failed", saved, routes.choose("viewer-a", saved, null))
        // Back or a newer request while it waited is still SUPERSEDED.
        val back = Run()
        assertEquals(VeraDetailResume.SUPERSEDED, back.resume(routes, launch = { _, _ -> back.onScreen = false; null }))
        assertEquals(saved, routes.choose("viewer-a", saved, null))
    }

    @Test
    fun detailResumeTrueFalseAndNullAreThreeOutcomes() = runBlocking {
        assertEquals(VeraDetailResume.LAUNCHED, Run().resume(VeraResumeRoutes(), launch = { _, _ -> true }))
        assertEquals(VeraDetailResume.UNANSWERED, Run().resume(VeraResumeRoutes(), launch = { _, _ -> null }))
        val failed = VeraResumeRoutes()
        assertEquals(VeraDetailResume.FALLBACK, Run().resume(failed, launch = { _, _ -> false }))
        assertNull("only an explicit false fails the route", failed.choose("viewer-a", saved, null))
    }

    @Test
    fun homeResumeFallsBackOnlyOnAnExplicitFalseOrNoRoute() {
        val home = VeraResumeRoutes()
        home.remember("viewer-a", "tt1:2:3", saved)
        assertFalse("playing", veraResumeFallsBack(home, "viewer-a", "tt1:2:3", saved, true))
        assertEquals(saved, home.choose("viewer-a", saved, null))
        assertFalse("no answer: the page may be playing; no second player", veraResumeFallsBack(home, "viewer-a", "tt1:2:3", saved, null))
        assertEquals("not marked failed", saved, home.choose("viewer-a", saved, null))
        assertTrue("refused: the title page takes over", veraResumeFallsBack(home, "viewer-a", "tt1:2:3", saved, false))
        assertNull("and the route is failed", home.choose("viewer-a", saved, null))
        val none = VeraResumeRoutes()
        assertTrue("no route at all: the title page", veraResumeFallsBack(none, "viewer-a", "tt1:2:3", null, null))
        assertEquals(core, none.choose("viewer-a", null, core))
    }

    @Test
    fun noRouteNoViewerOrNoDirectResumeFallsBack() = runBlocking {
        assertEquals(VeraDetailResume.FALLBACK, Run().resume(routes, lookup = { null }))
        assertEquals(VeraDetailResume.FALLBACK, Run(who = null).resume(routes))
        val off = Run()
        assertEquals(VeraDetailResume.FALLBACK, off.resume(routes, canResume = false))
        assertTrue(off.launched.isEmpty())
    }

    @Test
    fun aSlowLookupGivesUpPromptlyAndFallsBack() = runBlocking {
        val run = Run()
        val started = System.nanoTime()
        val outcome = run.resume(routes, lookup = { delay(15_000); saved }, lookupMs = 100)
        val tookMs = (System.nanoTime() - started) / 1_000_000
        assertEquals(VeraDetailResume.FALLBACK, outcome)
        assertTrue("gave up after ${tookMs} ms", tookMs < 5_000)
        assertTrue(run.launched.isEmpty())
        assertFalse(VERA_DETAIL_LOOKUP_MS > 3_000)
    }

    // phone.veraLastLink's answer (REV 140 review M1): a withheld route never falls back to Stremio's own link
    @Test
    fun savedRouteAnswerTellsAWithheldRouteFromNoRecord() {
        assertEquals(VeraSavedRoute(saved, false), veraSavedRoute(JSONObject().put("link", saved).put("withheld", false)))
        assertEquals(VeraSavedRoute(null, true), veraSavedRoute(JSONObject().put("link", JSONObject.NULL).put("withheld", true)))
        assertEquals(VeraSavedRoute.NONE, veraSavedRoute(JSONObject().put("link", JSONObject.NULL).put("withheld", false)))
        assertEquals("an older page's plain link", VeraSavedRoute(saved, false), veraSavedRoute(saved))
        assertEquals(VeraSavedRoute.NONE, veraSavedRoute("#/detail/series/tt1"))
        assertEquals(VeraSavedRoute.NONE, veraSavedRoute(null))
        assertEquals(VeraSavedRoute.NONE, veraSavedRoute(JSONObject.NULL))
        assertEquals("a link wins over withheld", VeraSavedRoute(saved, false), veraSavedRoute(JSONObject().put("link", saved).put("withheld", true)))
    }

    @Test
    fun continueWatchingSkipsStremiosLinkOnlyWhenVeraWithheldItsRoute() {
        val home = VeraResumeRoutes()
        assertNull("withheld: the title page picks one", home.choose("viewer-a", VeraSavedRoute(null, true), core))
        assertEquals("no record: Stremio's link plays", core, home.choose("viewer-a", VeraSavedRoute.NONE, core))
        assertEquals(saved, home.choose("viewer-a", VeraSavedRoute(saved, false), core))
        assertTrue("so Home falls back without launching anything",
            veraResumeFallsBack(home, "viewer-a", "tt1:2:3", home.choose("viewer-a", VeraSavedRoute(null, true), core), null))
    }

    // Home's lookup (REV 143 review L4): given up after VERA_DETAIL_LOOKUP_MS, and no answer is not "no record"
    @Test
    fun homeLookupThatTimesOutNeverPlaysStremiosLink() = runBlocking {
        val home = VeraResumeRoutes()
        val started = System.nanoTime()
        val slow = veraHomeSavedRoute(lookupMs = 100) { delay(15_000); JSONObject().put("link", JSONObject.NULL).put("withheld", false) }
        val tookMs = (System.nanoTime() - started) / 1_000_000
        assertTrue("gave up after ${tookMs} ms", tookMs < 5_000)
        assertEquals(VeraSavedRoute.UNANSWERED, slow)
        assertTrue(slow.holdsBack)
        assertNull("timed out: not Stremio's link", home.choose("viewer-a", slow, core))
        assertTrue("so Home opens the title page without launching anything",
            veraResumeFallsBack(home, "viewer-a", "tt1:2:3", home.choose("viewer-a", slow, core), null))
        // (a bridge error, a viewer switch in dx() or a page that answered nothing: the same)
        for (none in listOf<Any?>(null, JSONObject.NULL, 42)) {
            val answer = veraHomeSavedRoute { none }
            assertEquals("answer $none", VeraSavedRoute.UNANSWERED, answer)
            assertNull("answer $none", home.choose("viewer-a", answer, core))
        }
        assertFalse(VERA_DETAIL_LOOKUP_MS > 3_000)
    }

    @Test
    fun homeLookupAnsweringNoRecordStillPlaysStremiosLink() = runBlocking {
        val home = VeraResumeRoutes()
        val none = veraHomeSavedRoute { JSONObject().put("link", JSONObject.NULL).put("withheld", false) }
        assertEquals(VeraSavedRoute.NONE, none)
        assertFalse(none.holdsBack)
        assertEquals("an explicit no record: Stremio's link plays", core, home.choose("viewer-a", none, core))
        val withheld = veraHomeSavedRoute { JSONObject().put("link", JSONObject.NULL).put("withheld", true) }
        assertTrue(withheld.holdsBack)
        assertNull("withheld: the title page", home.choose("viewer-a", withheld, core))
        val kept = veraHomeSavedRoute { JSONObject().put("link", saved).put("withheld", false) }
        assertEquals(saved, home.choose("viewer-a", kept, core))
        assertEquals("an older page's plain link", saved, home.choose("viewer-a", veraHomeSavedRoute { saved }, core))
        val quick = veraHomeSavedRoute(lookupMs = 1_000) { delay(10); JSONObject().put("link", saved) }
        assertEquals("a lookup inside the limit is used", saved, home.choose("viewer-a", quick, core))
    }

    // The page's VeraResumeFailed (REV 140 review L2): a transient one keeps the route for next time
    @Test
    fun aTransientPageFallbackDoesntFailTheRoute() {
        val home = VeraResumeRoutes()
        home.remember("viewer-a", "tt1:2:3", saved)
        veraResumeFallbackSeen(home, "viewer-a", "tt1:2:3", saved, transient = true)
        assertEquals("tried again next time", saved, home.choose("viewer-a", saved, null))
        home.remember("viewer-a", "tt1:2:3", saved)
        veraResumeFallbackSeen(home, "viewer-a", "tt1:2:3", null, transient = false)
        assertNull("a route that couldn't play isn't", home.choose("viewer-a", saved, null))
    }

    // veraResume's answer says whose fault a refusal is (REV 142 review L1)
    private fun answer(ok: Boolean = false, routeBad: Boolean = false, superseded: Boolean = false, handled: Boolean = false) =
        JSONObject().put("ok", ok).put("routeBad", routeBad).put("superseded", superseded).put("handled", handled)

    private val superseded get() = JSONObject().put("ok", false).put("routeBad", false).put("superseded", true)

    @Test
    fun resumeAnswerParsesTheObjectAndAnOlderPagesBoolean() {
        assertEquals(VeraResumeAnswer(launched = true), veraResumeAnswer(JSONObject().put("ok", true)))
        assertEquals(VeraResumeAnswer(launched = false, routeBad = true), veraResumeAnswer(JSONObject().put("ok", false).put("routeBad", true)))
        assertEquals(VeraResumeAnswer(launched = false, superseded = true), veraResumeAnswer(superseded))
        assertEquals(VeraResumeAnswer(launched = false, routeBad = true, handled = true), veraResumeAnswer(answer(routeBad = true, handled = true)))
        assertEquals("an older page's true", VeraResumeAnswer(launched = true), veraResumeAnswer(true))
        assertEquals("an older page's false: a refused route", VeraResumeAnswer(launched = false, routeBad = true), veraResumeAnswer(false))
        assertNull("no answer", veraResumeAnswer(null))
        assertNull(veraResumeAnswer(JSONObject.NULL))
        assertNull(veraResumeAnswer("true"))
        assertTrue(VeraResumeAnswer(launched = false, handled = true).pageOwns)
        assertFalse(VeraResumeAnswer(launched = false, superseded = true).pageOwns)
    }

    @Test
    fun homeResumeFailsTheRouteOnlyWhenTheRouteIsBad() {
        val home = VeraResumeRoutes()
        home.remember("viewer-a", "tt1:2:3", saved)
        assertFalse("superseded: nothing more is started", veraResumeFallsBack(home, "viewer-a", "tt1:2:3", saved, superseded))
        assertEquals("and the route isn't failed", saved, home.choose("viewer-a", saved, null))
        assertFalse("playing", veraResumeFallsBack(home, "viewer-a", "tt1:2:3", saved, answer(ok = true)))
        assertEquals(saved, home.choose("viewer-a", saved, null))
        assertTrue("refused for no reason given: the title page, the route kept",
            veraResumeFallsBack(home, "viewer-a", "tt1:2:3", saved, answer()))
        assertEquals(saved, home.choose("viewer-a", saved, null))
        assertFalse("hidden: the page's VeraResumeFailed opens the title page",
            veraResumeFallsBack(home, "viewer-a", "tt1:2:3", saved, answer(routeBad = true, handled = true)))
        assertNull("and the route is failed", home.choose("viewer-a", saved, null))
        val bad = VeraResumeRoutes()
        assertTrue("a bad route: the title page takes over", veraResumeFallsBack(bad, "viewer-a", "tt1:2:3", saved, answer(routeBad = true)))
        assertNull("and the route is failed", bad.choose("viewer-a", saved, null))
    }

    @Test
    fun detailResumeSupersededByThePageIsNeitherAFallbackNorAFailedRoute() = runBlocking {
        val run = Run()
        assertEquals(VeraDetailResume.SUPERSEDED, run.resume(routes, launch = { _, _ -> superseded }))
        assertEquals("launched once, no duplicate fallback", listOf(saved), run.launched)
        assertEquals("not marked failed", saved, routes.choose("viewer-a", saved, null))
        assertEquals("tried directly again", VeraDetailResume.LAUNCHED, Run().resume(routes, launch = { _, _ -> answer(ok = true) }))
    }

    @Test
    fun detailResumeWithABadRouteFallsBackAndFailsIt() = runBlocking {
        val bad = VeraResumeRoutes()
        assertEquals(VeraDetailResume.FALLBACK, Run().resume(bad, launch = { _, _ -> answer(routeBad = true) }))
        assertNull(bad.choose("viewer-a", saved, null))
        val hidden = VeraResumeRoutes()
        assertEquals("hidden: the page's VeraResumeFailed takes over, no second play",
            VeraDetailResume.LAUNCHED, Run().resume(hidden, launch = { _, _ -> answer(routeBad = true, handled = true) }))
        assertNull("and the route is failed", hidden.choose("viewer-a", saved, null))
        val unexplained = VeraResumeRoutes()
        assertEquals(VeraDetailResume.FALLBACK, Run().resume(unexplained, launch = { _, _ -> answer() }))
        assertEquals("no reason given: the route stays", saved, unexplained.choose("viewer-a", saved, null))
    }

    @Test
    fun aFilmWithNoVideoIdResumesUnderItsOwnId() {
        // (Continue Watching's film has no videoId: the page saves and fails its route under the film's id)
        assertEquals("tt1234567", veraResumeVideoId("movie", "tt1234567", null))
        assertEquals("tmdb:603", veraResumeVideoId("movie", "tmdb:603", null))
        assertEquals("tt1:2:3", veraResumeVideoId("series", "tt1", "tt1:2:3"))
        assertEquals("tt9:v", veraResumeVideoId("movie", "tt9", "tt9:v"))
        // (a series with none stays none, and another film's video is Core's defaultVideoId, not its id)
        assertNull(veraResumeVideoId("series", "tt1", null))
        assertNull(veraResumeVideoId("movie", "kitsu:42", null))
    }

    @Test
    fun theTitlePageResumesDirectlyOnlyBeforeTheCreditsLikeHome() {
        val hour = 3_600_000L
        // (0%: no place kept; 50% and 89%: picked up; 90% and 95%, into the credits: the usual pick, as on Home)
        assertFalse(veraCanDirectResume(0L, hour))
        assertTrue(veraCanDirectResume(hour / 2, hour))
        assertTrue(veraCanDirectResume(hour * 89 / 100, hour))
        assertFalse(veraCanDirectResume(hour * 90 / 100, hour))
        assertFalse(veraCanDirectResume(hour * 95 / 100, hour))
        assertFalse(veraCanDirectResume(hour, hour))
        // (an unknown duration only needs a place kept)
        assertTrue(veraCanDirectResume(30_000L, 0L))
        assertFalse(veraCanDirectResume(0L, 0L))
        // (the same rule as Home's Continue Watching: progress below 0.9)
        for (pct in listOf(0, 1, 50, 89, 90, 95, 100)) {
            val progress = pct / 100f
            assertEquals("at $pct%", progress > 0f && progress < 0.9f, veraCanDirectResume(hour * pct / 100, hour))
        }
    }

    @Test
    fun aRouteOverTheViewersLimitsIsHandedToThePickWithoutFailingIt() = runBlocking {
        // (the page's answer for a route over Highest quality or Biggest stream to pick: M1)
        val overLimits = JSONObject().put("ok", false).put("routeBad", false).put("handled", true)
        val run = Run()
        assertEquals(VeraDetailResume.LAUNCHED, run.resume(routes, launch = { _, _ -> overLimits }))
        assertEquals(saved, routes.choose("viewer-a", saved, null))
        // (Home: the page's own transient VeraResumeFailed opens the title page; the route stays for next time)
        val home = VeraResumeRoutes()
        home.remember("viewer-a", "tt1:2:3", saved)
        assertFalse(veraResumeFallsBack(home, "viewer-a", "tt1:2:3", saved, overLimits))
        veraResumeFallbackSeen(home, "viewer-a", "tt1:2:3", saved, transient = true)
        assertEquals(saved, home.choose("viewer-a", saved, core))
    }

    @Test
    fun aRouteInItsCooldownAfterANetworkFailureIsNeverFailedForTheSession() {
        // (M4: no record of Vera's, Stremio's link timed out early, and Resume is tapped again within the five minutes:
        // the page answers "transient", never routeBad, so the app neither fails the route nor drops it for the session)
        val cooling = JSONObject().put("ok", false).put("routeBad", false).put("handled", true).put("transient", true)
        val home = VeraResumeRoutes()
        home.remember("viewer-a", "tt1:2:3", core)
        assertFalse(veraResumeFallsBack(home, "viewer-a", "tt1:2:3", core, cooling))
        veraResumeFallbackSeen(home, "viewer-a", "tt1:2:3", core, transient = true)
        // (once the cooldown is over, Stremio's link is tried directly again)
        assertEquals(core, home.choose("viewer-a", VeraSavedRoute.NONE, core))
        assertEquals(core, home.choose("viewer-a", null, core))
    }
}
