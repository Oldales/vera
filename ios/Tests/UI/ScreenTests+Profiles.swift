import XCTest

/** Who is watching, and signing in */
extension ScreenTests {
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

    /** What one viewer had open isn't there for the next */
    func testAnotherViewerStartsOver() throws {
        try open("another-viewer", title: "movie/tt99999902")
        waitFor("Two engineers")
        tab("Profile")
        waitFor("Who's Watching?")
        element("Who's Watching?").tap()
        waitFor("Alexandria")
        element("Alexandria").tap()
        waitFor("Stremio account")
        tab("Home")
        waitFor("Continue Watching")
        XCTAssertFalse(element("Two engineers have nine days").exists)
        shot("home-another-viewer")
    }
}
