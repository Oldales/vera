import XCTest

/** First-time Setup Wizard (reopen from Profile, returning Vera account summary, and Kids PIN gate) */
extension ScreenTests {
    @discardableResult
    private func reachSetup(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        var ready = element.waitForExistence(timeout: 3) && element.isHittable
        for _ in 0..<12 where !ready {
            app.swipeUp()
            ready = element.exists && element.isHittable
        }
        XCTAssertTrue(ready, "\(element) can't be reached", file: file, line: line)
        return element
    }

    /** Reopen Setup guide from Profile -> Help -> Setup guide and walk all 4 steps */
    func testSetupWizardFromProfile() throws {
        for size in sizes {
            try open("setup-new", text: size)
            waitFor("Continue Watching")
            tab("Profile")
            waitFor("Your stats")

            let setupRow = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Setup guide")).firstMatch
            reachSetup(setupRow).tap()

            waitFor("Your addons")
            waitFor("1 stream addon ready")
            let bar = app.tabBars.buttons.firstMatch
            XCTAssertFalse(bar.exists && bar.isHittable, "the wizard has the screen to itself")
            shot("setup-addons")

            app.buttons["Continue"].firstMatch.tap()
            waitFor("Who's watching?")
            waitFor("Sam")
            shot("setup-profile")

            app.buttons["Continue"].firstMatch.tap()
            waitFor("Database API keys")
            waitFor("TMDB")
            shot("setup-keys")

            app.buttons["Skip for now"].firstMatch.tap()
            waitFor("Make Lumi yours")
            shot("setup-lumi")

            app.buttons["Finish setup"].firstMatch.tap()
            waitFor("Your stats")
            tab("Home")
            waitFor("Continue Watching")
        }
    }

    /** Returning Vera account on a new device sees the 1-step Welcome back summary with Review setup */
    func testSetupWizardReturningAccount() throws {
        for size in sizes {
            try open("setup-returning", text: size)
            waitFor("Welcome back, Sam")
            waitFor("2 profiles on this account")
            waitFor("1 stream addon")
            shot("setup-returning")

            app.buttons["Review setup"].firstMatch.tap()
            waitFor("Your addons")

            app.buttons["Skip"].firstMatch.tap()
            waitFor("Continue Watching")
        }
    }

    /** Kids profile gates Setup guide behind the fail-closed Parental PIN prompt */
    func testSetupWizardKidsPinGate() throws {
        try open("kids-pin", text: .normal)
        waitFor("Continue Watching")
        tab("Profile")
        waitFor("Robin")
        let setupRow = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Setup guide")).firstMatch
        reachSetup(setupRow).tap()
        waitFor("Parental PIN")
        waitFor("Setup guide needs the parental PIN.")
        shot("setup-kids-pin")
        app.buttons["Cancel"].firstMatch.tap()
        waitFor("Robin")
    }
}
