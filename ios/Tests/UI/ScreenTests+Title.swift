import XCTest

/** A film's and a show's page, and everything that opens over them */
extension ScreenTests {
    func testFilmAndItsStreams() throws {
        for size in sizes {
            try open("title-rich", title: "movie/tt99999902", text: size)
            waitFor("Two engineers")
            waitFor("The Long Orbit")
            waitFor("PG-13")
            shot("film")

            // More sheet (Watched, Category, Reviews, Allow for kids, Info & Credits, Share, Hide)
            app.buttons["More"].firstMatch.tap()
            waitFor("Hide from lists")
            shot("film-more")

            // Cast & Info sheet
            element("Info & Credits").tap()
            waitFor("Cast & Info")
            waitFor("Ines Duarte")
            shot("film-info")
            app.buttons["Done"].firstMatch.tap()

            // Add to category sheet
            app.buttons["More"].firstMatch.tap()
            waitFor("Add to category")
            element("Add to category").tap()
            waitFor("Comfort")
            shot("film-category")
            app.buttons["Cancel"].firstMatch.tap()

            // Streams sheet
            app.buttons["Streams"].firstMatch.tap()
            waitFor("Play the best stream")
            shot("streams")
        }
    }

    func testSeries() throws {
        for size in sizes {
            try open("title-rich", title: "series/tt99999911", text: size)
            waitFor("Resume S2 E3")
            waitFor("North Station")
            waitFor("Created by")
            shot("series")

            app.swipeUp()
            waitFor("3 Seasons")
            shot("series-seasons")

            element("Season 2").tap()
            waitFor("Signal Failure")
            shot("series-episodes")

            // (its ⋮, and holding it, have the same)
            let more = app.buttons["Episode actions for Signal Failure"].firstMatch
            for _ in 0..<4 where !(more.exists && more.isHittable) { app.swipeUp() }
            more.tap()
            waitFor("Choose stream")
            waitFor("Mark up to E3 as watched")
            shot("episode-menu")
        }
    }

    func testEpisodeFilterAndTheTabBesideThem() throws {
        for size in sizes {
            try open("title-rich", title: "series/tt99999911", text: size)
            waitFor("Resume S2 E3")
            // (a small iPhone and the largest text have it further down)
            let second = element("Season 2")
            for _ in 0..<5 where !(second.exists && second.isHittable) { app.swipeUp() }
            second.tap()
            let filter = app.buttons["Filter and sort episodes"].firstMatch
            XCTAssertTrue(filter.waitForExistence(timeout: 10))
            for _ in 0..<3 where !filter.isHittable { app.swipeUp() }
            filter.tap()
            waitFor("Not watched")
            shot("episode-filter")
            element("Not watched").tap()
            XCTAssertTrue(element("The Lost Property Office").waitForNonExistence(timeout: 5))
            waitFor("Signal Failure")
            shot("series-not-watched")

            let tab = app.buttons["Cast, Extras & More"].firstMatch
            for _ in 0..<3 where !tab.isHittable { app.swipeDown() }
            tab.tap()
            waitFor("Inspector Hall")
            shot("series-cast")
        }
    }

