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
}
