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
            tab("Profile")
            waitFor("Stremio account")
            shot("profile")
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

    /** The base by itself: every shared part (UI/Base/Gallery.swift), and what opens over a screen */
    func testGallery() throws {
        for size in sizes {
            for (page, words) in [("type", "Hero"), ("controls", "Finding streams"), ("cards", "Posters")] {
                try open("home", gallery: page, text: size)
                waitFor(words)
                shot("gallery-\(page)")
                app.swipeUp()
                shot("gallery-\(page)-end")
            }
            try open("home", gallery: "overlays", text: size)
            waitFor("Make it yours")
            app.buttons["Show a message with Undo"].firstMatch.tap()
            waitFor("Removed from your Library")
            shot("gallery-toast")
            // (before it leaves by itself)
            try open("home", gallery: "overlays", text: size)
            waitFor("Make it yours")
            app.buttons["Show a message with Undo"].firstMatch.tap()
            app.buttons["Undo"].firstMatch.tap()
            waitFor("Back in your Library")
            app.buttons["Open the sheet"].firstMatch.tap()
            waitFor("Mark as watched")
            shot("gallery-sheet")
        }
    }

    /** Holding a poster: what it is, then what can be done with it */
    func testHoldMenu() throws {
        for size in sizes {
            try open("home", gallery: "cards", text: size)
            waitFor("The Long Orbit")
            element("The Long Orbit").press(forDuration: 1)
            waitFor("Details")
            shot("gallery-hold")
        }
    }

    func testFilmAndItsStreams() throws {
        for size in sizes {
            try open("home", title: "movie/tt99999902", text: size)
            waitFor("Two engineers")
            // (its logo, which comes with the picture behind it)
            waitFor("The Long Orbit")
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
            waitFor("North Station")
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