    /** The bar stays at the top, a swipe goes to the tab beside it and back, and never plays the episode it started on */
    func testSwipeBetweenAShowsTabs() throws {
        for size in sizes {
            try open("title-rich", title: "series/tt99999911", text: size)
            waitFor("Resume S2 E3")
            let first = element("Season 1")
            for _ in 0..<5 where !(first.exists && first.isHittable) { app.swipeUp() }
            first.tap()
            waitFor("Platform Nine")
            app.swipeUp()
            app.swipeUp()
            let tab = app.buttons["Cast, Extras & More"].firstMatch
            assertHittable(tab, "the tabs don't stay at the top")
            shot("series-pinned")

            let low = app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.6))
            low.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.6)))
            waitFor("Inspector Hall")
            XCTAssertTrue(tab.isSelected)
            XCTAssertFalse(app.staticTexts["Play the best stream"].exists)
            shot("series-swiped")

            // (from the edge that's Back's, and on the row itself it's the row's)
            let heading = element("Cast & Crew").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            // (past half the page, on an iPad too: less than that and it goes back)
            heading.press(forDuration: 0.05, thenDragTo: heading.withOffset(CGVector(dx: max(280, app.frame.width * 0.6), dy: 0)))
            XCTAssertTrue(element("Inspector Hall").waitForNonExistence(timeout: 5))
            XCTAssertTrue(app.buttons["Episodes"].firstMatch.isSelected)
        }
    }

    /** Every state of an episode's download, the whole season, and choosing the source of one by hand */
    func testDownloadsOnAShowsPage() throws {
        for size in sizes {
            try open("title-downloads", title: "series/tt99999911", text: size)
            waitFor("Resume S2 E3")
            XCTAssertTrue(app.buttons["Downloading, 62%"].firstMatch.waitForExistence(timeout: 10))
            shot("series-downloading")

            let second = element("Season 2")
            for _ in 0..<5 where !(second.exists && second.isHittable) { app.swipeUp() }
            second.tap()
            let season = app.buttons["Download the other 3"].firstMatch
            XCTAssertTrue(season.waitForExistence(timeout: 10))
            XCTAssertTrue(element("Paused · 45%").exists)
            shot("series-downloads")

            for _ in 0..<3 where !season.isHittable { app.swipeUp() }
            season.tap()
            waitFor("Season 2 · 3 episodes")
            XCTAssertFalse(element("Choose the source myself").exists)
            shot("download-season")
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH '1080p'")).firstMatch.tap()
            waitFor("Nothing ready to download was found.")

            let more = app.buttons["Episode actions for Quiet Coach"].firstMatch
            for _ in 0..<6 where !(more.exists && more.isHittable) { app.swipeUp() }
            more.tap()
            app.buttons["Download this episode"].firstMatch.tap()
            waitFor("S2 E5 · Quiet Coach")
            let own = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Choose the source myself'")).firstMatch
            for _ in 0..<4 where !(own.exists && own.isHittable) { app.swipeUp() }
            own.tap()
            waitFor("Download: tap a stream")
            shot("download-choose")
        }
    }

    func testSplitSeries() throws {
        for size in sizes {
            try open("title-split", title: "series/tt99999912", text: size)
            waitFor("North Station")
            waitFor("Play S2 E1")
            // (its season is open already; the list draws what's near the screen)
            app.swipeUp()
            waitFor("Signal Failure")
            shot("series-split")
        }
    }

    /** A library addon's pack: its files as seasons and episodes, whatever order and folders they came in */
    func testSeasonPack() throws {
        for size in sizes {
            try open("title-pack", title: "other/pack-tt99999931", text: size)
            waitFor("Harbour Lights")
            waitFor("Play S1 E1")
            let heading = element("2 Seasons + Specials"), first = element("Season 1")
            for _ in 0..<5 where !(first.exists && first.isHittable) { app.swipeUp() }
            XCTAssertTrue(heading.exists)
            shot("pack-seasons")
            first.tap()
            waitFor("S01E02")
            shot("pack-episodes")
        }
    }

    func testTitleEdgeStates() throws {
        for size in sizes {
            // Failed / offline reach failure inside ScrollView
            try open("title-failed", title: "movie/tt99999902", text: size)
            waitFor("Couldn't reach your addons")
            waitFor("Try again")
            shot("film-failed")

            // Loading state
            try open("title-loading", title: "movie/tt99999902", text: size)
            waitFor("My List")
            XCTAssertFalse(app.buttons["Streams"].firstMatch.isEnabled)
            shot("film-loading")

            // Hidden title
            try open("title-hidden", title: "movie/tt99999902", text: size)
            waitFor("Hidden on Sam")
            waitFor("Unhide")
            XCTAssertFalse(app.buttons["Play"].exists)
            shot("film-hidden")

            // Empty streams + release badge
            try open("title-streams-empty", title: "movie/tt99999902", text: size)
            waitFor("In theaters")
            app.buttons["Streams"].firstMatch.tap()
            waitFor("still in theaters")
            shot("streams-empty")

            // The page has no answer about the streams
            try open("title-streams-failed", title: "movie/tt99999902", text: size)
            waitFor("Two engineers")
            app.buttons["Streams"].firstMatch.tap()
            waitFor("Couldn't load the streams")
            XCTAssertTrue(app.buttons["Try again"].firstMatch.exists)
            shot("streams-failed")
        }
    }

    /** The rows at the foot of a page, and the pages of who is in it and who made it */
    func testRowsUnderAFilm() throws {
        for size in sizes {
            try open("title-more", title: "movie/tt99999902", text: size)
            waitFor("Two engineers")
            waitFor("Less like this")
            shot("film-rate")
            app.swipeUp()
            waitFor("How was it?")
            waitFor("Building the Ship")
            shot("film-2")
            for _ in 0..<4 where !element("More Like This").isHittable { app.swipeUp() }
            waitFor("The Orbit Collection")
            waitFor("Red Line")
            shot("film-3")
        }
    }

    /** Where it is once it has stopped moving: a page still sliding in has it somewhere else */
    private func restingTop(_ element: XCUIElement) -> CGFloat {
        var top = element.frame.minY
        for _ in 0..<20 {
            Thread.sleep(forTimeInterval: 0.2)
            let next = element.frame.minY
            if abs(next - top) < 0.5 { return next }
            top = next
        }
        return top
    }

    /** A poster grows into its page, a swipe puts it back, and the page under it is as it was left. Back, held, lists them */
    func testIntoAnotherTitleAndBack() throws {
        try open("title-more", title: "movie/tt99999902", still: false)
        waitFor("Two engineers")
        let red = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Red Line'")).firstMatch
        for _ in 0..<5 where !(red.exists && red.isHittable) { app.swipeUp() }
        let place = restingTop(red)
        red.tap()
        waitFor("A night driver")
        shot("title-from-title")

        // let go halfway: still on it, with everything there
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
        edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.5)), withVelocity: .slow, thenHoldForDuration: 0.6)
        waitFor("A night driver")
        XCTAssertTrue(app.buttons["Play"].firstMatch.waitForExistence(timeout: 5))

        // all the way: the row is where it was
        edge.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        XCTAssertTrue(red.waitForExistence(timeout: 10))
        XCTAssertEqual(restingTop(red), place, accuracy: 2)
        shot("title-back")

        // a tap on Back: one page, which is as it was left too
        red.tap()
        waitFor("A night driver")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.navigationBars["The Long Orbit"].waitForExistence(timeout: 10))
        XCTAssertTrue(red.waitForExistence(timeout: 10))
        XCTAssertEqual(restingTop(red), place, accuracy: 2)

        // held, and let go away from the list: still on the page, with the list open. (Let go without moving, it picks the row that
        // opened under the finger, as on Addons, which has none of this page's code)
        red.tap()
        waitFor("A night driver")
        let back = app.navigationBars.buttons.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        back.press(forDuration: 1.5, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)))
        shot("title-hold-back")
        XCTAssertTrue(app.navigationBars["Red Line"].exists)
        // (the list's own rows: Back and the tab bar have buttons of the same names)
        XCTAssertTrue(app.collectionViews.buttons["The Long Orbit"].exists)
        app.collectionViews.buttons["Home"].firstMatch.tap()
        waitFor("Continue Watching")
    }

    /** Hidden on its own page: it's gone from the row it was opened from, which was there all along */
    func testHiddenTitleLeavesTheRow() throws {
        try open("title-more", title: "movie/tt99999902")
        waitFor("Two engineers")
        let red = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Red Line'")).firstMatch
        for _ in 0..<5 where !(red.exists && red.isHittable) { app.swipeUp() }
        red.tap()
        waitFor("A night driver")
        app.buttons["More"].firstMatch.tap()
        waitFor("Hide from lists")
        element("Hide from lists").tap()
        waitFor("Hidden from your lists")
        app.navigationBars.buttons.firstMatch.tap()
        waitFor("More like this")
        XCTAssertTrue(red.waitForNonExistence(timeout: 5))
        shot("title-hidden-from-row")
    }

    func testReviews() throws {
        for size in sizes {
            try open("title-more", title: "movie/tt99999902", text: size)
            waitFor("Two engineers")
            app.buttons["More"].firstMatch.tap()
            waitFor("Your rating")
            shot("film-more-rating")
            element("Reviews").tap()
            waitFor("What critics said")
            shot("reviews")
        }
    }

    func testPersonAndStudio() throws {
        for size in sizes {
            try open("title-more", title: "movie/tt99999902", text: size)
            waitFor("Night Ferry Pictures")
            let studio = app.buttons["Night Ferry Pictures"].firstMatch
            for _ in 0..<3 where !studio.isHittable { app.swipeUp() }
            studio.tap()
            waitFor("Bristol, England")
            waitFor("8 titles")
            // (what they've watched is hidden, as everywhere in Browse, and said)
            waitFor("1 you've watched is hidden · Show")
            XCTAssertTrue(app.buttons["Filter and sort"].firstMatch.exists)
            shot("studio")
            app.navigationBars.buttons.firstMatch.tap()
            let person = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Ada Moreau'")).firstMatch
            XCTAssertTrue(person.waitForExistence(timeout: 10))
            for _ in 0..<3 where !person.isHittable { app.swipeUp() }
            person.tap()
            waitFor("Known for: Acting")
            waitFor("8 titles")
            shot("person")
            // (in the largest text the first posters are under the screen, and not there yet)
            for _ in 0..<3 where !element("Red Line").exists { app.swipeUp() }
            waitFor("Red Line")
        }
    }

    /** Someone tapped in Cast & Info opens their page, as in the row under the film */
    func testAPersonFromCastAndInfo() throws {
        try open("title-more", title: "movie/tt99999902")
        waitFor("Two engineers")
        app.buttons["More"].firstMatch.tap()
        waitFor("Info & Credits")
        element("Info & Credits").tap()
        waitFor("Cast & Info")
        // (the film's own row is under the sheet)
        let people = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Ada Moreau'"))
        XCTAssertTrue(people.firstMatch.waitForExistence(timeout: 10))
        let person = people.allElementsBoundByIndex.first(where: \.isHittable)
        XCTAssertNotNil(person)
        person?.tap()
        waitFor("Known for: Acting")
        shot("person-from-info")
        app.navigationBars.buttons.firstMatch.tap()
        waitFor("Two engineers")
    }

    func testMarkedAsWatchedIsSaid() throws {
        try open("title-rich", title: "movie/tt99999902")
        waitFor("Two engineers")
        app.buttons["More"].firstMatch.tap()
        waitFor("Mark as watched")
        element("Mark as watched").tap()
        waitFor("Marked as watched")
    }

    /** A kids page left for another title keeps nothing, and opens again once it's said that it may */
    func testBackOnAKidsPage() throws {
        try open("title-kids-more", title: "movie/tt99999902")
        waitFor("Two engineers")
        let red = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Red Line'")).firstMatch
        for _ in 0..<5 where !(red.exists && red.isHittable) { app.swipeUp() }
        red.tap()
        waitFor("A night driver")
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.navigationBars["The Long Orbit"].waitForExistence(timeout: 10))
        XCTAssertTrue(red.waitForExistence(timeout: 10))
        shot("film-kids-back")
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
            waitFor("Allow with PIN")
            XCTAssertFalse(app.buttons["Play"].exists)
            shot("film-kids")
        }
    }

    /** Nothing of a page shows on a kids profile until someone has said it may */
    func testKidsProfileWaitsForTheRating() throws {
        for size in sizes {
            try open("title-kids-pending", title: "movie/tt99999902", text: size)
            waitFor("Checking what this title is rated")
            XCTAssertFalse(app.buttons["Play"].exists)
            XCTAssertFalse(element("Two engineers").exists)
            shot("film-kids-pending")
        }
    }

    func testKidsProfileHasNoDownloads() throws {
        for size in sizes {
            try open("title-kids-allowed", title: "movie/tt99999902", text: size)
            waitFor("Two engineers")
            XCTAssertFalse(app.buttons["Download"].exists)
            shot("film-kids-allowed")
            app.buttons["Streams"].firstMatch.tap()
            waitFor("Play the best stream")
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'More ways to play, '")).firstMatch.tap()
            waitFor("Copy file name")
            XCTAssertFalse(element("external player").exists)
            shot("streams-kids")
        }
    }
}
