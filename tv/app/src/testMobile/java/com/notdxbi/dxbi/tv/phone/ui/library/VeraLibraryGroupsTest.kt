package com.notdxbi.dxbi.tv.phone.ui.library

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Library groups, categories and picking (main quest Phase 4) */
class VeraLibraryGroupsTest {
    private fun title(id: String, type: String = "movie", watched: Boolean = false, started: Boolean = false) =
        JSONObject().put("id", id).put("type", type).put("watched", watched).put("started", started).put("name", id)

    private val sci = LibraryCategory("sci", "Sci-fi", listOf("a", "b"))
    private val kids = LibraryCategory("kids", "Kids", listOf("b"))

    @Test fun ungroupedTabsAreAllFilmsSeries() {
        assertEquals(listOf("all", "movie", "series"), libraryTabs("none", listOf(sci)).map { it.first })
    }

    @Test fun categoryTabsFollowTheViewersOrderThenDefaultLast() {
        val tabs = libraryTabs("categories", listOf(kids, sci))
        assertEquals(listOf("c:kids", "c:sci", LIBRARY_DEFAULT_TAB), tabs.map { it.first })
        assertEquals(listOf("Kids", "Sci-fi", "Default"), tabs.map { it.second })
        // (no categories yet: Default alone)
        assertEquals(listOf(LIBRARY_DEFAULT_TAB), libraryTabs("categories", emptyList()).map { it.first })
    }

    @Test fun statusTabsInTheMockupsOrder() {
        assertEquals(listOf("In progress", "Not started", "Watched"), libraryTabs("status", emptyList()).map { it.second })
    }

    @Test fun aTitleCanBeInSeveralCategoriesAndDefaultHoldsTheRest() {
        val cats = listOf(sci, kids)
        val b = title("b")
        assertTrue(libraryInTab("c:sci", b, cats))
        assertTrue(libraryInTab("c:kids", b, cats))
        assertFalse(libraryInTab(LIBRARY_DEFAULT_TAB, b, cats))
        assertTrue(libraryInTab(LIBRARY_DEFAULT_TAB, title("z"), cats))
        assertFalse(libraryInTab("c:gone", b, cats))
    }

    @Test fun eachTitleHasOneStatusTab() {
        val both = title("w", watched = true, started = true)
        assertTrue(libraryInTab("status:watched", both, emptyList()))
        assertFalse(libraryInTab("status:started", both, emptyList()))
        assertTrue(libraryInTab("status:unwatched", title("n"), emptyList()))
        assertTrue(libraryInTab("series", title("s", type = "series"), emptyList()))
        assertFalse(libraryInTab("movie", title("s", type = "series"), emptyList()))
    }

    @Test fun filtersFollowTheGroup() {
        assertEquals(listOf("downloaded", "unwatched", "started", "watched"), libraryFilterKeys("none"))
        assertEquals(listOf("movie", "series", "downloaded", "unwatched", "started", "watched"), libraryFilterKeys("categories"))
        // (grouped by status: the status filters are hidden)
        assertEquals(listOf("movie", "series", "downloaded"), libraryFilterKeys("status"))
    }

    @Test fun choiceCountsOnlyActiveFiltersAndClears() {
        val filters = mapOf("movie" to 1, "watched" to -1, "downloaded" to 0, "series" to 0, "unwatched" to 0, "started" to 0)
        val none = LibraryChoice("last", true, filters)
        // (Films isn't a filter while ungrouped)
        assertEquals(1, none.count)
        assertEquals(2, none.copy(group = "categories").count)
        assertEquals(1, none.copy(group = "status").count)
        assertEquals(0, none.cleared().count)
        assertEquals(0, none.copy(group = "categories").cleared().count)
    }

    @Test fun typeFiltersApplyOnlyWhileGrouped() {
        val list = listOf(title("m"), title("s", type = "series"))
        val onlyFilms = mapOf("movie" to 1)
        assertEquals(2, libraryShown(list, LibraryChoice("name", false, onlyFilms), emptySet()).size)
        assertEquals(listOf("m"), libraryShown(list, LibraryChoice("name", false, onlyFilms, group = "categories"), emptySet()).map { it.optString("id") })
        // (Films and Series together: OR, as the statuses)
        assertEquals(2, libraryShown(list, LibraryChoice("name", false, mapOf("movie" to 1, "series" to 1), group = "status"), emptySet()).size)
    }

