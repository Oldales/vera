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
            if size == .largest && app.frame.width < 500 {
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

    /** The screen this moment. `shot` waits for it to stand still, and by then Lumi's face is back to calm (4.2 s) */
    private func snap(_ name: String) throws {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        guard let folder = ProcessInfo.processInfo.environment["VERA_SHOTS"] else { return }
        try png.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name).png"))
    }

    /** The three loading stages as they play: at rest after their intro, then with the face a tap gives Lumi */
    func testLumiStages() throws {
        try open("home", gallery: "lumi")
        for (name, style) in [("Lumi flare", "lumi_flare"), ("Lumi", "lumi"), ("Lumi spiral", "lumi_spiral")] {
            app.buttons[name].firstMatch.tap()
            waitFor("\(style): awe")
            // (Flare's intro is the longest, 4.73 s: a tap before its end does nothing)
            Thread.sleep(forTimeInterval: 5.5)
            shot("lumi-stage-\(style)")
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).tap()
            waitFor("\(style): awe happy")
            try snap("lumi-stage-\(style)-tapped")
        }
    }
}
