import XCTest

/** The title page and its streams */
extension ScreenTests {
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

    func testTitleNotForAKidsProfile() throws {
        for size in sizes {
            try open("kids", title: "movie/tt99999902", text: size)
            waitFor("Not for Robin")
            XCTAssertFalse(app.buttons["Play"].exists)
            shot("film-kids")
        }
    }
}
