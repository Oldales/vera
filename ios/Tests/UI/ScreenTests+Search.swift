import XCTest

/** Search and Browse (lane 3) */
extension ScreenTests {
    private func searchField() -> XCUIElement {
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 15), "Search field never showed")
        return field
    }

    /** Focuses the search field, clears any current text, and submits [words] */
    private func typeSearch(_ words: String) {
        let field = searchField()
        field.tap()
        let clear = field.buttons["Clear text"].firstMatch
        if clear.waitForExistence(timeout: 2), clear.isHittable {
            clear.tap()
            // On iPad, clearing the search field swaps back to Search Home and can drop keyboard focus
            let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: clear)
            _ = XCTWaiter.wait(for: [gone], timeout: 2)
            field.tap()
        }
        if (field.value(forKey: "hasKeyboardFocus") as? Bool) != true {
            field.tap()
        }
        field.typeText("\(words)\n")
    }

    /** Clears the search field and dismisses the keyboard back to Search Home */
    private func clearSearchToHome() {
        let field = searchField()
        field.tap()
        let clear = field.buttons["Clear text"].firstMatch
        if clear.waitForExistence(timeout: 2), clear.isHittable { clear.tap() }
        let cancel = app.buttons["Cancel"].firstMatch
        if cancel.waitForExistence(timeout: 2), cancel.isHittable { cancel.tap() }
        // (iOS 26 has a round button without that word next to the field. The tabs are under the keyboard until it's gone)
        guard app.keyboards.firstMatch.exists else { return }
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width - 48, dy: field.frame.midY)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5), "The keyboard stays")
    }

    /** Scrolls until [button] is hittable, then taps it */
    private func tapScrolled(_ button: XCUIElement) {
        for _ in 0..<6 where !(button.exists && button.isHittable) { app.swipeUp() }
        XCTAssertTrue(button.waitForExistence(timeout: 5), "Button \(button) not found")
        button.tap()
    }

    /** Down the page until [text] can be tapped. A list's rows are only there once they're near the screen */
    private func scrollTo(_ text: String) {
        for _ in 0..<8 where !(element(text).exists && element(text).isHittable) { app.swipeUp() }
        waitFor(text)
    }

    private func scrollBack(to button: XCUIElement) {
        for _ in 0..<8 where !(button.exists && button.isHittable) { app.swipeDown() }
        XCTAssertTrue(button.isHittable, "\(button) isn't on the screen")
    }

    private func filterButton() -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Filter and sort")).firstMatch
    }

    /** Every catalog the addons have, from Search */
    func testBrowse() throws {
        for size in sizes {
            try open("home", text: size)
            waitFor("Continue Watching")
            tab("Search")
            waitFor("Every catalog your addons have")
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Browse")).firstMatch.tap()
            waitFor("Mystery")
            shot("discover")
        }
    }

    /** A name tapped on a title's page is searched for, also when that title was opened from Search itself */
    func testNameTappedInBrowse() throws {
        try open("home")
        waitFor("Continue Watching")
        tab("Search")
        waitFor("Every catalog your addons have")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Browse")).firstMatch.tap()
        waitFor("The Long Orbit")
        app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "The Long Orbit")).firstMatch.tap()
        waitFor("Two engineers")
        let name = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Ada Moreau")).firstMatch
        for _ in 0..<4 where !(name.exists && name.isHittable) { app.swipeUp() }
        name.tap()
        waitFor("Popular Movies")
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        XCTAssertEqual(field.value as? String, "Ada Moreau")
        shot("search-name")
    }

    /** A finger that scrolls the sheet from on top of the decades leaves them as they were; sideways moves them */
    func testScrollingOverTheDecades() throws {
        try open("search-typed")
        waitFor("Continue Watching")
        tab("Search")
        typeSearch("orbit")
        waitFor("6 titles")
        tapScrolled(filterButton())
        waitFor("Decades")
        let from = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "From, decades")).firstMatch
        let through = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Through, decades")).firstMatch
        XCTAssertTrue(from.waitForExistence(timeout: 5))
        func drag(from start: CGPoint, by move: CGVector) {
            let at = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: start.x, dy: start.y))
            at.press(forDuration: 0.05, thenDragTo: at.withOffset(move))
        }
        drag(from: CGPoint(x: (from.frame.midX + through.frame.midX) / 2, y: from.frame.midY), by: CGVector(dx: 0, dy: -140))
        XCTAssertEqual(from.value as? String, "Older")
        XCTAssertEqual(through.value as? String, "2020s")
        drag(from: CGPoint(x: from.frame.midX, y: from.frame.midY), by: CGVector(dx: 120, dy: 0))
        XCTAssertNotEqual(from.value as? String, "Older")
        XCTAssertEqual(through.value as? String, "2020s")
    }

    /**
     * Typed search end-to-end on one launch: Top Result, results grid, Filter & Sort sheet, Genres tri-state,
     * active chips, Recents with Clear + Undo, person shortcut, typo help ("Close to"), no results, loading,
     * and ReachFailure inside a scroll view.
     */
    func testTypedSearchFlows() throws {
        for size in sizes {
            try open("search-typed", text: size)
            waitFor("Continue Watching")
            tab("Search")

            // 1. Results + Top Result + hidden watched banner + grid
            typeSearch("orbit")
            waitFor("TOP RESULT")
            waitFor("6 titles")
            shot("search-typed-results")

            // Merged season card: hold menu hides "Mark as watched", Details opens the show at that season
            if size == .normal {
                let season = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "North Station")).firstMatch
                for _ in 0..<6 where !(season.exists && season.isHittable) { app.swipeUp() }
                XCTAssertTrue(season.waitForExistence(timeout: 5), "Season card not found")
                season.press(forDuration: 1)
                waitFor("Details")
                XCTAssertFalse(app.buttons["Mark as watched"].exists)
                XCTAssertFalse(app.buttons["Mark as not watched"].exists)
                app.buttons["Details"].firstMatch.tap()
                waitFor("Play S2 E1")
                app.navigationBars.buttons.firstMatch.tap()
                waitFor("6 titles")
            }

            // 2. Filter & Sort sheet + Genres sub-page + Sort reversal
            tapScrolled(filterButton())
            waitFor("Minimum rating")
            waitFor("Decades")
            waitFor("Hide what I've watched")
            shot("search-typed-filter")

            tapScrolled(app.buttons["7+"].firstMatch)
            tapScrolled(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Genres")).firstMatch)
            waitFor("Science Fiction")
            app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Science Fiction")).firstMatch.tap()
            waitFor("Only · 3")
            shot("search-typed-genres")

            // Back to Filter & Sort, switch to Sort, tap Highest rated twice -> Lowest first
            app.navigationBars["Genres"].buttons.firstMatch.tap()
            waitFor("Filter & Sort")
            app.buttons["Sort"].firstMatch.tap()
            waitFor("Highest rated")
            let rated = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Highest rated")).firstMatch
            rated.tap()
            waitFor("Highest first")
            rated.tap()
            waitFor("Lowest first")
            shot("search-typed-sort")

            app.buttons["Done"].firstMatch.tap()
            waitFor("Lowest rated")
            waitFor("Clear all")
            shot("search-typed-chips")

            // 3. Recents + Clear with Undo
            clearSearchToHome()
            waitFor("Recent")
            waitFor("orbit")
            shot("search-typed-recents")
            if size == .normal {
                app.buttons["Clear"].firstMatch.tap()
                waitFor("Recent searches cleared")
                app.buttons["Undo"].firstMatch.tap()
                waitFor("orbit")
            }

            // 4. Person shortcut: verify row, tap opens their PersonView page and Back returns to results
            typeSearch("ada")
            waitFor("Ada Moreau")
            waitFor("Acting · Browse titles")
            shot("search-typed-person")
            if size == .normal {
                app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Ada Moreau")).firstMatch.tap()
                waitFor("Known for: Acting")
                waitFor("The Long Orbit")
                shot("search-typed-person-page")
                app.navigationBars.buttons.firstMatch.tap()
                waitFor("Acting · Browse titles")

                // Person shortcut with 0 titles: shows "0 titles" (never stuck on "Searching…") and "Close to"
                typeSearch("marta")
                waitFor("Marta Lind")
                waitFor("0 titles")
                XCTAssertFalse(app.staticTexts["Searching…"].exists)
                waitFor("Close to “marta”")
                waitFor("North Station")
                shot("search-typed-person-empty")

                // Genre shortcut -> Browse -> poster -> title page -> Back twice -> results
                typeSearch("mystery")
                waitFor("Mystery films")
                app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Mystery films")).firstMatch.tap()
                waitFor("The Long Orbit")
                app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "The Long Orbit")).firstMatch.tap()
                waitFor("Two engineers")
                app.navigationBars.buttons.firstMatch.tap()
                waitFor("The Long Orbit")
                app.navigationBars.buttons.firstMatch.tap()
                waitFor("Browse all of them")
            }

            // 5. Typo help ("Close to") + notice + missed banner
            typeSearch("orbt")
            waitFor("Nothing called “orbt”.")
            waitFor("Close to “orbt”")
            waitFor("IMDb suggestions didn't load.")
            shot("search-typed-typo")

            // 6. Plain no results & loading
            if size == .normal {
                typeSearch("zzgh")
                waitFor("Nothing called “zzgh”.")
                shot("search-typed-none")

                typeSearch("loading")
                waitFor("Searching…")
                shot("search-typed-loading")
            }

            // 7. ReachFailure ("Couldn't reach your addons") inside scroll view + Downloads push & back
            typeSearch("offline")
            waitFor("Couldn't reach your addons")
            waitFor("Try again")
            waitFor("Downloads")
            shot("search-typed-failed")
            if size == .normal {
                tapScrolled(app.buttons["Downloads"].firstMatch)
                waitFor("Nothing downloaded yet.")
                app.navigationBars.buttons.firstMatch.tap()
                waitFor("Couldn't reach your addons")
            }
        }
    }

    /** Settings → AI & API keys → Addons' AI lists in Search: off at first; on, the next search asks them too and says it's waiting */
    func testAiListsInSearch() throws {
        func open(row text: String) {
            let button = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
            for _ in 0..<12 where !(button.exists && button.isHittable) { app.swipeUp() }
            XCTAssertTrue(button.waitForExistence(timeout: 10), "\"\(text)\" never showed")
            button.tap()
        }
        for size in sizes {
            try self.open("search-ai", text: size)
            waitFor("Continue Watching")
            tab("Search")
            typeSearch("orbit")
            waitFor("2 titles")
            XCTAssertFalse(element("AI Search is still looking…").exists)
            clearSearchToHome()

            tab("Profile")
            waitFor("Stremio account")
            open(row: "Look, Home, streams")
            waitFor("Look & sound")
            open(row: "Your keys, key sync")
            waitFor("TMDB key")
            let lists = app.switches.matching(NSPredicate(format: "label BEGINSWITH %@", "Addons' AI lists in Search")).firstMatch
            for _ in 0..<12 where !(lists.exists && lists.isHittable) { app.swipeUp() }
            XCTAssertTrue(lists.waitForExistence(timeout: 5), "The switch never showed")
            XCTAssertEqual(lists.value as? String, "0", "It starts off, as on Android")
            lists.tap()
            let on = expectation(for: NSPredicate(format: "value == %@", "1"), evaluatedWith: lists)
            wait(for: [on], timeout: 5)
            shot("settings-ai-lists")

            tab("Search")
            typeSearch("orbit")
            waitFor("2 titles")
            scrollTo("AI Search is still looking…")
            shot("search-typed-ai")
        }
    }

    /** Kids profile: kids-safe results only, and ReachFailure never offers Downloads */
    func testTypedSearchKids() throws {
        for size in sizes {
            try open("search-kids", text: size)
            waitFor("Continue Watching")
            tab("Search")

            typeSearch("robots")
            waitFor("Little Robots")
            shot("search-typed-kids")

            typeSearch("offline")
            waitFor("Couldn't reach your addons")
            XCTAssertFalse(app.buttons["Downloads"].exists)
            shot("search-typed-kids-failed")
        }
    }

    /** Long titles, missing artwork, and no TMDB API key notice in Filter sheet */
    func testTypedSearchLongAndNoKey() throws {
        for size in sizes {
            try open("search-edge", text: size)
            waitFor("Continue Watching")
            tab("Search")

            typeSearch("umbrella")
            waitFor("TOP RESULT")
            waitFor("Bartholomew")
            shot("search-typed-long")

            tapScrolled(filterButton())
            waitFor("Add a TMDB key in Vera settings")
            XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Genres")).firstMatch.exists)
            shot("search-typed-nokey")
        }
    }

    /** Filtered-out empty state: matches exist without the active filters or in other types */
    func testTypedSearchFilteredEmpty() throws {
        try open("search-filtered", text: .normal)
        waitFor("Continue Watching")
        tab("Search")

        typeSearch("orbit")
        waitFor("Films")
        app.buttons["Films"].firstMatch.tap()
        waitFor("Nothing called “orbit” in films.")
        waitFor("Show all types")
        shot("search-typed-filtered-type")

        tapScrolled(filterButton())
        waitFor("Minimum rating")
        app.buttons["7+"].firstMatch.tap()
        app.buttons["Done"].firstMatch.tap()
        waitFor("Nothing called “orbit” with these filters.")
        waitFor("Clear filters")
        shot("search-typed-filtered-empty")
    }

    /** Search Home (Part 2): Browse spotlight card, Moods, All moods, Create a mood, Genres, All genres, Studios & Networks */
    func testSearchHomeFlows() throws {
        for size in sizes {
            try open("search-home", text: size)
            waitFor("Continue Watching")
            tab("Search")

            waitFor("New releases")
            waitFor("Moods")
            waitFor("Create a mood")
            waitFor("Rainy harbour")
            shot("search-home")

            // Scroll to Genres & Studios & networks (type tabs stay pinned under the search bar)
            tapScrolled(app.buttons["Films"].firstMatch)
            scrollTo("Northstar")
            waitFor("Studios")
            shot("search-home-studios")

            if size == .normal {
                // Opening a studio opens StudioView with its card and Films grid
                app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Northstar")).firstMatch.tap()
                waitFor("Portland, Oregon · US")
                waitFor("Films and series from Northstar")
                waitFor("The Long Orbit")
                shot("search-home-studio-page")
                app.navigationBars.buttons.firstMatch.tap()
                waitFor("Studios")

                // Switch to Series -> Networks
                let series = app.buttons["Series"].firstMatch
                scrollBack(to: series)
                series.tap()
                scrollTo("Harbour TV")
                waitFor("Networks")

                // Open Create a mood sheet and expand Fine-tune
                let create = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Create a mood")).firstMatch
                scrollBack(to: create)
                create.tap()
                waitFor("What mood are you in?")
                waitFor("Search by description")
                shot("search-mood-create")

                // Made: its grid opens on Stack's path, and deeper links (More Like This) work from a title opened inside it
                app.buttons["Rainy neo-noir"].firstMatch.tap()
                tapScrolled(app.buttons["Create mood"].firstMatch)
                waitFor("Fog Signal")
                shot("search-mood-made")
                app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "The Long Orbit")).firstMatch.tap()
                waitFor("Two engineers")
                scrollTo("Red Line")
                app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Red Line")).firstMatch.tap()
                waitFor("A night driver")
                app.navigationBars.buttons.firstMatch.tap()
                waitFor("Two engineers")
                app.navigationBars.buttons.firstMatch.tap()
                waitFor("Fog Signal")
                app.navigationBars.buttons.firstMatch.tap()

                // Edited: the editor has the mood in it the first time it opens
                let mine = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Rainy harbour")).firstMatch
                XCTAssertTrue(mine.waitForExistence(timeout: 10), "The viewer's own mood isn't there")
                mine.press(forDuration: 1)
                waitFor("Custom mood")
                shot("search-mood-menu")
                app.buttons["Edit mood"].firstMatch.tap()
                waitFor("Edit “Rainy harbour”")
                shot("search-mood-edit")
                app.buttons["Done"].firstMatch.tap()

                // All moods screen -> open a mood grid -> back twice
                tapScrolled(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "All moods")).firstMatch)
                waitFor("Scary")
                shot("search-moods")
                app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Feel-good")).firstMatch.tap()
                waitFor("Harbour Lights")
                shot("search-mood-grid")
                app.navigationBars.buttons.firstMatch.tap()
                waitFor("Scary")
                app.navigationBars.buttons.firstMatch.tap()

                // All genres screen
                tapScrolled(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "All genres")).firstMatch)
                waitFor("Mystery")
                shot("search-genres")
            }
        }
    }

    /** Kids Search Home: kids-safe moods and studios only; Create a mood never offers Search by description or Adult 18+ */
    func testSearchHomeKids() throws {
        for size in sizes {
            try open("search-home-kids", text: size)
            waitFor("Continue Watching")
            tab("Search")

            waitFor("Together")
            shot("search-home-kids")
            scrollTo("Lantern")

            if size == .normal {
                let create = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Create a mood")).firstMatch
                // (clear of the search field that stays at the top: under it, it only counts as tappable)
                scroll(to: create, inset: 170)
                create.tap()
                waitFor("What mood are you in?")
                XCTAssertFalse(app.staticTexts["Search by description"].exists)
                XCTAssertFalse(app.staticTexts["Adult (18+) only"].exists)
                app.buttons["Done"].firstMatch.tap()
            }
        }
    }

    /** Opens the grid of [mood] on All moods */
    private func openMood(_ mood: String) {
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", mood)).firstMatch
        for _ in 0..<6 where !(row.exists && row.isHittable) { app.swipeUp() }
        // (stopped half under the search field, which stays at the top and would take the tap)
        let field = app.searchFields.firstMatch
        if row.exists, field.exists, row.frame.midY < field.frame.maxY + 30 { app.swipeDown(velocity: .slow) }
        tapScrolled(row)
    }

    /** Browse's grid (Part 3): the list and its name, filters, genres, order, chips, another list */
    func testBrowseGrid() throws {
        for size in sizes {
            try open("search-home", text: size)
            waitFor("Continue Watching")
            tab("Search")
            tapScrolled(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Open in Browse")).firstMatch)
            waitFor("About 1,240 titles")
            waitFor("3 you've watched are hidden")
            waitFor("Signal Hill")
            shot("browse-grid")

            // The filters, and a genre: only, then hidden
            tapScrolled(filterButton())
            waitFor("Languages")
            shot("browse-filter")
            tapScrolled(app.buttons["7+"].firstMatch)
            tapScrolled(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Genres")).firstMatch)
            waitFor("Tap: only")
            let horror = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Horror")).firstMatch
            horror.tap()
            waitFor("Only")
            horror.tap()
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Mystery")).firstMatch.tap()
            waitFor("Hidden")
            shot("browse-genres")
            app.navigationBars["Genres"].buttons.firstMatch.tap()
            waitFor("Filter & Sort")

            // The order, turned around
            app.buttons["Sort"].firstMatch.tap()
            waitFor("Newest first")
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Newest")).firstMatch.tap()
            waitFor("Oldest first")
            shot("browse-sort")
            app.buttons["Done"].firstMatch.tap()
            waitFor("Not Horror")
            waitFor("Clear all")
            shot("browse-chips")

            // Another list, from the name: every filter on it, one title watched and one not out yet
            tapScrolled(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "New releases")).firstMatch)
            waitFor("Spotlight")
            shot("browse-lists")
            tapScrolled(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Top rated")).firstMatch)
            waitFor("1990s–2010s")
            // (the last of the four: in the largest text on a small iPhone it's further down)
            for _ in 0..<8 where !element("Out 2031-03-14").waitForExistence(timeout: 3) { app.swipeUp() }
            waitFor("Out 2031-03-14")
            shot("browse-filtered")
        }
    }

    /** A grid with nothing to show: a genre that only series have, no answer, one still on its way; and one without a TMDB key */
    func testBrowseGridStates() throws {
        for size in sizes {
            try open("search-home", text: size)
            waitFor("Continue Watching")
            tab("Search")
            tapScrolled(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "All moods")).firstMatch)

            // (down the list: it isn't scrolled back up in between)
            if size == .normal {
                openMood("Adrenaline")
                waitFor("Loading titles")
                shot("browse-loading")
                app.navigationBars.buttons.firstMatch.tap()
            }

            openMood("Date night")
            waitFor("Couldn't load titles")
            shot("browse-failed")
            app.navigationBars.buttons.firstMatch.tap()

            openMood("Cozy")
            waitFor("Harbour Lights")
            tapScrolled(filterButton())
            waitFor("Add a TMDB key in Vera settings")
            shot("browse-nokey")
            app.buttons["Done"].firstMatch.tap()
            app.navigationBars.buttons.firstMatch.tap()

            openMood("Scary")
            waitFor("Kids is a series genre")
            waitFor("Clear filters")
            shot("browse-empty")
        }
    }

    /** See all of a Home row: the addon's own list, with its own genres, one at a time */
    func testSeeAllOfARow() throws {
        try open("search-home", text: .normal)
        waitFor("Continue Watching")
        tapScrolled(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Popular Films")).firstMatch)
        waitFor("Copper Weather")
        shot("browse-row")
        tapScrolled(filterButton())
        waitFor("An addon's own list")
        tapScrolled(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Genres")).firstMatch)
        waitFor("Tap one to show only that genre")
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Western")).firstMatch.tap()
        shot("browse-row-genres")
    }

    /** A kids profile's lists and grid */
    func testBrowseGridKids() throws {
        try open("search-home-kids", text: .normal)
        waitFor("Continue Watching")
        tab("Search")
        tapScrolled(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Open in Browse")).firstMatch)
        waitFor("Marble the Otter")
        shot("browse-kids")
        tapScrolled(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "New releases")).firstMatch)
        waitFor("Together")
        shot("browse-kids-lists")
    }
}
