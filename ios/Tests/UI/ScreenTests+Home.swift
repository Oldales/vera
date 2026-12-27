import XCTest

/** Home (lane 1): billboard, Continue Watching, Airing, unified rows, filters, loading, failure, offline and Kids */
extension ScreenTests {
    func testHomeRowsAndFilter() throws {
        for size in sizes {
            try open("home", text: size)
            waitFor("Welcome, Sam")
            waitFor("Continue Watching")
            XCTAssertTrue(app.buttons["Play"].firstMatch.exists)
            XCTAssertTrue(app.buttons["More Info"].firstMatch.exists)
            shot("home-top")

            // Pause/resume toggle and Series filter while at the top of Home
            if size == .normal {
                let pause = app.buttons["Pause rotation"].firstMatch
                if pause.waitForExistence(timeout: 5) {
                    pause.tap()
                    waitFor("Resume rotation")
                    app.buttons["Resume rotation"].firstMatch.tap()
                    waitFor("Pause rotation")
                }

                let seriesChip = app.buttons["Series"].firstMatch
                XCTAssertTrue(seriesChip.waitForExistence(timeout: 5))
                seriesChip.tap()
                waitFor("The Cartographers")
                XCTAssertFalse(element("Science Fiction").exists)
                shot("home-series")
                app.buttons["All"].firstMatch.tap()
                waitFor("Welcome, Sam")
            }

            // Scroll through Airing This Week, For you, and addon catalog rows
            let airing = element("Airing This Week")
            for _ in 0..<3 where !(airing.exists && airing.isHittable) { app.swipeUp() }
            waitFor("Airing This Week")
            shot("home-rows-1")

            let popular = element("Popular Films")
            for _ in 0..<4 where !(popular.exists && popular.isHittable) { app.swipeUp() }
            waitFor("Popular Films")
            shot("home-rows-2")
        }
    }

    func testHomeLoadingAndFailureStates() throws {
        for size in sizes {
            try open("home-loading", text: size)
            waitFor("Welcome, Sam")
            shot("home-loading")

            try open("home-failed", text: size)
            waitFor("Couldn't reach your addons")
            shot("home-failed")
            let downloads = app.buttons["Downloads"].firstMatch
            for _ in 0..<4 where !(downloads.exists && downloads.isHittable) { app.swipeUp() }
            XCTAssertTrue(downloads.isHittable)
            let retry = app.buttons["Try again"].firstMatch
            for _ in 0..<2 where !(retry.exists && retry.isHittable) { app.swipeDown() }
            XCTAssertTrue(retry.isHittable)
            retry.tap()
        }

        try open("home-offline", text: .normal)
        waitFor("Continue Watching")
        waitFor("Couldn't reach your addons")
        shot("home-offline")
    }

    func testHomeKidsProfile() throws {
        for size in sizes {
            try open("home-kids-screen", text: size)
            waitFor("Welcome, Robin")
            waitFor("Continue Watching")
            // Hidden & disallowed titles stay out; grown-up For you rows never show on Kids Home
            XCTAssertFalse(element("Paper Tigers").exists)
            XCTAssertFalse(element("Films for you").exists)
            shot("home-kids")
        }
    }

    /** Check largest text on draft runs too (when VERA_FULL isn't set, sizes only has .normal) */
    func testHomeLargestTextDraftCheck() throws {
        try XCTSkipIf(sizes.contains(.largest), "already covered by full run")
        try open("home", text: .largest)
        waitFor("Welcome, Sam")
        XCTAssertTrue(app.buttons["Play"].firstMatch.exists)
        XCTAssertTrue(app.buttons["More Info"].firstMatch.exists)
        shot("home-largest-check")

        try open("home-failed", text: .largest)
        waitFor("Couldn't reach your addons")
        shot("home-failed-largest-check")
        let retry = app.buttons["Try again"].firstMatch
        for _ in 0..<4 where !(retry.exists && retry.isHittable) { app.swipeUp() }
        XCTAssertTrue(retry.isHittable)
        retry.tap()
    }

