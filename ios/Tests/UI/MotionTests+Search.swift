import XCTest

/** Typed search Filter & Sort sheet opening, switching tabs, flipping Sort, and drilling into Genres */
extension MotionTests {
    func testSearchTypedFilterSheet() throws {
        try open("search-typed")
        waitFor("Continue Watching")
        tab("Search")
        let field = app.searchFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 15))
        field.tap()
        field.typeText("orbit\n")
        waitFor("TOP RESULT")
        Thread.sleep(forTimeInterval: 0.8)

        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Filter and sort")).firstMatch.tap()
        waitFor("Minimum rating")
        Thread.sleep(forTimeInterval: 0.8)

        app.buttons["Sort"].firstMatch.tap()
        waitFor("Highest rated")
        Thread.sleep(forTimeInterval: 0.6)
        let rated = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Highest rated")).firstMatch
        rated.tap()
        Thread.sleep(forTimeInterval: 0.6)
        rated.tap()
        Thread.sleep(forTimeInterval: 0.8)

        app.buttons["Filter"].firstMatch.tap()
        waitFor("Minimum rating")
        Thread.sleep(forTimeInterval: 0.5)
        app.buttons["Done"].firstMatch.tap()
        Thread.sleep(forTimeInterval: 1.0)
    }
}
