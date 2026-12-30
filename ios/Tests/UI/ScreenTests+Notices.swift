import UIKit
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
            if UIDevice.current.userInterfaceIdiom == .pad, size == .normal {
                let rejoin = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Rejoin last party")).firstMatch
                assertHittable(rejoin, "party-lobby collapsed on iPad")
            }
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
        let name = app.textFields["Your name"].firstMatch
        name.tap()
        name.typeText("A name much longer than ")
        // (as fingers do, one by one: at once, a slow simulator lets some past the limit)
        for letter in ["f", "r"] { name.typeText(letter) }
        XCTAssertEqual(name.value as? String, "A name much longer than ")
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
                // (the made-up page never lets go of it)
                press("Leave party")
                waitFor("Couldn't leave the party")
                XCTAssertTrue(app.buttons["Leave party"].isEnabled)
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
            // (the made-up page finds no stream, and has only a few seconds for it)
            guard size == .normal else { continue }
            app.buttons["Join"].firstMatch.tap()
            waitFor("Opening…")
            waitFor("It didn't open here")
            XCTAssertTrue(app.buttons["Join"].isEnabled)
            shot("party-not-opened")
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
            groupedNotes()
            shot("update")
            XCTAssertTrue(app.buttons["Open the release page"].isHittable)
            press("Not now")
            waitFor("Continue Watching")
            XCTAssertTrue(app.buttons["Open the release page"].waitForNonExistence(timeout: 5))
        }
    }

    /** The sample's notes under their headings, this device's only. (update-who-stuck.json keeps the older format) */
    private func groupedNotes() {
        for heading in ["New", "Improved", "Fixed"] { XCTAssertTrue(app.staticTexts[heading].exists, heading) }
        XCTAssertFalse(app.staticTexts["All devices"].exists)
        XCTAssertFalse(element("Not for this device").exists)
    }

    /** A release without notes for this device, or its size */
    func testUpdateWithoutNotes() throws {
        try open("update-plain")
        waitFor("Includes the latest fixes")
        shot("update-plain")
        press("Skip this version")
        XCTAssertTrue(app.buttons["Open the release page"].waitForNonExistence(timeout: 5))
    }

    /** Nobody signed in, and notes still to be shown: they don't hold back the release that may be what's needed to get in */
    func testUpdateOnTheWelcomeScreen() throws {
        try open("update-signed-out")
        waitFor("Vera 2.39.0 is ready")
        XCTAssertFalse(app.buttons["Got it"].exists)
        press("Not now")
        waitFor("Continue Without an Account")
    }

    /** Nobody signed in and Stremio's page never starts: after waiting for it, the release is still offered */
    func testUpdateOnTheWelcomeScreenWhenStremioNeverStarts() throws {
        try open("update-welcome-stuck")
        waitFor("Starting Stremio")
        XCTAssertFalse(app.buttons["Open the release page"].exists)
        waitFor("Vera 2.39.0 is ready")
        XCTAssertFalse(app.buttons["Got it"].exists)
        press("Not now")
        waitFor("Starting Stremio")
    }

    /** Signed in, Stremio never starts and a viewer must be chosen: the release shows over Who's watching */
    func testUpdateOverWhoIsWatchingWhenStremioNeverStarts() throws {
        try open("update-who-stuck")
        waitFor("Starting")
        XCTAssertFalse(app.buttons["Open the release page"].exists)
        waitFor("Vera 2.39.0 is ready")
        shot("update-who-stuck")
        press("Not now")
        waitFor("Try Again")
        XCTAssertTrue(app.buttons["Sign Out"].exists)
    }

    /** Normal Who's watching (page is ready, even with a slow veraWho): the release waits until a viewer is chosen */
    func testUpdateWaitsForNormalWhoIsWatching() throws {
        try open("update-who-normal")
        waitFor("Alexandria")
        XCTAssertFalse(app.buttons["Open the release page"].waitForExistence(timeout: 3))
        element("Alexandria").tap()
        waitFor("Vera 2.39.0 is ready")
    }

    /** An update alone (no What's new) arrives while a sheet is open: it waits until that sheet closes */
    func testUpdateAloneWaitsForAnOpenSheet() throws {
        try open("update-busy")
        waitFor("Continue Watching")
        app.buttons["Watch party"].firstMatch.tap()
        waitFor("Watch party didn't load")
        XCTAssertFalse(app.buttons["Open the release page"].waitForExistence(timeout: 5))
        XCTAssertTrue(element("Watch party didn't load").exists)
        app.buttons["Done"].firstMatch.tap()
        waitFor("Vera 2.39.0 is ready")
        XCTAssertFalse(app.buttons["Got it"].exists)
    }

    /** With a new release there too: that one comes after */
    func testWhatsNew() throws {
        for size in sizes {
            try open("whats-new", text: size)
            waitFor("What's new in Vera 2.39.0")
            groupedNotes()
            shot("whats-new")
            XCTAssertFalse(app.buttons["Open the release page"].exists)
            press("Got it")
            waitFor("Vera 2.39.0 is ready")
            XCTAssertFalse(app.buttons["Got it"].exists)
        }
    }

    /** Someone opened a sheet just before they were due: both come after it. (Once is enough: on the small iPhone) */
    func testNoticesWaitForAnOpenSheet() throws {
        try XCTSkipIf(XCUIScreen.main.screenshot().image.size.height > 700, "on the small iPhone only")
        try open("whats-new-busy")
        waitFor("Continue Watching")
        app.buttons["Watch party"].firstMatch.tap()
        waitFor("Watch party didn't load")
        XCTAssertFalse(app.buttons["Got it"].waitForExistence(timeout: 17))
        XCTAssertTrue(element("Watch party didn't load").exists)
        app.buttons["Done"].firstMatch.tap()
        waitFor("What's new in Vera 2.39.0")
        press("Got it")
        waitFor("Vera 2.39.0 is ready")
    }

    /** Vera is signed for a few days at a time: it offers reminders once, and Profile keeps the date */
    func testRefreshReminders() throws {
        for size in sizes {
            try open("refresh", text: size)
            waitFor("Vera works until")
            waitFor("How to refresh")
            shot("refresh")
            press("Remind me in time")
            waitFor("Vera will notify you the day before")
            XCTAssertFalse(app.buttons["Remind me in time"].exists)
            shot("refresh-on")
            press("Done")
            XCTAssertTrue(element("How to refresh").waitForNonExistence(timeout: 5))
            tab("Profile")
            waitFor("Edit profile")
            let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Keep Vera working")).firstMatch
            for _ in 0..<8 where !(row.exists && row.isHittable) { app.swipeUp() }
            shot("refresh-profile")
            row.tap()
            waitFor("How to refresh")
            press("Turn off reminders")
            XCTAssertTrue(app.buttons["Remind me in time"].waitForExistence(timeout: 5))
        }
    }

    /** It runs out tomorrow, and iOS says no to notifications */
    func testRefreshSoon() throws {
        for size in sizes {
            try open("refresh-soon", text: size)
            waitFor("Refresh Vera before")
            waitFor("hours left")
            XCTAssertTrue(app.buttons["Open SideStore"].exists)
            shot("refresh-soon")
            press("Remind me in time")
            waitFor("Notifications are off for Vera")
            XCTAssertTrue(app.buttons["Open iOS Settings"].exists)
            shot("refresh-denied")
        }
    }

    /** It runs out tomorrow, on a kids profile: that's for a grown-up */
    func testRefreshStaysOffKidsProfiles() throws {
        try open("refresh-kids")
        waitFor("Continue Watching")
        XCTAssertFalse(element("How to refresh").waitForExistence(timeout: 8))
        tab("Profile")
        waitFor("Report a problem")
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Keep Vera working")).firstMatch.exists)
    }

    func testReport() throws {
        for size in sizes {
            try openReport("report", text: size)
            shot("report")
            let note = element("what were you doing")
            if size == .normal {
                note.tap()
                note.typeText("It stopped halfway")
            }
            app.buttons["Preview"].firstMatch.tap()
            waitFor("Also sent")
            shot("report-preview")
            app.buttons["Edit note"].firstMatch.tap()
            waitFor("Don't include passwords")
            if size == .normal { XCTAssertEqual(note.value as? String, "It stopped halfway") }
            shot("report-typing")
            press("Preview")
            waitFor("Also sent")
            app.buttons["Send report"].firstMatch.tap()
            // (the code alone is in the preview too)
            waitFor("Your report code is FX42QT")
            XCTAssertTrue(app.buttons["Done"].isHittable)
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
