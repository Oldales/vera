import XCTest

/**
 * Every screen, in normal and in the largest text. Each test says what has to be on it, so an empty screen fails, and
 * keeps a picture: what it looks like is for people to check.
 */
final class ScreenTests: FixtureCase {
    private func inBothSizes(_ check: (TextSize) throws -> Void) rethrows {
        for size in TextSize.allCases { try check(size) }
    }

    func testSignedOut() throws {
        try inBothSizes { size in
            try open("signed-out", text: size)
            waitFor("Continue Without an Account")
            shot("welcome")
        }
    }

    func testStarting() throws {
        try open("starting")
        waitFor("Starting")
        shot("starting")
    }

    func testHome() throws {
        try inBothSizes { size in
            try open("home", text: size)
            waitFor("Continue Watching")
            shot("home")
            app.swipeUp()
            shot("home-rows")
        }
    }

    func testHomeWithNothing() throws {
        try open("empty")
        waitFor("Nothing to show yet")
        shot("home-empty")
    }

    func testHomeWithLongNamesAndNoPictures() throws {
        try inBothSizes { size in
            try open("long", text: size)
            waitFor("Continue Watching")
            shot("home-long")
        }
    }

    func testDiscover() throws {
        try inBothSizes { size in
            try open("home", text: size)
            waitFor("Continue Watching")
            tab("Discover")
            waitFor("Mystery")
            shot("discover")
        }
    }

    func testLibrary() throws {
        try inBothSizes { size in
            try open("home", text: size)
            waitFor("Continue Watching")
            tab("Library")
            waitFor("TV Shows")
            shot("library")
        }
    }

    func testLibraryWithNothing() throws {
        try open("empty")
        waitFor("Nothing to show yet")
        tab("Library")
        waitFor("Your Library Is Empty")
        shot("library-empty")
    }

    func testSearch() throws {
        try inBothSizes { size in
            try open("home", text: size)
            waitFor("Continue Watching")
            tab("Search")
            let field = app.searchFields.firstMatch
            XCTAssertTrue(field.waitForExistence(timeout: 10))
            shot("search")
            field.tap()
            field.typeText("orbit\n")
            waitFor("Popular Movies")
            shot("search-found")
        }
    }

    func testFilm() throws {
        try inBothSizes { size in
            try open("home", title: "movie/tt99999902", text: size)
            waitFor("Two engineers")
            shot("film")
        }
    }

    func testSeries() throws {
        try inBothSizes { size in
            try open("home", title: "series/tt99999911", text: size)
            waitFor("Resume S2, E3")
            shot("series")
            app.swipeUp()
            shot("series-episodes")
        }
    }

    func testTitleWithLongNameAndNoPicture() throws {
        try open("long", title: "movie/fixture:21")
        waitFor("No picture, no logo")
        shot("film-long")
    }

    func testTitleNotForAKidsProfile() throws {
        try open("kids", title: "movie/tt99999902")
        waitFor("Not for Robin")
        XCTAssertFalse(app.buttons["Play"].exists)
        shot("film-kids")
    }

    func testStreams() throws {
        try inBothSizes { size in
            try open("home", title: "movie/tt99999902", text: size)
            waitFor("Two engineers")
            app.buttons["Play"].firstMatch.tap()
            waitFor("Play the Best Stream")
            shot("streams")
        }
    }

    func testProfileAndSettings() throws {
        try inBothSizes { size in
            try open("home", text: size)
            waitFor("Continue Watching")
            app.buttons["Profile and settings"].firstMatch.tap()
            waitFor("Your Stats")
            shot("profile")
        }
    }

    func testWhoIsWatching() throws {
        try inBothSizes { size in
            try open("viewers", text: size)
            waitFor("Alexandria")
            shot("who")
        }
    }
}
