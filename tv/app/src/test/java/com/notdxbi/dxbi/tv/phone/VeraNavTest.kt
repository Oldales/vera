package com.notdxbi.dxbi.tv.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VeraNavTest {
    @Test
    fun homeNeverRestoresASavedStack() {
        // Search (or Title → cast → Library) → Home: the stack saved under Home is the one just left
        assertFalse(veraRestoresTab("home", "home"))
    }

    @Test
    fun otherTabsRestoreTheirStack() {
        assertTrue(veraRestoresTab("library", "library"))
        assertTrue(veraRestoresTab("profile", "profile"))
        assertTrue(veraRestoresTab("search", "search"))
    }

    @Test
    fun aRouteWithArgumentsStartsFresh() {
        assertFalse(veraRestoresTab("search", "search?focus=true"))
        assertFalse(veraRestoresTab("search", "search?focus=false"))
    }

    @Test fun theRingAroundAHeldBackFillsJustAsTheHoldCounts() {
        assertEquals("long enough to see", 550L, veraHoldBackMs(400))
        assertEquals("a longer time set in Android stays", 1500L, veraHoldBackMs(1500))
        assertEquals("a tap shows nothing", 0f, veraHoldBackRing(0f, 550), 0f)
        assertEquals(0f, veraHoldBackRing(100f, 550), 0f)
        assertEquals(.5f, veraHoldBackRing(325f, 550), 1e-4f)
        assertTrue("not full before", veraHoldBackRing(549f, 550) < 1f)
        assertEquals(1f, veraHoldBackRing(550f, 550), 0f)
        assertEquals("nor past it", 1f, veraHoldBackRing(4000f, 550), 0f)
    }

    // Back held on a title page (HoldBackSpec.lean)
    private val home = "home"
    private val search = "search?q={q}&focus={focus}"
    private val title = "title/{type}/{id}?play={play}"

    @Test
    fun backHeldGoesToWhereTheFirstTitleWasOpened() {
        assertEquals(7, veraHoldBackSteps(listOf(home) + List(7) { title }))
        // from Search's results, by way of an actor's search: the results, not the actor's search and not Home
        assertEquals(3, veraHoldBackSteps(listOf(home, search, title, search, title)))
        assertEquals(2, veraHoldBackSteps(listOf(home, "profile", "stats", title, title)))
    }

    @Test
    fun backHeldOnTheFirstTitleIsAnOrdinaryBack() {
        assertEquals(1, veraHoldBackSteps(listOf(home, title)))
        assertEquals(1, veraHoldBackSteps(listOf(home, "library", title)))
    }

    @Test
    fun backHeldNeverEmptiesTheStack() {
        assertEquals(0, veraHoldBackSteps(emptyList()))
        assertEquals(0, veraHoldBackSteps(listOf(home, search)))
        assertEquals(0, veraHoldBackSteps(listOf(title, title)))
        // (the graph itself has no route)
        assertEquals(2, veraHoldBackSteps(listOf(null, home, title, title)))
    }

    @Test
    fun theHoldBackTipComesOnceThreeTitlesDeep() {
        assertFalse(veraHoldBackTip(listOf(home, title, title), seen = false))
        assertFalse(veraHoldBackTip(listOf(home, title, search, title), seen = false))
        assertTrue(veraHoldBackTip(listOf(home, title, search, title, title), seen = false))
        assertFalse(veraHoldBackTip(listOf(home, title, title, title), seen = true))
    }

    @Test
    fun theFirstProfileDoesNotResetTheScreens() {
        assertEquals("a" to 0, veraNavGeneration(null, "a", 0))
        assertEquals("a" to 0, veraNavGeneration("a", "a", 0))
    }

    @Test
    fun anotherProfileResetsTheScreens() {
        assertEquals("b" to 1, veraNavGeneration("a", "b", 0))
        assertEquals("a" to 2, veraNavGeneration("b", "a", 1))
    }

    @Test
    fun noProfileInBetweenKeepsTheLastOne() {
        // (signing out, or a switch clearing it first: the next one is still compared with the last)
        assertEquals("a" to 3, veraNavGeneration("a", null, 3))
        assertEquals("b" to 4, veraNavGeneration("a", "b", 3))
    }

    @Test
    fun theFirstEpisodeShowsItsSeasonUnlessOneWasTapped() {
        assertTrue(veraSeasonFollows(null, "tt1:1:5", seasonTapped = false))
        // a season tapped while the page loaded stays (the bug: the next episode's season took over)
        assertFalse(veraSeasonFollows(null, "tt1:1:5", seasonTapped = true))
    }

    @Test
    fun aNewEpisodeShowsItsSeason() {
        // picked, or the next one back from the player
        assertTrue(veraSeasonFollows("tt1:1:5", "tt1:1:6", seasonTapped = true))
        assertTrue(veraSeasonFollows("tt1:1:9", "tt1:2:1", seasonTapped = false))
    }

    @Test
    fun theSameEpisodeOrNoneLeavesTheSeason() {
        // (coming back to the page: the season tapped there stays)
        assertFalse(veraSeasonFollows("tt1:1:5", "tt1:1:5", seasonTapped = true))
        assertFalse(veraSeasonFollows("tt1:1:5", null, seasonTapped = false))
        assertFalse(veraSeasonFollows(null, null, seasonTapped = false))
    }

    @Test
    fun aFallbackTitlePageOpensOnItsResumeEpisodeOnlyOnce() {
        // the back-stack entry's saved flag, as DetailScreen keeps it (rememberSaveable)
        var consumed = false
        fun enter(resumeVideoId: String?): String? {
            val active = veraActiveResumeId(resumeVideoId, consumed)
            if (active != null) consumed = true
            return active
        }
        // first entry from Continue Watching's fallback: the resume episode, streams asked again
        assertEquals("tt1:1:3", enter("tt1:1:3"))
        // E3 finished, E4 picked; a cast search or "More like this", then Back: the entry composes again with
        // the same nav argument, and opens as any title page (dx.bi's episode, the next-episode pick)
        assertNull(enter("tt1:1:3"))
        assertNull(enter("tt1:1:3"))
    }

    @Test
    fun aPlainTitlePageHasNoResumeEpisode() {
        assertNull(veraActiveResumeId(null, consumed = false))
        assertNull(veraActiveResumeId(null, consumed = true))
        assertEquals("tt9", veraActiveResumeId("tt9", consumed = false))
    }

    @Test
    fun anotherTabSwitches() {
        assertEquals(VeraBarTap.Switch, veraBarTap("search", "home"))
        assertEquals(VeraBarTap.Switch, veraBarTap("profile", "search"))
        assertEquals(VeraBarTap.Switch, veraBarTap("home", "library"))
    }

    @Test
    fun homeTappedAgainGoesBackToTheTop() {
        assertEquals(VeraBarTap.ScrollTop, veraBarTap("home", "home"))
    }

    @Test
    fun libraryAndProfileTappedAgainOpenTheirSheetAndSettingsLikeSearch() {
        // one tap on the tab showing is enough, as on Search: no double tap needed
        assertEquals(VeraBarTap.LibrarySheet, veraBarTap("library", "library"))
        assertEquals(VeraBarTap.OpenSettings, veraBarTap("profile", "profile"))
        // from another tab a single tap only opens the tab
        assertEquals(VeraBarTap.Switch, veraBarTap("library", "home"))
        assertEquals(VeraBarTap.Switch, veraBarTap("profile", "library"))
    }

    @Test
    fun searchTappedAgainFocusesItsBox() {
        assertEquals(VeraBarTap.FocusSearch, veraBarTap("search", "search"))
    }

    @Test
    fun noTabShowingNothingHappens() {
        assertNull(veraBarTap("home", null))
        assertNull(veraBarTap("search", null))
    }

    @Test
    fun searchTabOpensUnfocusedAndALongPressTypes() {
        assertEquals("search?focus=false", veraSearchTabRoute(focus = false))
        assertEquals("search?focus=true", veraSearchTabRoute(focus = true))
        // (a route with arguments is a fresh Search, never the saved stack)
        assertFalse(veraRestoresTab("search", veraSearchTabRoute(false)))
        assertFalse(veraRestoresTab("search", veraSearchTabRoute(true)))
    }

    @Test
    fun aSecondTapOnTheSameTabWithin300msIsADoubleTap() {
        assertFalse(veraBarDouble(null, "library", 1000))
        assertTrue(veraBarDouble("library" to 1000L, "library", 1300))
        assertTrue(veraBarDouble("library" to 1000L, "library", 1000))
        assertFalse(veraBarDouble("library" to 1000L, "library", 1301))
        assertFalse(veraBarDouble("home" to 1000L, "library", 1100))
        // (a clock that went back is never a double tap)
        assertFalse(veraBarDouble("library" to 1000L, "library", 900))
    }

    @Test
    fun doubleTapsOpenLibrarysSheetAndSettings() {
        // the first tap already switched; the second asks for the sheet, the tab on screen or not yet
        assertEquals(VeraBarTap.LibrarySheet, veraBarTap("library", "library", double = true))
        assertEquals(VeraBarTap.LibrarySheet, veraBarTap("library", "home", double = true))
        assertEquals(VeraBarTap.OpenSettings, veraBarTap("profile", "profile", double = true))
        assertEquals(VeraBarTap.OpenSettings, veraBarTap("profile", "search", double = true))
        // Search's double tap is open, then focus; Home's is its glide to the top
        assertEquals(VeraBarTap.FocusSearch, veraBarTap("search", "search", double = true))
        assertEquals(VeraBarTap.FocusSearch, veraBarTap("search", "home", double = true))
        assertEquals(VeraBarTap.ScrollTop, veraBarTap("home", "home", double = true))
        // a pushed screen: nothing, double or not
        assertNull(veraBarTap("library", null, double = true))
    }
}
