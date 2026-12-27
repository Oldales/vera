import XCTest

/** Home part 2 motion clip: filter chips, pinned Mood See all, row menu, and Customise Home */
extension MotionTests {
    func testHomeMoodAndCustomiseMotion() throws {
        try open("home-moods")
        waitFor("Welcome, Sam")
        waitFor("Continue Watching")
        Thread.sleep(forTimeInterval: 0.8)

        let seriesChip = app.buttons["Series"].firstMatch
        if seriesChip.waitForExistence(timeout: 5) {
            seriesChip.tap()
            waitFor("The Cartographers")
            Thread.sleep(forTimeInterval: 0.7)
            app.buttons["All"].firstMatch.tap()
            waitFor("Welcome, Sam")
            Thread.sleep(forTimeInterval: 0.7)
        }

        let moodHeader = element("Cozy Mystery")
        for _ in 0..<4 where !(moodHeader.exists && moodHeader.isHittable) { app.swipeUp() }
        waitFor("Cozy Mystery")
        Thread.sleep(forTimeInterval: 0.7)

        moodHeader.tap()
        waitFor("Gentle puzzles for rainy evenings.")
        Thread.sleep(forTimeInterval: 0.8)
        let filmsChip = app.buttons["Films"].firstMatch
        if filmsChip.waitForExistence(timeout: 3) {
            filmsChip.tap()
            waitFor("Harbour Lights")
            Thread.sleep(forTimeInterval: 0.7)
        }
        app.navigationBars.buttons.firstMatch.tap()
        waitFor("Cozy Mystery")
        Thread.sleep(forTimeInterval: 0.7)

        let rowOptions = app.buttons["Options for Cozy Mystery"].firstMatch
        if rowOptions.waitForExistence(timeout: 5) {
            rowOptions.tap()
            waitFor("Edit Home")
            Thread.sleep(forTimeInterval: 0.7)
            app.buttons["Edit Home"].firstMatch.tap()
            waitFor("Customise Home")
            Thread.sleep(forTimeInterval: 0.9)
            app.navigationBars.buttons.firstMatch.tap()
            waitFor("Cozy Mystery")
            Thread.sleep(forTimeInterval: 0.7)
        }
    }
}