    func testHomeMenusEditHomeAndMoodRows() throws {
        for size in sizes {
            try open("home-moods", text: size)
            waitFor("Welcome, Sam")
            waitFor("Continue Watching")

            // Continue Watching ⋮ menu (Details, Mark as watched + Undo, Remove from row)
            if size == .normal {
                let moreContinue = app.buttons["More for North Station"].firstMatch
                scroll(to: moreContinue)
                XCTAssertTrue(moreContinue.waitForExistence(timeout: 5))
                moreContinue.tap()
                waitFor("Mark as watched")
                waitFor("Add to category")
                waitFor("Remove from row")
                shot("home-continue-menu")
                app.buttons["Mark as watched"].firstMatch.tap()
                waitFor("North Station marked as watched")
                XCTAssertTrue(app.buttons["Undo"].firstMatch.waitForExistence(timeout: 5))
            }

            // Scroll to pinned mood row and open its See all view
            let moodHeader = element("Cozy Mystery")
            for _ in 0..<4 where !(moodHeader.exists && moodHeader.isHittable) { app.swipeUp() }
            waitFor("Cozy Mystery")
            shot("home-moods")

            moodHeader.tap()
            waitFor("Gentle puzzles for rainy evenings.")
            waitFor("Harbour Lights")
            shot("home-see-all-mood")
            if size == .normal {
                let filmsChip = app.buttons["Films"].firstMatch
                if filmsChip.waitForExistence(timeout: 3) {
                    filmsChip.tap()
                    waitFor("Harbour Lights")
                }
            }
            app.navigationBars.buttons.firstMatch.tap()
            waitFor("Cozy Mystery")

            if size == .normal {
                // Row ⋮ menu: Move up/down, Hide row with Undo, and Edit Home
                let rowOptions = app.buttons["Options for Cozy Mystery"].firstMatch
                XCTAssertTrue(rowOptions.waitForExistence(timeout: 5))
                rowOptions.tap()
                waitFor("Hide row")
                waitFor("Edit Home")
                shot("home-row-menu")

                app.buttons["Hide row"].firstMatch.tap()
                waitFor("Cozy Mystery hidden")
                let undo = app.buttons["Undo"].firstMatch
                XCTAssertTrue(undo.waitForExistence(timeout: 5))
                undo.tap()
                waitFor("Cozy Mystery")

                // Open Customise Home (Edit Home) from row menu
                let rowOptionsAgain = app.buttons["Options for Cozy Mystery"].firstMatch
                XCTAssertTrue(rowOptionsAgain.waitForExistence(timeout: 5))
                rowOptionsAgain.tap()
                waitFor("Edit Home")
                app.buttons["Edit Home"].firstMatch.tap()
                waitFor("Customise Home")
                waitFor("Films for you")
                waitFor("Cozy Mystery")
                shot("edit-home")

                let hidePopular = app.buttons["Hide Popular"].firstMatch
                if hidePopular.waitForExistence(timeout: 3) && hidePopular.isHittable {
                    hidePopular.tap()
                    waitFor("Show Popular")
                    app.buttons["Reset"].firstMatch.tap()
                    waitFor("Hide Popular")
                }
                app.navigationBars.buttons.firstMatch.tap()
                waitFor("Cozy Mystery")
            }
        }
    }

    /** Locked Kids profile Customise Home hits the parental PIN gate (including largest text) */
    func testHomeEditLockedPinGate() throws {
        for size in sizes {
            try open("home-edit-locked", text: size)
            waitFor("Welcome, Robin")
            let editFooter = app.buttons["Edit Home"].firstMatch
            for _ in 0..<6 where !(editFooter.exists && editFooter.isHittable) { app.swipeUp() }
            XCTAssertTrue(editFooter.waitForExistence(timeout: 5))
            editFooter.tap()
            waitFor("Settings need the parental PIN.")
            if size == .normal {
                let unlock = app.buttons["Unlock"].firstMatch
                XCTAssertTrue(unlock.waitForExistence(timeout: 5))
                unlock.tap()
                waitFor("That isn't the parental PIN.")
            }
            shot("edit-home-locked")
        }
    }

