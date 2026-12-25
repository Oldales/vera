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
        try open("another-viewer", title: "series/tt99999911")
        waitFor("Resume S2, E3")
        tab("Profile")
        waitFor("Who's Watching?")
        element("Who's Watching?").tap()
        waitFor("Alexandria")
        element("Alexandria").tap()
        waitFor("Stremio account")
        tab("Home")
        waitFor("Continue Watching")
        XCTAssertFalse(element("Resume S2, E3").exists)
        shot("home-another-viewer")
    }
}
