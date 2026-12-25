import XCTest

/**
 * Every screen. Each step says what has to be on it, so an empty screen fails, and keeps a picture: what it looks like is
 * for people to check. Starting the app is the slow part, so screens that can be reached from one another share a start.
 */
final class ScreenTests: FixtureCase {
    /** Home, then everything one tap away from it */
    func testAroundTheApp() throws {
        for size in sizes {
            try open("home", text: size)
            waitFor("Continue Watching")
            app.buttons["Profile and settings"].firstMatch.tap()
            waitFor("Stremio account")
            shot("profile")
            app.buttons["Done"].firstMatch.tap()
            tab("Discover")
            waitFor("Mystery")
            shot("discover")
            tab("Library")
            waitFor("TV Shows")
            shot("library")
            // (not at the start: the first start on a new simulator is slow to load the pictures)
            tab("Home")
            waitFor("Continue Watching")
            shot("home")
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

    func testFilmAndItsStreams() throws {
        for size in sizes {
            try open("home", title: "movie/tt99999902", text: size)
            waitFor("Two engineers")
            shot("film")
            app.buttons["Play"].firstMatch.tap()
            waitFor("Play the Best Stream")
            shot("streams")
        }
    }

    func testSeries() throws {
        for size in sizes {
            try open("home", title: "series/tt99999911", text: size)
            waitFor("Resume S2, E3")
            shot("series")
            app.swipeUp()
            shot("series-episodes")
        }
    }

    func testWhoIsWatching() throws {
        for size in sizes {
            try open("viewers", text: size)
            waitFor("Alexandria")
            shot("who")
        }
    }

    func testSignedOut() throws {
        for size in sizes {
            try open("signed-out", text: size)
            waitFor("Continue Without an Account")
            shot("welcome")
        }
    }

    func testLongNamesAndNoPictures() throws {
        for size in sizes {
            try open("long", title: "movie/fixture:21", text: size)
            waitFor("No picture, no logo")
            shot("film-long")
            app.navigationBars.buttons.firstMatch.tap()
            waitFor("Continue Watching")
            shot("home-long")
            app.swipeUp()
            shot("home-long-rows")
        }
    }

    func testNothingYet() throws {
        for size in sizes {
            try open("empty", text: size)
            waitFor("Nothing to show yet")
            shot("home-empty")
            tab("Library")
            waitFor("Your Library Is Empty")
            shot("library-empty")
        }
    }

    func testTitleNotForAKidsProfile() throws {
        for size in sizes {
            try open("kids", title: "movie/tt99999902", text: size)
            waitFor("Not for Robin")
            XCTAssertFalse(app.buttons["Play"].exists)
            shot("film-kids")
        }
    }

    func testStarting() throws {
        for size in sizes {
            try open("starting", text: size)
            waitFor("Starting")
            shot("starting")
        }
    }
}