    /** Scroll Home to the end and back three times on locked Kids and long fixtures, verifying responsiveness after each pass */
    func testHomeScrollToEndAndBackStaysResponsive() throws {
        let cases: [(fixture: String, welcome: String)] = [
            ("home-edit-locked", "Welcome, Robin"),
            ("long", "Welcome, Sam"),
        ]
        for item in cases {
            try open(item.fixture, text: .normal)
            waitFor(item.welcome)
            let editFooter = app.buttons["Edit Home"].firstMatch
            let seriesChip = app.buttons["Series"].firstMatch
            for round in 1...3 {
                for _ in 0..<8 where !(editFooter.exists && editFooter.isHittable) { app.swipeUp() }
                XCTAssertTrue(editFooter.waitForExistence(timeout: 5), "\(item.fixture) round \(round): Edit Home missing at end")
                XCTAssertTrue(editFooter.isHittable, "\(item.fixture) round \(round): Edit Home not hittable at end")

                for _ in 0..<8 where !(seriesChip.exists && seriesChip.isHittable) { app.swipeDown() }
                XCTAssertTrue(seriesChip.waitForExistence(timeout: 5), "\(item.fixture) round \(round): Series chip missing at top")
                XCTAssertTrue(seriesChip.isHittable, "\(item.fixture) round \(round): Series chip not hittable at top")
            }
            seriesChip.tap()
            let clearChip = app.buttons["All"].firstMatch
            XCTAssertTrue(clearChip.waitForExistence(timeout: 5), "\(item.fixture): app unresponsive after scrolling")
            clearChip.tap()
            waitFor(item.welcome)
        }
    }

    /** Settings → Look & sound → Poster titles & years: a name and a year under Home's posters, long names too */
    func testHomePosterTitles() throws {
        for size in sizes {
            try open("home-edge-states", text: size, posterTitles: true)
            waitFor("Welcome, Sam")
            let mood = element("Late-Night Quiet Rainy Weekend Mysteries")
            for _ in 0..<5 where !(mood.exists && mood.isHittable) { app.swipeUp() }
            waitFor("Late-Night Quiet Rainy Weekend Mysteries")
            shot("home-poster-titles")
        }
    }

    /** Long titles, missing pictures, and no API key / For you off in Customise Home (PLAN.md section 7) */
    func testHomeLongNoPictureAndNoApiKey() throws {
        for size in sizes {
            try open("home-edge-states", text: size)
            waitFor("Welcome, Sam")

            let longMood = element("Late-Night Quiet Rainy Weekend Mysteries")
            for _ in 0..<5 where !(longMood.exists && longMood.isHittable) { app.swipeUp() }
            waitFor("Late-Night Quiet Rainy Weekend Mysteries")
            shot("home-long-no-art")

            longMood.tap()
            // (at the largest text the list's name and what it's about fill the first screen)
            waitFor("Long winding")
            let film = element("The Extremely Long Title About an Architect")
            for _ in 0..<6 where !film.waitForExistence(timeout: 2) { app.swipeUp() }
            waitFor("The Extremely Long Title About an Architect")
            shot("home-see-all-long")
            app.navigationBars.buttons.firstMatch.tap()
            waitFor("Late-Night Quiet Rainy Weekend Mysteries")

            let editFooter = app.buttons["Edit Home"].firstMatch
            for _ in 0..<14 where !(editFooter.exists && editFooter.isHittable) { app.swipeUp() }
            XCTAssertTrue(editFooter.waitForExistence(timeout: 5))
            editFooter.tap()
            waitFor("Customise Home")
            waitFor("Off in Settings")
            shot("edit-home-no-key")
        }
    }
}
