import XCTest

/** Little Lumi on empty screens, sheets (OneLumi hiding the one behind), and custom looks */
extension ScreenTests {
    private func lumiMarks(matching filter: String) -> XCUIElementQuery {
        app.otherElements.matching(NSPredicate(format: "identifier == 'lumi-mark' AND value CONTAINS %@", filter))
    }

    func testLumiCustomLookAndOneLumi() throws {
        for size in sizes {
            try open("lumi-custom", text: size)
            waitFor("Nothing to show yet")
            XCTAssertTrue(lumiMarks(matching: "depth=1,visible=1").firstMatch.waitForExistence(timeout: 5))
            shot("lumi-custom-home")

            // Open Watch party sheet over Empty Home: OneLumi keeps only the sheet's Lumi visible.
            app.buttons["Watch party"].firstMatch.tap()
            waitFor("Rejoin last party")
            XCTAssertTrue(lumiMarks(matching: "depth=3,visible=1").firstMatch.waitForExistence(timeout: 5))
            XCTAssertTrue(lumiMarks(matching: "depth=1,visible=1").firstMatch.waitForNonExistence(timeout: 5))
            shot("lumi-custom-party")

            // At largest text on iPhone, PartyLobby scrolls: scrolling Party's mark above the sheet viewport
            // must remove it from the lineup so a clipped mark never blocks another Lumi.
            if size == .largest && XCUIScreen.main.screenshot().image.size.width < 500 {
                app.swipeUp()
                app.swipeUp()
                XCTAssertTrue(lumiMarks(matching: "depth=3,visible=1").firstMatch.waitForNonExistence(timeout: 5))
            }

            app.buttons["Done"].firstMatch.tap()
            waitFor("Nothing to show yet")
            XCTAssertTrue(lumiMarks(matching: "depth=1,visible=1").firstMatch.waitForExistence(timeout: 5))

            tab("Library")
            waitFor("Your Library Is Empty")
            XCTAssertTrue(lumiMarks(matching: "depth=1,visible=1").firstMatch.waitForExistence(timeout: 5))
            shot("lumi-custom-library")
        }
    }
}