    @Test fun addToSheetStartsTickedOnlyWhereEveryPickIs() {
        assertEquals(setOf("sci", "kids"), libraryCheckedFor(listOf(sci, kids), listOf("b")))
        assertEquals(setOf("sci"), libraryCheckedFor(listOf(sci, kids), listOf("a", "b")))
        assertEquals(emptySet<String>(), libraryCheckedFor(listOf(sci, kids), emptyList()))
    }

    @Test fun doneAddsToTickedRemovesFromUntickedAndLeavesTheRest() {
        val other = LibraryCategory("o", "Other", listOf("x"))
        val before = libraryCheckedFor(listOf(sci, kids, other), listOf("b"))
        val after = libraryApplyPick(listOf(sci, kids, other), listOf("b", "c"), before, setOf("sci", "o"))
        assertEquals(listOf("a", "b", "c"), after[0].ids)
        // (unticked here, ticked when the sheet opened: the picks leave it)
        assertEquals(emptyList<String>(), after[1].ids)
        assertEquals(listOf("x", "b", "c"), after[2].ids)
        // (nothing changed: the same list)
        assertEquals(listOf(sci, kids), libraryApplyPick(listOf(sci, kids), listOf("b"), setOf("sci", "kids"), setOf("sci", "kids")))
    }

    @Test fun countsOnlyTitlesStillInTheLibrary() {
        assertEquals(1, libraryCategoryCount(sci, setOf("a")))
    }

    @Test fun categoryNames() {
        val cats = listOf(sci)
        assertNotNull(libraryCategoryNameProblem("  ", cats))
        assertNotNull(libraryCategoryNameProblem("x".repeat(LIBRARY_CATEGORY_NAME_MAX + 1), cats))
        assertNotNull(libraryCategoryNameProblem("default", cats))
        assertNotNull(libraryCategoryNameProblem("sci-FI", cats))
        // (its own name again, renaming)
        assertNull(libraryCategoryNameProblem("Sci-fi", cats, renaming = "sci"))
        assertNull(libraryCategoryNameProblem("Westerns", cats))
    }

    @Test fun categoriesRoundTripThroughJson() {
        val back = VeraLibraryCategories.parse(VeraLibraryCategories.toJson(listOf(sci, kids)))
        assertEquals(listOf(sci, kids), back)
        // (a row without an id is dropped; a blank name gets one)
        val odd = JSONArray().put(JSONObject().put("name", "x")).put(JSONObject().put("id", "k").put("name", ""))
        assertEquals(listOf(LibraryCategory("k", "Untitled", emptyList())), VeraLibraryCategories.parse(odd))
        assertTrue(VeraLibraryCategories.newId().matches(Regex("^[\\w-]{1,40}$")))
    }

    @Test fun selectionStartsWithTheHeldTitleAndLeavesClean() {
        val s = LibrarySelection()
        assertFalse(s.on)
        s.toggle("a")
        // (not picking: a tap is no pick)
        assertEquals(0, s.count)
        s.start("a")
        assertTrue(s.on && s.has("a"))
        s.toggle("b")
        s.toggle("a")
        assertEquals(listOf("b"), s.ids)
        s.toggle("b")
        assertTrue(s.on)
        assertEquals(0, s.count)
        s.leave()
        assertFalse(s.on || s.has("b"))
        assertEquals(0, s.count)
    }

    @Test fun selectedWords() {
        assertEquals("No titles selected", librarySelectedWords(0))
        assertEquals("1 title selected", librarySelectedWords(1))
        assertEquals("3 titles selected", librarySelectedWords(3))
    }

    @Test fun addToPlacementAndSelectionStyleClean() {
        assertEquals("button", VeraLook.cleanLibraryAddTo(null))
        assertEquals("button", VeraLook.cleanLibraryAddTo("sideways"))
        assertEquals("row", VeraLook.cleanLibraryAddTo("row"))
        assertEquals("tabbar", VeraLook.cleanLibrarySelect("bar"))
        assertEquals("tabbar", VeraLook.cleanLibrarySelect(null))
        assertEquals("header", VeraLook.cleanLibrarySelect("header"))
        assertEquals("tabbar", VeraLook.LIBRARY_SELECT.first().first)
    }

    private val wall = listOf("a", "b", "c", "d", "e", "f")

    @Test fun rangeForwardFromTheFirstTicked() {
        assertEquals(listOf("b", "c", "d", "e"), libraryRange(listOf("b"), "e", wall))
    }

    @Test fun rangeBackwardIncludesBothEnds() {
        assertEquals(listOf("e", "d", "c", "b"), libraryRange(listOf("e"), "b", wall))
    }

