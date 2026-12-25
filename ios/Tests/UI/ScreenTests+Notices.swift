import XCTest

/** Watch party, the update sheet, What's new and Report a problem */
extension ScreenTests {
    private func openParty(_ fixture: String, _ words: String, text: TextSize) throws {
        try open(fixture, text: text)
        waitFor("Continue Watching")
        app.buttons["Watch party"].firstMatch.tap()
        waitFor(words)
    }

    private func openReport(_ fixture: String, text: TextSize) throws {
        try open(fixture, text: text)
        waitFor("Continue Watching")
        tab("Profile")
        waitFor("Stremio account")
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Report a problem")).firstMatch
        for _ in 0..<6 where !(row.exists && row.isHittable) { app.swipeUp() }
        row.tap()
        waitFor("Don't include passwords")
    }

    /** Scrolls the sheet until [name] can be pressed */
    private func press(_ name: String) {
        let button = app.buttons[name].firstMatch
        for _ in 0..<6 where !(button.exists && button.isHittable) { app.swipeUp() }
        button.tap()
    }

    func testPartyLobby() throws {
        for size in sizes {
            try openParty("party-lobby", "Rejoin last party", text: size)
            XCTAssertEqual(app.textFields["Your name"].firstMatch.value as? String, "Sam")
            shot("party-lobby")
            // (the made-up page starts none)
            press("Start a party")
            waitFor("The party didn't start")
            shot("party-lobby-problem")
            XCTAssertTrue(app.staticTexts["The party didn't start. Try again."].isHittable)
            guard size == .normal else { continue }
            // (joining with the keyboard up: what went wrong isn't under it)
            app.textFields["Party code"].firstMatch.tap()
            app.textFields["Party code"].firstMatch.typeText("LAMP-4242-ORBT")
            app.buttons["Join"].firstMatch.tap()
            waitFor("Couldn't join the party")
            XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
            XCTAssertTrue(app.staticTexts["Couldn't join the party. Try again."].isHittable)
            shot("party-join-problem")
        }
    }

    /** The first time: no name yet, so nothing can be started */
    func testPartyFirstTime() throws {
        try openParty("party-new", "Pick a name first", text: .normal)
        XCTAssertFalse(app.buttons["Start a party"].isEnabled)
        shot("party-new")
        app.textFields["Your name"].firstMatch.tap()
        app.textFields["Your name"].firstMatch.typeText("A name much longer than friends need to see")
        XCTAssertEqual(app.textFields["Your name"].firstMatch.value as? String, String("A name much longer than friends need to see".prefix(24)))
        shot("party-new-typing")
    }

    func testParty() throws {
        for size in sizes {
            try openParty("party", "3 watching", text: size)
            shot("party")
            app.swipeUp()
            shot("party-end")
            if size == .normal {
                press("Copy the party code")
                waitFor("Code copied")
                XCTAssertFalse(app.buttons["Resume"].exists)
            }
        }
    }

    /** A guest, cut off for a moment, with a video that isn't open here, long names and a long chat */
    func testPartyGuest() throws {
        for size in sizes {
            try openParty("party-guest", "Reconnecting", text: size)
            XCTAssertTrue(app.buttons["Join"].exists)
            waitFor("The newest message")
            shot("party-guest")
        }
    }

    func testPartyWaiting() throws {
        try openParty("party-waiting", "Waiting for the host", text: .normal)
        waitFor("No messages yet")
        shot("party-waiting")
    }

    /** home.json's page knows of no party at all */
    func testPartyDoesNotLoad() throws {
        for size in sizes {
            try openParty("home", "Watch party didn't load", text: size)
            shot("party-failed")
        }
    }

    func testUpdate() throws {
        for size in sizes {
            try open("update", text: size)
            waitFor("Vera 2.39.0 is ready")
            waitFor("A new look")
            XCTAssertFalse(element("Not for this device").exists)
            shot("update")
            press("Not now")
            waitFor("Continue Watching")
            XCTAssertTrue(app.buttons["Open the release page"].waitForNonExistence(timeout: 5))
        }
    }

    /** A release without notes for this device, or its size */
    func testUpdateWithoutNotes() throws {
        try open("update-plain")
        waitFor("Includes the latest fixes")
        shot("update-plain")
        press("Skip this version")
        XCTAssertTrue(app.buttons["Open the release page"].waitForNonExistence(timeout: 5))
    }

    func testWhatsNew() throws {
        for size in sizes {
            try open("whats-new", text: size)
            waitFor("What's new in Vera 2.39.0")
            shot("whats-new")
            press("Got it")
            XCTAssertTrue(app.buttons["Got it"].waitForNonExistence(timeout: 5))
        }
    }

    func testReport() throws {
        for size in sizes {
            try openReport("report", text: size)
            shot("report")
            app.buttons["Preview"].firstMatch.tap()
            waitFor("Also sent")
            shot("report-preview")
            app.buttons["Edit note"].firstMatch.tap()
            waitFor("Don't include passwords")
            shot("report-typing")
            press("Preview")
            waitFor("Also sent")
            app.buttons["Send report"].firstMatch.tap()
            // (the code alone is in the preview too)
            waitFor("Your report code is FX42QT")
            shot("report-sent")
        }
    }

    func testReportNotSent() throws {
        try openReport("report-refused", text: .normal)
        app.buttons["Preview"].firstMatch.tap()
        waitFor("Sign in to Stremio to send a report")
        shot("report-refused")
        try openReport("report-unsent", text: .normal)
        app.buttons["Preview"].firstMatch.tap()
        waitFor("Also sent")
        app.buttons["Send report"].firstMatch.tap()
        waitFor("Couldn't send the report")
        // (in sight, not under the long preview)
        XCTAssertTrue(app.staticTexts["Couldn't send the report. Try again in a moment."].isHittable)
        shot("report-unsent")
    }
}
