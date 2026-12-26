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

            // 4. Person shortcut: verify row, tap expands query to full name and hides the row
            typeSearch("ada")
            waitFor("Ada Moreau")
            waitFor("Acting · Browse titles")
            shot("search-typed-person")
            if size == .normal {
                app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Ada Moreau")).firstMatch.tap()
                XCTAssertEqual(searchField().value as? String, "Ada Moreau")
                XCTAssertFalse(app.staticTexts["Acting · Browse titles"].waitForExistence(timeout: 1))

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
                waitFor("No Downloads")
                app.navigationBars.buttons.firstMatch.tap()
                waitFor("Couldn't reach your addons")
            }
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

            // Scroll to Genres & Studios & networks
            tapScrolled(app.buttons["Films"].firstMatch)
            scrollTo("Northstar")
            waitFor("Studios")
            shot("search-home-studios")

            if size == .normal {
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

                // Made: its grid opens by itself, and a title page goes on top of it and back
                app.buttons["Rainy neo-noir"].firstMatch.tap()
                tapScrolled(app.buttons["Create mood"].firstMatch)
                waitFor("Fog Signal")
                shot("search-mood-made")
                app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "The Long Orbit")).firstMatch.tap()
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
                scrollBack(to: create)
                create.tap()
                waitFor("What mood are you in?")
                XCTAssertFalse(app.staticTexts["Search by description"].exists)
                XCTAssertFalse(app.staticTexts["Adult (18+) only"].exists)
                app.buttons["Done"].firstMatch.tap()
            }
        }
    }
}
