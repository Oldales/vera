import XCTest

/** Search and Browse */
extension ScreenTests {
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
}