    @Test fun rangeAnchorsOnTheFirstTickedEvenAfterLaterTicks() {
        // first ticked b, then f: holding d ticks b..d, f stays
        assertEquals(listOf("b", "f", "c", "d"), libraryRange(listOf("b", "f"), "d", wall))
    }

    @Test fun rangeAnchorNotInThisTabFallsBackToTheLatestVisible() {
        // x isn't in this tab: c, the most recently ticked one that is, anchors
        assertEquals(listOf("x", "a", "c", "d", "e"), libraryRange(listOf("x", "a", "c"), "e", wall))
        // none in this tab: only the held poster
        assertEquals(listOf("x", "y", "d"), libraryRange(listOf("x", "y"), "d", wall))
    }

    @Test fun rangeKeepsAlreadyTickedTitlesTicked() {
        val r = libraryRange(listOf("a", "c"), "e", wall)
        assertEquals(listOf("a", "c", "b", "d", "e"), r)
        assertEquals(r.size, r.toSet().size)
        // holding the anchor itself changes nothing
        assertEquals(listOf("a", "c"), libraryRange(listOf("a", "c"), "a", wall))
    }

    @Test fun rangeFollowsTheOrderAsItShowsAfterAResort() {
        val resorted = wall.reversed()
        assertEquals(listOf("b", "a"), libraryRange(listOf("b"), "a", wall))
        assertEquals(listOf("b", "c", "d"), libraryRange(listOf("b"), "d", wall))
        assertEquals(listOf("b", "c", "d"), libraryRange(listOf("b"), "d", resorted))
        assertEquals(listOf("e", "d", "c"), libraryRange(listOf("e"), "c", resorted))
    }

    @Test fun selectionRangeOnlyWhilePickingAndMarksFadeAsTheyWere() {
        val s = LibrarySelection()
        s.rangeTo("c", wall)
        assertEquals(0, s.count)
        s.start("a")
        s.rangeTo("c", wall)
        assertEquals(listOf("a", "b", "c"), s.ids)
        s.leave()
        assertTrue(s.shown("b"))
        assertFalse(s.has("b"))
        s.start("e")
        assertFalse(s.shown("b"))
        assertTrue(s.shown("e"))
    }

    @Test fun addedWords() {
        assertEquals("3 titles added to Comfort", libraryAddedWords(3, listOf("Comfort")))
        assertEquals("1 title added to 2 categories", libraryAddedWords(1, listOf("Comfort", "Rewatch")))
        assertEquals("2 titles taken out of every category", libraryAddedWords(2, emptyList()))
    }

    @Test fun pickFromOutsideLibraryNamesTheTitleAndSaysWhenItJoinedMyList() {
        assertEquals("Dune added to Comfort", categoryPickWords("Dune", listOf("Comfort"), joinedList = false))
        assertEquals("Dune added to My List and Comfort", categoryPickWords("Dune", listOf("Comfort"), joinedList = true))
        assertEquals("Dune added to 2 categories", categoryPickWords("Dune", listOf("Comfort", "Rewatch"), joinedList = false))
        assertEquals("Dune added to My List and 2 categories", categoryPickWords("Dune", listOf("Comfort", "Rewatch"), joinedList = true))
        assertEquals("Dune taken out of every category", categoryPickWords("Dune", emptyList(), joinedList = false))
    }

    @Test fun addToCategoryIsOfferedOnlyForFilmsAndSeriesOfAProfile() {
        fun t(type: String, id: String = "tt1") = com.notdxbi.dxbi.tv.phone.Title(id = id, type = type, name = "x")
        assertTrue(VeraCategoryPick.canAsk(t("movie"), "me"))
        assertTrue(VeraCategoryPick.canAsk(t("series"), "me"))
        assertFalse(VeraCategoryPick.canAsk(t("tv"), "me"))
        assertFalse(VeraCategoryPick.canAsk(t("channel"), "me"))
        assertFalse(VeraCategoryPick.canAsk(t("movie", id = ""), "me"))
        assertFalse(VeraCategoryPick.canAsk(t("movie"), null))
    }

    @Test fun aTitleStillTickedInACategoryChangesNoCategoriesSoOnlyMyListIsLeftToDo() {
        // (Dune left My List but stays in Comfort: the sheet opens with Comfort ticked, and Done with it still ticked
        // saves nothing, which is why the My List add runs after the save rather than only on a change)
        val cats = listOf(LibraryCategory("c1", "Comfort", listOf("tt1")))
        val before = libraryCheckedFor(cats, listOf("tt1"))
        assertEquals(setOf("c1"), before)
        assertEquals(cats, libraryApplyPick(cats, listOf("tt1"), before, before))
    }
}
